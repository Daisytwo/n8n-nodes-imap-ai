import { describe, it, expect, vi } from 'vitest';
import { buildSearchQuery } from '../nodes/Imap/helpers/search';
import { parts, matching, Budget } from '../nodes/Imap/helpers/parts';
import { cleanText, collect, read } from '../nodes/Imap/actions/email';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { policy } from '../nodes/Imap/helpers/policy';

describe('Search', () => {
	it.each([
		{ seen: true, unseen: true },
		{ before: '2026-02-29' },
		{ since: 'invalid' },
		{ since: '2026-01-03', before: '2026-01-03' },
		{ since: '2026-01-01', lastDays: 2 },
		{ uid: '1,,2' },
		{ uid: '0:*' },
		{ larger: 5, smaller: 1 },
		{ headerName: 'bad header' },
		{ or: '[{}]' },
		{ not: '{"filename":"xyz"}' },
	])('rejects invalid filters %j', (f) => expect(() => buildSearchQuery(f)).toThrow());
	it('handles dates, ID, custom headers and boolean predicates', () => {
		const q = buildSearchQuery(
			{
				lastDays: 7,
				unseen: true,
				headerName: 'X-Client',
				headerValue: 'demo',
				messageId: '<a>',
				or: '[{"from":"a"},{"subject":"b"}]',
				not: '{"flagged":true}',
			},
			new Date('2026-01-04T20:00:00Z'),
		);
		expect(q).toEqual({
			since: new Date('2025-12-29'),
			seen: false,
			header: { 'X-Client': 'demo', 'Message-ID': '<a>' },
			or: [{ from: 'a' }, { subject: 'b' }],
			not: { flagged: true },
		});
	});
	it('never applies an implicit size threshold', () =>
		expect(buildSearchQuery({ hasAttachment: true })).toEqual({ all: true }));
	const file = { part: '1.2', type: 'application/pdf', size: 4, parameters: { name: 'tiny.pdf' } };
	const plain = { type: 'text/plain', size: 200000 };
	it('matches MIME and filename on the same nested part', () => {
		const list = parts({
			type: 'multipart/mixed',
			childNodes: [
				plain,
				{
					type: 'multipart/alternative',
					childNodes: [file, { part: '1.3', type: 'text/calendar' }],
				},
			],
		});
		expect(list).toHaveLength(2);
		expect(matching(list, { filename: 'TINY', mimeType: 'application/*' })).toHaveLength(1);
		expect(matching(list, { filename: 'TINY', mimeType: 'text/*' })).toHaveLength(0);
	});
	function fake() {
		return {
			mailbox: { path: 'INBOX', uidValidity: 77n },
			search: async () => [1, 2, 3, 4],
			async *fetch(ids: number[]) {
				for (const uid of [...ids].sort())
					yield {
						uid,
						flags: new Set(),
						bodyStructure: uid % 2 ? file : plain,
						internalDate: new Date(uid * 1000),
					};
			},
			async mailboxOpen(path: string) {
				return { path, uidValidity: 88n };
			},
		} as any;
	}
	it('applies paging after MIME filtering and respects UID order', async () => {
		const x = await collect(fake(), ['INBOX'], {}, { hasAttachment: true }, { offset: 1 }, 1);
		expect(x.hits.map((h) => h.uid)).toEqual([1]);
	});
	it('sorts across folders before limiting', async () => {
		const x = await collect(fake(), ['INBOX', 'Archive'], {}, {}, {}, 2);
		expect(x.hits.map((h) => h.uid)).toEqual([4, 4]);
		expect(x.hits[0].mailbox).not.toEqual(x.hits[1].mailbox);
	});
	it('preserves order on reversed FETCH and caps output', async () => {
		const ctx = {
			getNodeParameter: (k: string, i: number, d: unknown) => (k === 'options' ? { limit: 50 } : d),
		} as any;
		const results = await read(
			ctx,
			fake(),
			'INBOX',
			'search',
			0,
			policy({ maxResults: 2 }),
			new Budget(200),
		);
		expect(results.map((x) => x.json.uid)).toEqual([4, 3]);
	});
	it('does not download bodies to count matches', async () => {
		const client = fake();
		client.fetch = vi.fn();
		expect((await collect(client, ['INBOX'], {}, {}, {}, 1, true)).count).toBe(4);
		expect(client.fetch).not.toHaveBeenCalled();
	});
	it('reports server failure instead of empty search', async () => {
		const c = fake();
		c.search = async () => false;
		await expect(collect(c, ['INBOX'], {}, {}, {}, 2)).rejects.toThrow('rejected');
	});
	it('cleans signatures and quote lines before truncating', () => {
		expect(
			cleanText('hello\r\n> quote\r\n-- \r\nbye', { stripQuotes: true, stripSignature: true }),
		).toBe('hello');
		expect(cleanText('abcde', { maxTextLength: 3 })).toBe('abc');
	});
	it('rejects oversized streams instead of silently truncating', async () => {
		const c = {
			download: async () => ({ content: Readable.from([Buffer.from('abc'), Buffer.from('de')]) }),
		} as any;
		const b = new Budget(4);
		await expect(buffer(await b.stream(c, 1))).rejects.toThrow('size limit');
	});
});

it('selects a plain-text preview without embedded mail or text attachments', async () => {
	const { previewPart } = await import('../nodes/Imap/helpers/parts');
	const picked = previewPart({
		type: 'multipart/mixed',
		childNodes: [
			{ type: 'text/plain', disposition: 'attachment', part: '1' },
			{ type: 'message/rfc822', childNodes: [{ type: 'text/plain', part: '2.1' }] },
			{
				type: 'multipart/alternative',
				childNodes: [
					{ type: 'text/html', part: '3.1' },
					{ type: 'text/plain', part: '3.2' },
				],
			},
		],
	});
	expect(picked?.part).toBe('3.2');
});
