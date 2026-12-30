// Lists the English texts of all forms for translators.
//   node scripts/texts.mjs      shows every text with the places where it appears
//   node scripts/texts.mjs de   creates or updates nodes/Imap/languages/de.json
// Build the package first. An empty translation shows the English text.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { n8n } = require('../package.json');
const { translate } = require('../dist/nodes/Imap/helpers/language.js');

const places = new Map();
let placed;
/** Notes what the forms ask for, which is every text first with its place and then alone. */
const recorder = new Proxy(
	{},
	{
		get(_, key) {
			if (placed === undefined) placed = key;
			else {
				const place = placed.slice(0, -key.length - 2);
				places.set(key, (places.get(key) ?? new Set()).add(place));
				placed = undefined;
			}
		},
	},
);
for (const file of [...n8n.nodes, ...n8n.credentials]) {
	const type = file.split('/').pop().split('.')[0];
	const { description, properties } = new (require('../' + file)[type])();
	translate(description ?? { properties }, recorder);
}

const language = process.argv[2];
if (!language) {
	for (const [text, found] of places) console.log(`${text}\n    ${[...found].join(', ')}`);
	console.log(`\n${places.size} texts`);
} else {
	const folder = 'nodes/Imap/languages';
	const file = `${folder}/${language}.json`;
	const known = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
	const texts = Object.fromEntries([...places.keys()].map((text) => [text, known[text] ?? '']));
	// Keep translations for a single place, such as "operation.flag: Flag".
	for (const [text, found] of places)
		for (const place of found) {
			const key = `${place}: ${text}`;
			if (known[key]) texts[key] = known[key];
		}
	mkdirSync(folder, { recursive: true });
	writeFileSync(file, JSON.stringify(texts, null, '\t') + '\n');
	const open = Object.values(texts).filter((text) => !text).length;
	console.log(`${file}: ${Object.keys(texts).length} texts, ${open} without a translation`);
}
