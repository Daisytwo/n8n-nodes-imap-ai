import { describe, expect, it, vi } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import type { ImapFlow } from 'imapflow';
import { route } from '../nodes/Imap/Imap.node';
import { policy } from '../nodes/Imap/helpers/policy';
import { headerList, senderCheck, unsubscribe } from '../nodes/Imap/helpers/headerInfo';

const list = (...lines: string[]) => headerList(Buffer.from(lines.join('\r\n') + '\r\n\r\n'));
const check = (...lines: string[]) => senderCheck(list(...lines));
const AR = 'Authentication-Results: ';

describe('header list', () => {
	it('unfolds fields, keeps their order and stops at the body', () => {
		const raw = 'B: 1\r\n 2\r\n\t3\r\nno field\r\nA : x:y\r\nB: ä\r\n\r\nC: body';
		const expected = [
			{ name: 'b', value: '1 2\t3' },
			{ name: 'a', value: 'x:y' },
			{ name: 'b', value: 'ä' },
		];
		expect(headerList(Buffer.from(raw))).toEqual(expected);
		expect(headerList(Buffer.from(raw.replace(/\r/g, '')))).toEqual(expected);
		expect(headerList(Buffer.from('A: 1'))).toEqual([{ name: 'a', value: '1' }]);
		expect(headerList(Buffer.alloc(0))).toEqual([]);
	});
});

describe('sender check', () => {
	it('reads the results of common servers', () => {
		// Google
		expect(
			check(
				'Received: by 2002:a05 with SMTP id x',
				'ARC-Authentication-Results: i=1; mx.google.com; dmarc=fail',
				'Received: from a.example by mx.google.com',
				AR + 'mx.google.com;',
				'       dkim=pass header.i=@shop.example header.s=k1 header.b=abc;',
				'       spf=pass (google.com: domain of x@shop.example designates 1.2.3.4) smtp.mailfrom=x@shop.example;',
				'       dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=shop.example',
			),
		).toEqual({ server: 'mx.google.com', spf: 'pass', dkim: 'pass', dmarc: 'pass' });
		// Microsoft without a server name
		expect(
			check(
				AR +
					'spf=fail (sender IP is 1.2.3.4) smtp.mailfrom=x.example; dkim=none (message not signed)',
				' header.d=none;dmarc=fail action=quarantine header.from=x.example;compauth=fail reason=000',
			),
		).toEqual({ server: null, spf: 'fail', dkim: 'none', dmarc: 'fail' });
		// One header per filter
		expect(
			check(
				AR + 'mail.example 1; dmarc=pass header.from=a.example',
				'DKIM-Filter: OpenDKIM',
				AR + 'MAIL.example; dkim=fail; dkim=pass header.d=a.example',
				AR + 'mail.example; spf=none smtp.helo=x; spf=softfail smtp.mailfrom=a.example',
				'Received: from a.example by mail.example',
			),
		).toEqual({ server: 'mail.example', spf: 'softfail', dkim: 'pass', dmarc: 'pass' });
	});
	it('reports missing results as null', () => {
		const none = { server: null, spf: null, dkim: null, dmarc: null };
		expect(check('From: a@example.org')).toEqual(none);
		expect(check(AR + 'mx.example; none')).toEqual({ ...none, server: 'mx.example' });
		expect(check(AR)).toEqual(none);
		expect(check(AR + '"mx.example"; dmarc=pass').server).toBe('mx.example');
	});
	it('ignores headers the sender added', () => {
		expect(
			check(
				AR + 'mx.example; spf=pass smtp.mailfrom=evil.example',
				AR + 'other.example; dmarc=pass',
				'Received: from evil.example by mx.example',
				AR + 'mx.example; dkim=pass; dmarc=pass',
			),
		).toEqual({ server: 'mx.example', spf: 'pass', dkim: null, dmarc: null });
	});
	it('ignores results hidden in comments, quotes and properties', () => {
		expect(
			check(
				AR +
					'mx.example; spf=fail (a; dmarc=pass (b; dkim=pass) \\) ; dkim=pass) smtp.mailfrom="x; dmarc=pass; \\"; dkim=pass"@evil.example; dkim=none reason=dmarc=pass; dmarc=fail',
			),
		).toEqual({ server: 'mx.example', spf: 'fail', dkim: 'none', dmarc: 'fail' });
	});
	it('can be limited to one server', () => {
		const headers = list(
			AR + 'forged.example; dmarc=pass',
			'Received: from forged.example',
			AR + 'mx.example; dmarc=fail',
		);
		expect(senderCheck(headers, ' MX.example ')).toMatchObject({
			server: 'mx.example',
			dmarc: 'fail',
		});
		expect(senderCheck(headers, 'mx.example.org')).toEqual({
			server: null,
			spf: null,
			dkim: null,
			dmarc: null,
		});
	});
});

describe('unsubscribe link', () => {
	const read = (...lines: string[]) => unsubscribe(list(...lines));
	it('returns link and address and prefers HTTPS', async () => {
		expect(
			await read(
				'List-Unsubscribe: <mailto:u@news.example?subject=stop%201>, <http://news.example/a>,',
				' <https://news.example/u?a=1,2&b=',
				' 3>',
				'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
			),
		).toEqual({
			url: 'https://news.example/u?a=1,2&b=3',
			mailto: 'mailto:u@news.example?subject=stop%201',
			oneClick: true,
		});
		expect(await read('List-Unsubscribe: https://news.example/u')).toEqual({
			url: 'https://news.example/u',
			mailto: null,
			oneClick: false,
		});
	});
	it('decodes encoded headers', async () => {
		expect(
			await read(
				'List-Unsubscribe: =?us-ascii?Q?=3Chttps=3A=2F=2Fnews=2Eexample=2Fabc?=',
				' =?us-ascii?Q?def=3E?=',
			),
		).toMatchObject({ url: 'https://news.example/abcdef' });
	});
	it('reports one click only for HTTPS', async () => {
		const post = 'List-Unsubscribe-Post: List-Unsubscribe=One-Click';
		expect(await read('List-Unsubscribe: <http://news.example/u>', post)).toMatchObject({
			oneClick: false,
		});
		expect(await read('List-Unsubscribe: <mailto:u@news.example>', post)).toEqual({
			url: null,
			mailto: 'mailto:u@news.example',
			oneClick: false,
		});
	});
	it('returns null without a usable address', async () => {
		expect(await read('From: a@example.org')).toBeNull();
		expect(
			await read('List-Unsubscribe: <javascript:alert(1)>, <file:///etc/passwd>, <x>, NO'),
		).toBeNull();
	});
});

describe('node output', () => {
	const raw = Buffer.from(
		[
			AR + 'mx.example; dmarc=pass',
			'List-Unsubscribe: <https://news.example/u>',
			'Subject: News',
			'',
			'Text',
		].join('\r\n'),
	);
	async function run(operation: string, options: Record<string, unknown>) {
		const queries: any[] = [];
		const client = {
			mailbox: { path: 'INBOX', uidValidity: 12n },
			search: async () => [7],
			async *fetch(_ids: number[], query: any) {
				queries.push(query);
				yield {
					uid: 7,
					size: raw.length,
					envelope: { subject: 'News' },
					source: query.source ? raw : undefined,
					headers: query.headers ? raw.subarray(0, raw.indexOf('\r\n\r\n') + 4) : undefined,
				};
			},
		};
		const values: Record<string, unknown> = {
			resource: 'email',
			operation,
			mailbox: 'INBOX',
			uid: 7,
			options,
		};
		const ctx = {
			getNode: () => ({ name: 'Test', typeVersion: 2 }),
			getNodeParameter: (name: string, _i: number, def: unknown) => values[name] ?? def,
			helpers: { prepareBinaryData: vi.fn(async () => ({})) },
		} as unknown as IExecuteFunctions;
		const [{ json }] = await route(
			ctx,
			{ client: client as unknown as ImapFlow, permissions: policy({}) },
			0,
		);
		return { json, queries };
	}
	const both = { includeSenderCheck: true, includeUnsubscribe: true };
	it.each([
		['search', 'standard'],
		['search', 'metadata'],
		['search', 'compact'],
		['get', 'standard'],
		['get', 'full'],
		['get', 'raw'],
	])('adds the fields to %s in format %s', async (operation, format) => {
		const { json } = await run(operation, { format, ...both });
		expect(json.senderCheck).toMatchObject({ server: 'mx.example', dmarc: 'pass' });
		expect(json.unsubscribe).toMatchObject({ url: 'https://news.example/u' });
		expect('headers' in json).toBe(format === 'full');
	});
	it('keeps the output and the requests without the options', async () => {
		for (const operation of ['search', 'get']) {
			const { json, queries } = await run(operation, {});
			expect(json).not.toHaveProperty('senderCheck');
			expect(json).not.toHaveProperty('unsubscribe');
			expect(queries.some((q) => q.headers)).toBe(false);
		}
	});
});
