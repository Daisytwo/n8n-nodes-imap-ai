import type { FormatCallback, HtmlToTextOptions, SelectorDefinition } from 'html-to-text';
import { htmlToText, Parser, Tokenizer } from '../vendor';

export type TextLinks = 'all' | 'links' | 'none';

const spaces = /[ \t\r\n\f\u200b]/;
const headings = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
const lists = ['ol', 'ul'];
/** Elements that start a new line and thereby end a word. */
const blocks = new Set([
	...headings,
	...lists,
	...['article', 'aside', 'blockquote', 'br', 'div', 'footer', 'form', 'header', 'hr', 'main'],
	...['nav', 'p', 'pre', 'section', 'table'],
]);
/** Elements whose text is processed once more when they end, weighted by the measured time. */
const reworked = new Map<string, number>([
	...headings.map((name): [string, number] => [name, 1]),
	...lists.map((name): [string, number] => [name, 1]),
	['a', 5],
	['blockquote', 1],
	['li', 1],
]);
const maxDepth = 1000;
const maxLength = 16000000;
// About half a second. Ordinary newsletters and long conversations need less than a tenth of it.
const maxEffort = 50000000;

/**
 * Whether the conversion stays fast. Every nested quote, list or link handles all text inside it
 * again, so a small message can otherwise block n8n for minutes or use up its memory.
 */
function affordable(html: string): boolean {
	if (html.length > maxLength) return false;
	let endTags = 0;
	for (let at = html.indexOf('</'); at >= 0; at = html.indexOf('</', at + 2)) endTags++;
	let effort = 0;
	let depth = 0;
	let deepest = 0;
	let rework = 0;
	let indent = 0;
	let list = 0;
	let pre = 0;
	let word = 0;
	const step = (cost: number) => {
		effort += cost;
		if (depth > maxDepth || effort > maxEffort) parser.pause();
	};
	const add = (length: number, lines: number) =>
		step(100 + length * (1 + rework) + (lines + length / 20) * indent * indent);
	const count = (name: string, by: 1 | -1) => {
		depth += by;
		rework += by * (reworked.get(name) ?? 0);
		if (name === 'blockquote' || name === 'li') indent += by;
		if (name === 'pre') pre += by;
		if (lists.includes(name)) list += by;
		// An item outside of a list does not start a line.
		if (blocks.has(name) || (list && name === 'li')) word = 0;
	};
	const parser = new Parser({
		onopentagname(name) {
			count(name, 1);
			// A line is drawn as a row of dashes.
			add(name === 'hr' ? 80 : 0, 1);
			// The parser compares every end tag with all open elements.
			if (depth > deepest) step(endTags / 5);
			deepest = Math.max(depth, deepest);
		},
		onclosetag: (name) => count(name, -1),
		onattribute(name, value) {
			if (['alt', 'href', 'src'].includes(name) && !value.startsWith('data:')) add(value.length, 0);
		},
		ontext(text) {
			add(text.length, pre ? text.split('\n').length : 1);
			// Pieces of a long word are joined one by one, each time copying the whole word.
			step(word / 10);
			if (!spaces.test(text)) word += text.length;
			else for (word = 0; !spaces.test(text[text.length - 1 - word]); ) word++;
		},
	});
	parser.end(html);
	return depth <= maxDepth && effort <= maxEffort;
}

/** All text in one pass without layout, for HTML that is too large or nested too deeply. */
function bareText(html: string): string {
	const text: string[] = [];
	let hidden = '';
	let pre = 0;
	const ignore = () => {};
	const name = (start: number, end: number) => html.slice(start, end).toLowerCase();
	const boundary = (tag: string) => {
		if (blocks.has(tag) || tag === 'li' || tag === 'tr') text.push('\n');
		else if (tag === 'td' || tag === 'th') text.push(' ');
	};
	const tokenizer = new Tokenizer(
		{ decodeEntities: true },
		{
			ontext(start, end) {
				if (hidden) return;
				const part = html.slice(start, end);
				text.push(pre ? part : part.replace(/\s+/g, ' '));
			},
			ontextentity(code) {
				if (!hidden) text.push(String.fromCodePoint(code));
			},
			onopentagname(start, end) {
				const tag = name(start, end);
				if (['script', 'style', 'title'].includes(tag)) hidden = tag;
				if (tag === 'pre') pre++;
				boundary(tag);
			},
			onclosetag(start, end) {
				const tag = name(start, end);
				if (tag === hidden) hidden = '';
				if (tag === 'pre' && pre) pre--;
				boundary(tag);
			},
			onattribdata: ignore,
			onattribentity: ignore,
			onattribend: ignore,
			onattribname: ignore,
			oncdata: ignore,
			oncomment: ignore,
			ondeclaration: ignore,
			onend: ignore,
			onopentagend: ignore,
			onprocessinginstruction: ignore,
			onselfclosingtag: ignore,
		},
	);
	tokenizer.write(html);
	tokenizer.end();
	return text
		.join('')
		.replace(/[^\S\n]+/g, ' ')
		.replace(/ ?\n ?/g, '\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

// Keep the visible description of a picture, not its address.
const alt: FormatCallback = (elem, _walk, builder) =>
	builder.addInline(' ' + (elem.attribs?.alt ?? '') + ' ');
// Adjacent cells have no separator of their own. A code must not merge with its label.
const cell: FormatCallback = (elem, walk, builder) => {
	walk(elem.children, builder);
	builder.addInline(' ');
};
// The content of an embedded picture is not an address.
const pathRewrite = (path: string) => (/^\s*data:/i.test(path) ? '' : path);
const limits = { maxDepth };
const readable = (anchor: SelectorDefinition['options']): HtmlToTextOptions => ({
	wordwrap: false,
	limits,
	formatters: { alt, cell },
	selectors: [
		{ selector: 'img', format: 'alt' },
		{ selector: 'td', format: 'cell' },
		{ selector: 'th', format: 'cell' },
		{
			selector: 'tr',
			format: 'block',
			options: { leadingLineBreaks: 1, trailingLineBreaks: 1 },
		},
		// The default capitals would alter a case-sensitive code in a heading.
		...headings.map((selector) => ({ selector, options: { uppercase: false } })),
		{ selector: 'a', options: anchor },
	],
});
const options: Record<TextLinks, HtmlToTextOptions> = {
	// The defaults of the library, as in all earlier versions.
	all: {
		limits,
		selectors: ['a', 'img'].map((selector) => ({ selector, options: { pathRewrite } })),
	},
	links: readable({ pathRewrite }),
	none: readable({ ignoreHref: true }),
};

/** Convert HTML to text, with all addresses, without those of pictures or without any. */
export function htmlText(html: string, links: TextLinks): string {
	if (affordable(html)) {
		try {
			return htmlToText(html, options[links]);
		} catch {
			// Some markup is too much for the library, such as an extreme list number.
		}
	}
	return bareText(html);
}
