// Report known vulnerabilities of the libraries inside dist/nodes/Imap/vendor.js. They are
// development dependencies, so "npm audit --omit=dev" does not see them. Tools that are never
// published, such as the linter, are only counted.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const licenses = readFileSync('THIRD_PARTY_LICENSES.txt', 'utf8');
const bundled = new Set([...licenses.matchAll(/^(\S+ \d\S*)\nLicense: /gm)].map((x) => x[1]));
assert.ok(bundled.size, 'Run the build first. It lists the bundled libraries');

// npm exits with an error if it finds anything.
const { stdout } = spawnSync('npm', ['audit', '--json'], { encoding: 'utf8', maxBuffer: 1e8 });
const { vulnerabilities, error, message } = JSON.parse(stdout);
assert.ok(vulnerabilities, 'npm audit failed: ' + (message ?? JSON.stringify(error)));

const affected = [];
for (const { name, severity, nodes, via } of Object.values(vulnerabilities))
	for (const node of nodes) {
		const { version } = JSON.parse(readFileSync(node + '/package.json', 'utf8'));
		if (!bundled.has(name + ' ' + version)) continue;
		const reasons = via.map((x) =>
			typeof x === 'string' ? 'through ' + x : `${x.title} ${x.url}`,
		);
		affected.push({ name, version, severity, reasons });
	}
for (const { name, version, severity, reasons } of affected)
	console.log(`${severity}: ${name} ${version}\n  ${reasons.join('\n  ')}`);
console.log(
	`${affected.length} of ${bundled.size} bundled libraries are affected, ` +
		`and ${Object.keys(vulnerabilities).length} packages in total.`,
);
if (affected.some(({ severity }) => ['high', 'critical'].includes(severity))) process.exitCode = 1;
