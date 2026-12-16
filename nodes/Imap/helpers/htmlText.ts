import { htmlToText, type FormatCallback, type HtmlToTextOptions } from 'html-to-text';
import { simpleParser } from 'mailparser';

export type TextLinks = 'all' | 'links' | 'none';

// Keep the visible description of a picture, not its address.
const alt: FormatCallback = (elem, _walk, builder) =>
	builder.addInline(' ' + (elem.attribs?.alt ?? '') + ' ');
// Adjacent cells have no separator of their own. A code must not merge with its label.
const cell: FormatCallback = (elem, walk, builder) => {
	walk(elem.children, builder);
	builder.addInline(' ');
};

/** Convert HTML without picture addresses and optionally without any link targets. */
export async function htmlText(html: string, links: Exclude<TextLinks, 'all'>): Promise<string> {
	// Mailparser refuses HTML nested deeply enough to block n8n and returns no text for it.
	const probe = await simpleParser(
		Buffer.concat([
			Buffer.from('Content-Type: text/html; charset=utf-8\r\n\r\n'),
			Buffer.from(html),
		]),
	);
	if (!probe.text) return '';
	const options: HtmlToTextOptions = {
		wordwrap: false,
		limits: { maxDepth: 1000 },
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
			...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((selector) => ({
				selector,
				options: { uppercase: false },
			})),
			...(links === 'none' ? [{ selector: 'a', options: { ignoreHref: true } }] : []),
		],
	};
	return htmlToText(html, options);
}
