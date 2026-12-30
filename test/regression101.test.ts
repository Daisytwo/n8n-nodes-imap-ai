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
		getNode: () => ({ typeVersion: 3 }),
		getNodeParameter: () => -1,
		helpers: { prepareBinaryData: async (data: Buffer) => ({ data }) },
	};
	const client = {
		fetchOne: async () => ({ bodyStructure: { type: 'text/calendar', parameters: { charset } } }),
		download: async () => ({ content: Readable.from([bytes]) }),
	};
	const email = { mailbox: 'INBOX', uid: 1, uidValidity: '' };
	return calendar(ctx as any, client as any, email, op, 0, new Budget(10000), 20);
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
			requests.push([ids, !!query.envelope]);
			for (const uid of ids) yield { uid, flags: new Set(['Seen']), envelope: { subject: 'new' } };
		},
	};
	const { items } = await scan(
		client as any,
		'INBOX',
		'changed',
		{ validity: '2', last: 1, flags: { 1: [], 3: [] } },
		{ detailed: true },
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
const oldMessage = '\n\nAlter Text\nmit zwei Zeilen';
it.each([
	[
		'Gmail, wrapped before the address',
		'Am Mo., 21. Dez. 2026 um 10:00 Uhr schrieb Max Mustermann <\nmax.mustermann@example.org>:\n\n> alt',
	],
	[
		'Gmail in English, wrapped twice',
		'On Mon, Dec 21, 2026 at 10:00 AM Max Mustermann\n<max.mustermann@example.org>\nwrote:\n\n> old',
	],
	['Thunderbird, wrapped name', 'Am 21.12.2026 um 10:00 schrieb Max\nMustermann:\n> alt'],
	['Outlook', '-----Ursprüngliche Nachricht-----\nVon: Max' + oldMessage],
	['Outlook in English', '-----Original Message-----\nFrom: Max' + oldMessage],
	[
		'new Outlook',
		'Von: Max <max@example.org>\nGesendet: Montag, 21. Dezember 2026 10:00\nAn: Eva <eva@example.org>\nBetreff: Angebot' +
			oldMessage,
	],
	[
		'new Outlook with separator, bold labels, Cc and empty lines',
		'________________________________\n*Von:* Max\n\n*Gesendet:* Montag\n\n*An:* Eva;\n Tom\n\n*Cc:* Lea\n\n*Betreff:* AW: Angebot' +
			oldMessage,
	],
	[
		'Outlook on a Mac',
		'From: Max <max@example.org>\nDate: Monday, 21. December 2026 at 10:00\nTo: Eva\nSubject: Offer' +
			oldMessage,
	],
])('removes the previous message from %s', (_name, quote) => {
	expect(cleanText('Passt so.\n\nGruß Eva\n\n' + quote, { stripQuotes: true })).toBe(
		'Passt so.\n\nGruß Eva',
	);
});
it.each([
	'Am 24. war ich da.\nGestern schrieb Lisa:\nKommt ihr auch?',
	'Am Montag treffen wir uns.\nBitte bringt etwas mit:\nKuchen',
	'Neue Anfrage\nVon: Max <max@example.org>\nDatum: 21.12.2026\nBetreff: Frage\nNachricht: Habt ihr offen?',
	'Ihre Buchung\nVon: Berlin\nAn: Hamburg\nDatum: 21.12.2026',
	'Von: Max\nGesendet: Montag\nAn: Eva\nBetreff: Rechnung\n\nNur weitergeleitet',
	'Zur Info\n\n---------- Weitergeleitete Nachricht ---------\nVon: Max\nDatum: Montag\nAn: Eva\nBetreff: Rechnung\n\nInhalt',
	'---------- Forwarded message ---------\nFrom: Max\nDate: Monday\nSubject: Invoice\nTo: Eva\n\nContent',
])('keeps text that only resembles a quote: %#', (text) => {
	expect(cleanText(text, { stripQuotes: true })).toBe(text);
});
it('stays fast on long and repetitive text', () => {
	const text = ('Am 1 ' + 'a '.repeat(140) + '\nVon: x\n').repeat(20000);
	const started = Date.now();
	expect(cleanText(text, { stripQuotes: true })).toBe(text.trim());
	expect(Date.now() - started).toBeLessThan(3000);
});
it('preserves long normal lines and removes quoted lines', () => {
	const line = 'Am Montag ' + 'Text '.repeat(40000) + 'Ende';
	expect(cleanText(line + '\n> quoted', { stripQuotes: true })).toBe(line);
});
