import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const require = createRequire(import.meta.url);
const pkg = require('../package.json');
const lock = require('../package-lock.json');
const packageName = 'n8n-nodes-imap-agent';
assert.equal(pkg.name, packageName);
for (const kind of ['dependencies', 'optionalDependencies', 'bundleDependencies'])
	assert.ok(
		!pkg[kind],
		'Bundle libraries in nodes/Imap/vendor.ts. Moved folders break updates in a running n8n',
	);
assert.equal(lock.name, packageName);
assert.equal(lock.packages[''].name, packageName);
assert.equal(lock.packages[''].version, pkg.version);
const pack = JSON.parse(
	execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8' }),
)[0];
assert.equal(pack.filename, packageName + '-' + pkg.version + '.tgz');
const types = new Map();
const files = pack.files.map((f) => f.path);
for (const file of [...pkg.n8n.nodes, ...pkg.n8n.credentials, 'dist/nodes/Imap/imap.svg']) {
	assert.ok(files.includes(file), 'Missing file ' + file);
	if (file.endsWith('.node.js')) assert.ok(files.includes(file.replace(/\.js$/, '.json')));
	if (file.endsWith('.js')) {
		const type = file.split('/').pop().split('.')[0];
		const instance = new (require('../' + file)[type])();
		assert.ok(instance.name || instance.description?.name);
		if (file.endsWith('.node.js')) {
			const metadata = require('../' + file.replace(/\.js$/, '.json'));
			const typeName = packageName + '.' + instance.description.name;
			assert.equal(metadata.node, typeName);
			const { defaultVersion, usableAsTool } = instance.description;
			types.set(typeName, defaultVersion);
			if (usableAsTool) types.set(typeName + 'Tool', defaultVersion);
		}
	}
}
for (const example of readdirSync('examples').filter((x) => x.endsWith('.json'))) {
	assert.ok(files.includes('examples/' + example));
	const wf = require('../examples/' + example);
	assert.equal(wf.active, false);
	const names = new Set(wf.nodes.map((n) => n.name));
	let imapCount = 0;
	for (const n of wf.nodes) {
		assert.ok(!n.credentials, 'Do not package credentials');
		if (/^n8n-nodes-imap-/.test(n.type)) {
			assert.ok(types.has(n.type), example + ' has an unknown IMAP type ' + n.type);
			assert.equal(n.typeVersion, types.get(n.type), example + ' uses an older node version');
			imapCount++;
		}
	}
	assert.ok(imapCount, example + ' should reference the installed IMAP package');
	for (const [name, ports] of Object.entries(wf.connections)) {
		assert.ok(names.has(name));
		for (const con of Object.values(ports).flat(2)) assert.ok(names.has(con.node));
	}
}
assert.ok(!files.some((s) => s.includes('.tsbuildinfo') || s.includes('node_modules/')));
assert.ok(files.includes('THIRD_PARTY_LICENSES.txt'));

// Load the packed files where only n8n-workflow exists, as in n8n without any installed library.
const root = mkdtempSync(join(tmpdir(), 'imap-agent-'));
try {
	const folder = join(root, 'node_modules', packageName);
	mkdirSync(folder, { recursive: true });
	execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', root], {
		stdio: 'ignore',
	});
	execFileSync('tar', ['-xzf', join(root, pack.filename), '-C', folder, '--strip-components=1']);
	symlinkSync(resolve('node_modules/n8n-workflow'), join(root, 'node_modules/n8n-workflow'));
	const script = `
		const { htmlToText, simpleParser, ImapFlow, MailComposer, ICAL } = require('./dist/nodes/Imap/vendor.js');
		for (const file of ${JSON.stringify([...pkg.n8n.nodes, ...pkg.n8n.credentials])}) require('./' + file);
		(async () => {
			const raw = await new MailComposer({ from: 'a@b.de', subject: 'Grüße', html: '<p>Übung</p>' }).compile().build();
			const mail = await simpleParser(raw);
			if (mail.subject !== 'Grüße' || mail.text.trim() !== 'Übung') throw new Error('Mail round trip failed');
			if (htmlToText('<b>x</b>') !== 'x' || ICAL.parse('BEGIN:VCALENDAR\\r\\nEND:VCALENDAR')[0] !== 'vcalendar')
				throw new Error('Library missing');
			new ImapFlow({ host: 'localhost', port: 1, auth: { user: 'u', pass: 'p' } });
		})().catch((error) => { console.error(error); process.exit(1); });
	`;
	execFileSync(process.execPath, ['-e', script], { cwd: folder, stdio: 'inherit' });
} finally {
	rmSync(root, { recursive: true, force: true });
}
console.log('Verified package entry points, metadata and workflow references');
