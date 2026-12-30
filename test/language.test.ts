import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { INodeTypeDescription } from 'n8n-workflow';
import { ImapApi } from '../credentials/ImapApi.credentials';
import { ImapGoogleOAuth2Api } from '../credentials/ImapGoogleOAuth2Api.credentials';
import { ImapMicrosoftOAuth2Api } from '../credentials/ImapMicrosoftOAuth2Api.credentials';
import { Imap } from '../nodes/Imap/Imap.node';
import { ImapTrigger } from '../nodes/Imap/ImapTrigger.node';
import { textsFor, translate, type Texts } from '../nodes/Imap/helpers/language';

const forms: Array<[string, object]> = [
	['node', new Imap().description],
	['trigger', new ImapTrigger().description],
	...[ImapApi, ImapGoogleOAuth2Api, ImapMicrosoftOAuth2Api].map((type): [string, object] => {
		const { name, properties } = new type();
		return [name, { properties }];
	}),
];
/** Knows every text or none, and remembers for what it was asked. */
function pseudo(known = true) {
	const asked = new Set<string>();
	const texts = new Proxy({} as Texts, {
		get(_, key: string) {
			asked.add(key);
			return known ? `«${key.replace(/^[^:]*: /, '')}»` : undefined;
		},
	});
	return { asked, texts };
}
/** Everything but the texts that people read. */
const identity = (part: unknown): unknown =>
	JSON.parse(
		JSON.stringify(part, function (key, value) {
			const label = key === 'name' && 'value' in (this as object);
			const text = ['displayName', 'description', 'hint', 'placeholder', 'action'].includes(key);
			return label || (text && typeof value === 'string') ? undefined : value;
		}),
	);

describe('interface in another language', () => {
	it.each(forms)('reaches every text of the %s and changes nothing else', (_name, form) => {
		const translated = translate(form, pseudo().texts);
		expect(identity(translated)).toEqual(identity(form));
		const { properties } = translated as INodeTypeDescription;
		const english: string[] = [];
		const visit = (part: any) => {
			if (Array.isArray(part)) return part.forEach(visit);
			if (part.type === 'hidden') return;
			for (const key of ['displayName', 'description', 'hint', 'placeholder', 'action'])
				if (part[key] && !/^«.*»$/s.test(part[key])) english.push(part[key]);
			if ('value' in part && !/^«.*»$/s.test(part.name)) english.push(part.name);
			visit(part.options ?? []);
		};
		visit(properties);
		expect(english).toEqual([]);
	});
	it('can use different words for the same text in different places', () => {
		const field = (name: string, label: string) => ({
			displayName: 'Flag',
			name,
			options: [{ name: label, value: 'flag', action: 'Flag' }],
		});
		const form = { properties: [field('operation', 'Flag'), field('flag', 'Other')] };
		expect(translate(form, { Flag: 'Markierung', 'operation.flag: Flag': 'Markieren' })).toEqual({
			properties: [
				{
					displayName: 'Markierung',
					name: 'operation',
					options: [{ name: 'Markieren', value: 'flag', action: 'Markieren' }],
				},
				{
					displayName: 'Markierung',
					name: 'flag',
					options: [{ name: 'Other', value: 'flag', action: 'Markierung' }],
				},
			],
		});
	});
	it('stays English without a usable translation', () => {
		const folder = mkdtempSync(join(tmpdir(), 'languages-'));
		try {
			writeFileSync(join(folder, 'de.json'), '{ "Folder": "Ordner", "Empty": "" }');
			writeFileSync(join(folder, 'fr.json'), '{ broken');
			expect(textsFor('de', folder)).toMatchObject({ Folder: 'Ordner' });
			expect(textsFor('de-AT', folder)).toMatchObject({ Folder: 'Ordner' });
			for (const language of [undefined, 'en', 'fr', 'es', '../de', ''])
				expect(textsFor(language, folder)).toEqual({});
			const form = [
				{ displayName: 'Empty', name: 'a' },
				{ displayName: 'Other', name: 'b' },
			];
			expect(translate(form, textsFor('de', folder))).toEqual(form);
		} finally {
			rmSync(folder, { recursive: true });
		}
	});
	it('has complete language files', () => {
		const { asked, texts } = pseudo(false);
		for (const [, form] of forms) translate(form, texts);
		const folder = 'nodes/Imap/languages';
		for (const file of existsSync(folder) ? readdirSync(folder) : []) {
			const known = JSON.parse(readFileSync(join(folder, file), 'utf8')) as Texts;
			// Update a file with: node scripts/texts.mjs <language>
			expect(Object.keys(known).filter((key) => !asked.has(key))).toEqual([]);
			expect([...asked].filter((key) => !/^[\w.]*: /.test(key) && !known[key])).toEqual([]);
		}
	});
});
