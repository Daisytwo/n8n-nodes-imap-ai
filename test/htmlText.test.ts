import { describe, expect, it } from 'vitest';
import { htmlText } from '../nodes/Imap/helpers/htmlText';

const repeat = (text: string, size: number) => text.repeat(Math.ceil(size / text.length));

describe('hostile HTML', () => {
	const text = repeat('Zeile ', 400000);
	// Each of these blocked or crashed n8n, or would have in the library alone.
	it.each([
		['quotes', '<blockquote>'.repeat(900) + text],
		['quotes with line breaks', '<blockquote>'.repeat(900) + repeat('Zeile<br>', 400000)],
		['lists', '<ul><li>'.repeat(450) + text],
		['links', '<a href="https://x.example">'.repeat(900) + text],
		['headings', '<h1>'.repeat(900) + text],
		['nesting', '<b>'.repeat(300000) + text],
		['one long word in many pieces', repeat('<span>Zeile</span>', 4000000)],
		['many small elements', repeat('<p>Zeile</p>', 6000000)],
		['end tags without a start', '<b>'.repeat(900) + '</i>'.repeat(1000000) + text],
		['list items outside of a list', repeat('<li>Zeile', 4000000)],
		['a long link in many quotes', `${'<blockquote>'.repeat(900)}<a href="${text}">Zeile</a>`],
	])(
		'converts %s quickly',
		(_name, html) => {
			for (const links of ['all', 'links', 'none'] as const) {
				const started = Date.now();
				expect(htmlText(html, links)).toContain('Zeile');
				// Slow machines and the coverage report need more than the usual half second.
				expect(Date.now() - started).toBeLessThan(10000);
			}
		},
		60000,
	);
	it('keeps the readable text of what it cannot lay out', () => {
		const html =
			'<html><head><title>Titel</title><style>p { color: red }</style></head><body>' +
			'<h1>Rechnung</h1><p>Betrag:&nbsp;5&euro; &amp;\n mehr</p><script>x()</script><!-- kein Text -->' +
			'<table><tr><td>PIN</td><td>1234</td></tr></table><ul><li>eins</li><li>zwei</li></ul>' +
			'<pre>a\n  b</pre>' +
			'<b>'.repeat(1001) +
			'Ende';
		expect(htmlText(html, 'all')).toBe(
			'Rechnung\n\nBetrag: 5€ & mehr\n\nPIN 1234\n\neins\n\nzwei\n\na\nb\nEnde',
		);
	});
	it('survives markup that the library refuses', () => {
		expect(htmlText('<ol type="i" start="10000"><li>Text</li></ol>', 'all')).toBe('Text');
	});
});

it('never puts the content of an embedded image or file into the text', () => {
	const html = `<p>Hallo</p><img src="data:image/png;base64,${'A'.repeat(500)}" alt="Logo"><a href="data:text/html,x">Klick</a>`;
	for (const links of ['all', 'links', 'none'] as const) {
		const result = htmlText(html, links);
		expect(result).not.toContain('data:');
		expect(result.replace(/\s+/g, ' ')).toMatch(/^Hallo Logo ?Klick$/);
	}
	expect(htmlText('<img src="https://i.example/a.png" alt="Logo">', 'all')).toBe(
		'Logo [https://i.example/a.png]',
	);
});
