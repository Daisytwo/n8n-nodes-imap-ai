import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const pkg = require('../package.json');
const pack = JSON.parse(
	execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8' }),
)[0];
const files = pack.files.map((f) => f.path);
for (const file of [...pkg.n8n.nodes, ...pkg.n8n.credentials, 'dist/nodes/Imap/imap.svg']) {
	assert.ok(files.includes(file), 'Missing file ' + file);
	if (file.endsWith('.node.js')) assert.ok(files.includes(file.replace(/\.js$/, '.json')));
	if (file.endsWith('.js')) {
		const type = file.split('/').pop().split('.')[0];
		const instance = new (require('../' + file)[type])();
		assert.ok(instance.name || instance.description?.name);
	}
}
for (const example of readdirSync('examples').filter((x) => x.endsWith('.json'))) {
	assert.ok(files.includes('examples/' + example));
	const wf = require('../examples/' + example);
	assert.equal(wf.active, false);
	const names = new Set(wf.nodes.map((n) => n.name));
	for (const n of wf.nodes) assert.ok(!n.credentials, 'Do not package credentials');
	for (const [name, ports] of Object.entries(wf.connections)) {
		assert.ok(names.has(name));
		for (const con of Object.values(ports).flat(2)) assert.ok(names.has(con.node));
	}
}
assert.ok(!files.some((s) => s.includes('.tsbuildinfo') || s.includes('node_modules/')));
console.log('Verified package entry points, metadata and workflow references');
