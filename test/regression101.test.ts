import { it, expect, vi } from 'vitest';
import { Readable } from 'node:stream';
import { calendar } from '../nodes/Imap/actions/calendar';
import { Budget } from '../nodes/Imap/helpers/parts';
import { itemsV1 } from '../nodes/Imap/helpers/triggerV1';
import { scan } from '../nodes/Imap/helpers/watch';
import { cleanText } from '../nodes/Imap/actions/email';

const settings = {
	folder: 'INBOX',
	events: ['newMessage'],
	filters: {},
	options: { includeBody: true },
};
const warning = () => ({ logger: { warn: vi.fn() } });
const meta = { event: 'new', mailbox: 'INBOX', uid: 7, size: 100, subject: 'Confidential' };
it.each([100, undefined, 1])(
	'continues past oversized messages with reported size %s',
	async (size) => {
		const ctx = warning();
		const download = vi.fn(async (uid: string) => ({
			content: Readable.from([
				Buffer.from(uid === '7' ? 'x'.repeat(65) : 'Subject: Test\r\n\r\nHello'),
			]),
		}));
		const rows = await itemsV1(
			ctx as any,
			{ download } as any,
			[
				{ ...meta, size },
				{ ...meta, uid: 8, size: 22 },
			],
			settings,
			64,
		);
		expect(rows[0].json).toMatchObject({
			uid: 7,
			contentSkipped: true,
			skipReason: 'sizeLimitExceeded',
			maxBytes: 64,
		});
		expect(rows[0].json.textPlain).toBeUndefined();
		expect(rows[0].binary).toBeUndefined();
		expect(rows[1].json.textPlain).toContain('Hello');
		expect(download).toHaveBeenCalledTimes(size === 100 ? 1 : 2);
		expect(ctx.logger.warn).toHaveBeenCalledOnce();
		expect(JSON.stringify(ctx.logger.warn.mock.calls)).not.toContain('Confidential');
	},
);
it('propagates actual download failures for retry', async () => {
	await expect(
		itemsV1(
			warning() as any,
			{
				download: async () => {
					throw new Error('offline');
				},
			} as any,
			[meta],
			settings,
			150,
		),
	).rejects.toThrow('offline');
});
const source =
	'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:test1\r\nDTSTART:20270101T120000Z\r\nSUMMARY:Prüfung Straße\r\nLOCATION:Köln\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
function invitation(op: string, charset?: string, bytes = Buffer.from(source, 'latin1')) {
	const ctx = {
		getNodeParameter: () => -1,
		helpers: { prepareBinaryData: async (data: Buffer) => ({ data }) },
	};
	const client = {
		fetchOne: async () => ({ bodyStructure: { type: 'text/calendar', parameters: { charset } } }),
		download: async () => ({ content: Readable.from([bytes]) }),
	};
	return calendar(ctx as any, client as any, 'INBOX', 1, op, 0, new Budget(10000), 20);
}
it.each(['meetingDetails', 'prepareSync', 'extractInvitation'])(
	'decodes ISO-8859-1 for %s',
	async (op) => {
		const [row] = await invitation(op, 'ISO-8859-1');
		expect(row.json.summary).toBe('Prüfung Straße');
		expect(row.json.invitationIcs ?? row.json.ics ?? row.json.location).toContain('Köln');
	},
);
it('keeps downloaded ICS bytes original and defaults to UTF-8 for parsing', async () => {
	const [file] = await invitation('extractIcs', 'ISO-8859-1');
	expect(file.binary?.data.data).toEqual(Buffer.from(source, 'latin1'));
	expect(
		(await invitation('meetingDetails', undefined, Buffer.from(source)))[0].json.location,
	).toBe('Köln');
});
// Dovecot reports charset=us-ascii for a text part that declares none.
it.each(['us-ascii', 'US-ASCII', 'ascii'])(
	'reads UTF-8 calendar text reported as %s',
	async (charset) => {
		for (const op of ['meetingDetails', 'prepareSync', 'extractInvitation']) {
			const [row] = await invitation(op, charset, Buffer.from(source));
			expect(row.json.summary).toBe('Prüfung Straße');
			expect(row.json.invitationIcs ?? row.json.ics ?? row.json.location).toContain('Köln');
		}
	},
);
it('still reads single-byte calendar text reported as us-ascii', async () => {
	const [row] = await invitation('meetingDetails', 'us-ascii');
	expect(row.json.summary).toBe('Prüfung Straße');
});
it('never silently syncs unreadable calendar text', async () => {
	await expect(invitation('prepareSync', 'utf-8')).rejects.toThrow(/charset/i);
	await expect(invitation('prepareSync', 'unsupported-label')).rejects.toThrow(/charset/i);
});
it('fetches envelopes only for new mail in a changed folder', async () => {
	const requests: any[] = [];
	const client = {
		mailbox: { uidValidity: 2n },
		search: async () => [1, 2],
		async *fetch(ids: number[], query: any) {
			requests.push([ids, query.envelope]);
			for (const uid of ids) yield { uid, flags: new Set(['Seen']), envelope: { subject: 'new' } };
		},
	};
	const { items } = await scan(
		client as any,
		'INBOX',
		'changed',
		{ validity: '2', last: 1, flags: { 1: [], 3: [] } },
		true,
	);
	expect(requests).toEqual([
		[[1], false],
		[[2], true],
	]);
	expect(items.map((i) => i.event)).toEqual(['flags', 'new', 'deleted']);
	expect(items[1].subject).toBe('new');
});
it.each(['On Friday John wrote:', 'Am Freitag schrieb Lisa:', '-----Original Message-----'])(
	'removes replies below %s',
	(header) => {
		expect(cleanText('Top\r\n' + header + '\r\nHistory', { stripQuotes: true })).toBe('Top');
	},
);
it('preserves long normal lines and removes quoted lines', () => {
	const line = 'Am Montag ' + 'Text '.repeat(40000) + 'Ende';
	expect(cleanText(line + '\n> quoted', { stripQuotes: true })).toBe(line);
});
