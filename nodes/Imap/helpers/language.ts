import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Texts of the forms in another language. Each English text leads to its translation. If a text
 * needs different words in different places, the place comes first, as in "operation.flag: Flag".
 */
export type Texts = Record<string, string>;

const visible = ['displayName', 'description', 'hint', 'placeholder', 'action'];
const nested = ['properties', 'options', 'values'];

/** Replace the texts that people read. Names, values and conditions stay as they are. */
export function translate<T>(part: T, texts: Texts, place = ''): T {
	if (Array.isArray(part)) return part.map((entry) => translate(entry, texts, place)) as T;
	if (!part || typeof part !== 'object') return part;
	const result = { ...part } as Record<string, unknown>;
	if (result.type === 'hidden') return part;
	// An option has a value and a visible name. The name of a field is what workflows refer to.
	const isOption = 'value' in result;
	const id = isOption ? result.value : 'properties' in result ? '' : result.name;
	const here = [place, id].filter(Boolean).join('.');
	for (const key of isOption ? [...visible, 'name'] : visible) {
		const text = result[key];
		if (typeof text === 'string' && text && !text.startsWith('='))
			result[key] = texts[`${here}: ${text}`] || texts[text] || text;
	}
	for (const key of nested) if (result[key]) result[key] = translate(result[key], texts, here);
	return result as T;
}

/** The translation for the language of this n8n, or nothing if there is none. */
export function textsFor(language = 'en', folder = join(__dirname, '..', 'languages')): Texts {
	if (!/^[a-z]{2,3}(?:-[a-z]{2,4})?$/i.test(language)) return {};
	for (const name of [language, language.split('-')[0]])
		try {
			return JSON.parse(readFileSync(join(folder, name + '.json'), 'utf8'));
		} catch {
			// Without a translation, the forms stay English.
		}
	return {};
}

// n8n loads translations for its own nodes only, so this package applies them itself.
const own = textsFor(process.env.N8N_DEFAULT_LOCALE);
export const localized = <T>(part: T): T => translate(part, own);
