// Replace the compiled vendor module with a bundle of all third-party libraries and write their licenses.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { build } from 'esbuild';

const file = 'dist/nodes/Imap/vendor.js';
const { metafile, warnings } = await build({
	entryPoints: [file],
	outfile: file,
	allowOverwrite: true,
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: 'node20',
	legalComments: 'inline',
	metafile: true,
	logLevel: 'warning',
});
assert.equal(warnings.length, 0, 'The bundle must build without warnings');
rmSync(file + '.map', { force: true });

const [{ imports }] = Object.values(metafile.outputs);
for (const { path, external } of imports)
	assert.ok(
		external && builtinModules.includes(path.replace(/^node:/, '')),
		'Not bundled: ' + path,
	);

const packages = new Map();
for (const input of Object.keys(metafile.inputs)) {
	const folder = input.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
	if (!folder) continue;
	const { name, version, license, repository } = JSON.parse(
		readFileSync(folder + '/package.json', 'utf8'),
	);
	packages.set(name + ' ' + version, { name, version, license, repository, folder });
}
// An already bundled file would pass as input but list no libraries.
assert.ok(packages.size, 'Compile nodes/Imap/vendor.ts before bundling');
const allowed = ['MIT', 'MIT-0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'MPL-2.0'];
const sections = [...packages.values()]
	.sort((a, b) => (a.name + a.version < b.name + b.version ? -1 : 1))
	.map(({ name, version, license, repository, folder }) => {
		// Of a choice of licenses, the first one applies.
		const chosen = license.replace(/^\((.+?) OR .*\)$/, '$1');
		assert.ok(allowed.includes(chosen), name + ' has an unexpected license: ' + license);
		const text = readdirSync(folder).find((f) => /^licen[sc]e/i.test(f));
		assert.ok(text && existsSync(folder + '/' + text), name + ' has no license text');
		const url = typeof repository === 'string' ? repository : repository?.url;
		return [
			`${name} ${version}`,
			`License: ${chosen}`,
			`Source: https://www.npmjs.com/package/${name}/v/${version}${url ? ' and ' + url : ''}`,
			'',
			readFileSync(folder + '/' + text, 'utf8').trim(),
		].join('\n');
	});
writeFileSync(
	'THIRD_PARTY_LICENSES.txt',
	[
		'dist/nodes/Imap/vendor.js contains the following libraries. It is built from their unmodified releases.',
		...sections,
	].join('\n\n' + '='.repeat(80) + '\n\n') + '\n',
);
console.log(`Bundled ${packages.size} libraries into ${file}`);
