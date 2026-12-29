import { describe, expect, it } from 'vitest';
import { parseRawEmail } from '../nodes/Imap/helpers/parser';

type Options = Parameters<typeof parseRawEmail>[3];
const text = (body = 'Hallo Text', type = 'text/plain; charset=utf-8') =>
	`Content-Type: ${type}\r\n\r\n${body}`;
const html = (body = '<p>Hallo <b>HTML</b></p>') => text(body, 'text/html; charset=utf-8');
const pdf =
	'Content-Type: application/pdf\r\nContent-Disposition: attachment; filename="a.pdf"\r\n\r\n%PDF';
const logo =
	'Content-Type: image/png\r\nContent-Disposition: inline; filename="logo.png"\r\nContent-ID: <logo>\r\n' +
	'Content-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=';
let boundaries = 0;
const multipart = (type: string, ...parts: string[]) => {
	const name = 'part' + ++boundaries;
	return [
		`Content-Type: multipart/${type}; boundary="${name}"\r\n`,
		...parts.map((part) => `--${name}\r\n${part}`),
		`--${name}--\r\n`,
	].join('\r\n');
};
const read = async (body: string, options: Options = {}, headers = '') => {
	const raw = Buffer.from(
		`From: Max <max@example.org>\r\nDate: Tue, 15 Dec 2026 18:00:00 +0000\r\n${headers}${body}`,
	);
	const helpers = { prepareBinaryData: async (data: Buffer) => ({ data }) };
	return (await parseRawEmail({ helpers } as any, raw, 1, options)).json;
};

describe('text of HTML messages', () => {
	it.each([
		['a file', multipart('mixed', html(), pdf)],
		['an embedded image', multipart('related', html(), logo)],
		['both', multipart('mixed', multipart('related', html(), logo), pdf)],
		['a blank plain version', multipart('alternative', text(' \r\n'), html())],
		['no plain version', multipart('alternative', html())],
	])('exists next to %s', async (_name, body) => {
		for (const textLinks of ['all', 'links', 'none'] as const)
			expect(await read(body, { textLinks })).toMatchObject({
				textPlain: 'Hallo HTML',
				textHtml: '<p>Hallo <b>HTML</b></p>',
			});
	});
	it('does not replace a plain version', async () => {
		const both = multipart('alternative', text(), html());
		for (const body of [both, multipart('mixed', both, pdf), multipart('related', both, logo)])
			expect((await read(body)).textPlain).toBe('Hallo Text');
	});
	it('keeps separate texts complete, unchanged and in their order', async () => {
		const link = 'Liste: https://x.example  zwei  Leerzeichen';
		const body = multipart('mixed', html(), pdf, text(link), html('<p>Ende</p>'));
		for (const textLinks of ['all', 'links', 'none'] as const)
			expect((await read(body, { textLinks })).textPlain).toBe(`Hallo HTML\n${link}\nEnde`);
	});
	it('converts every part on its own, so none can hide an expensive one', async () => {
		const hostile = '<blockquote>'.repeat(900) + 'Zeile '.repeat(60000);
		const started = Date.now();
		for (const start of ['<!--', '<svg>', '<style>', '<img alt="'])
			expect(
				(await read(multipart('mixed', text(), html(start), html(hostile)))).textPlain,
			).toContain('Zeile Zeile');
		expect(Date.now() - started).toBeLessThan(15000);
	}, 30000);
	it('includes the text of a forwarded message', async () => {
		const forwarded =
			'Content-Type: message/rfc822\r\nContent-Disposition: inline\r\n\r\nFrom: Eva <eva@example.org>\r\nSubject: Alt\r\n';
		const { textPlain } = await read(multipart('mixed', html(), forwarded + html('<p>innen</p>')));
		expect(textPlain).toMatch(/^Hallo HTML\n\nFrom: "Eva" <eva@example.org>\nSubject: Alt\n/);
		expect(textPlain).toMatch(/innen$/);
	});
});

describe('embedded images', () => {
	const body = multipart('related', html('<img src="cid:logo"><img src="cid:other">'), logo);
	it('stay references unless they are wanted in the HTML', async () => {
		expect((await read(body)).textHtml).toBe('<img src="cid:logo"><img src="cid:other">');
		expect((await read(body, { embedImages: true })).textHtml).toBe(
			'<img src="data:image/png;base64,iVBORw0KGgo="><img src="cid:other">',
		);
	});
	it('stop filling the HTML at a limit', async () => {
		const image = logo.replace('iVBORw0KGgo=', 'A'.repeat(4 * 1024 * 1024));
		const many = multipart('related', html('<img src="cid:logo">'.repeat(20)), image);
		const { textHtml = '' } = await read(many, { embedImages: true });
		expect(textHtml.match(/data:/g)).toHaveLength(5);
		expect(textHtml.match(/cid:/g)).toHaveLength(15);
	});
	it('are marked in the list of attachments', async () => {
		const mixed = multipart('mixed', multipart('related', html(), logo), pdf);
		expect((await read(mixed)).attachments).toEqual([
			{ part: '1.2', filename: 'logo.png', contentType: 'image/png', size: 8, embedded: true },
			{ part: '2', filename: 'a.pdf', contentType: 'application/pdf', size: 4 },
		]);
		const attached = logo.replace('inline', 'attachment');
		expect(
			(await read(multipart('related', html(), attached))).attachments?.[0],
		).not.toHaveProperty('embedded');
	});
});

describe('headers and addresses', () => {
	const extra =
		'Received: from a\r\n\tby b\r\nReceived: from c\r\nTo: Team: eva@example.org, Tom <tom@example.org>;\r\n' +
		'Subject: =?utf-8?Q?Gr=C3=BC=C3=9Fe?=\r\nX-Note: =?utf-8?B?w6Q=?= b\r\n';
	it('lists the members of a group', async () => {
		expect((await read(text(), {}, extra)).to).toEqual([
			{ address: 'eva@example.org', name: undefined },
			{ address: 'tom@example.org', name: 'Tom' },
		]);
	});
	it('returns headers as text or in the format of older nodes', async () => {
		const plain = await read(text(), { includeHeaders: true, plainHeaders: true }, extra);
		expect(plain.headers).toEqual({
			from: 'Max <max@example.org>',
			date: 'Tue, 15 Dec 2026 18:00:00 +0000',
			received: 'from a\tby b\nfrom c',
			to: 'Team: eva@example.org, Tom <tom@example.org>;',
			subject: 'Grüße',
			'x-note': 'ä b',
			'content-type': 'text/plain; charset=utf-8',
		});
		const older = await read(text(), { includeHeaders: true }, extra);
		expect(older.headers).toMatchObject({
			subject: 'Grüße',
			date: '"2026-12-15T18:00:00.000Z"',
			from: expect.stringContaining('"address":"max@example.org"'),
		});
	});
	it('does not invent a date', async () => {
		const raw = (date: string) => Buffer.from(`${date}Subject: x\r\n\r\nx`);
		const date = async (value: string) => (await parseRawEmail({} as any, raw(value), 1)).json.date;
		expect(await date('Date: gestern\r\n')).toBeUndefined();
		expect(await date('')).toBeUndefined();
		expect(await date('Date: Tue, 15 Dec 2026\r\n 19:00:00 +0100\r\n')).toBe(
			'2026-12-15T18:00:00.000Z',
		);
	});
});
