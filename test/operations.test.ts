import { it, expect, vi } from 'vitest';
import {
	integer,
	uids,
	authorize,
	policy,
	checkFolder,
	jsonSafe,
	select,
} from '../nodes/Imap/helpers/policy';
import { write, remove, setFlags } from '../nodes/Imap/actions/email/write';
import { route } from '../nodes/Imap/Imap.node';
import { config } from '../nodes/Imap/helpers/connection';
import { events } from '../nodes/Imap/actions/calendar';
import { scan } from '../nodes/Imap/helpers/watch';
it.each([0, 1.1, -1, '', true, NaN, '1:10', 4294967296])('rejects invalid UID %s', (id) =>
	expect(() => integer(id, 'UID')).toThrow(),
);
it('deduplicates and caps bulk actions', () => {
	expect(uids('1, 2,1', 2)).toEqual([1, 2]);
	expect(() => uids('1,2', 1)).toThrow();
});
it('requires explicit rights and confirmation', () => {
	expect(() => authorize(policy({}), 'email', 'move')).toThrow();
	expect(() => authorize(policy({ profile: 'assistant' }), 'email', 'delete', true)).toThrow();
	expect(() => authorize(policy({ profile: 'full' }), 'email', 'delete')).toThrow();
	expect(() => authorize(policy({ profile: 'assistant' }), 'email', 'archive')).not.toThrow();
	expect(() => checkFolder(policy({ allowedFolders: 'INBOX\nSales' }), 'Sales/Private')).toThrow();
});
it('checks implicit writes on read-only Get', async () => {
	const p = { resource: 'email', operation: 'get', options: { markAsRead: true } };
	await expect(
		route(
			{ getNode: () => ({ typeVersion: 3 }), getNodeParameter: (k) => p[k] } as any,
			{ client: {} as any, permissions: policy({}) },
			0,
		),
	).rejects.toThrow('read-only');
});
it('does not serialize bigint, map or set as raw objects', () => {
	expect(jsonSafe({ stamp: 9n, ids: new Map([[7, 8]]), flags: new Set(['x']) })).toEqual({
		stamp: '9',
		ids: { 7: 8 },
		flags: ['x'],
	});
});
it('rejects a stale UID after a generation change', async () => {
	await expect(
		select({ mailbox: { path: 'INBOX', uidValidity: 5n } } as any, 'INBOX', '4'),
	).rejects.toThrow('UIDVALIDITY');
});
it('does not expunge unrelated messages on a legacy server', async () => {
	const client = { capabilities: new Map(), messageDelete: vi.fn() };
	await expect(remove(client as any, [1])).rejects.toThrow('UIDPLUS');
	expect(client.messageDelete).not.toHaveBeenCalled();
});
it.each([false, true])('refuses to confirm failed or incomplete deletion (%s)', async (ok) => {
	const c = {
		capabilities: new Set(['UIDPLUS']),
		messageDelete: async () => ok,
		search: async () => [1],
	};
	await expect(remove(c as any, [1])).rejects.toThrow();
});
it('keeps the original when fallback copy fails', async () => {
	const c = {
		mailbox: { path: 'INBOX' },
		capabilities: new Set(['UIDPLUS']),
		search: async () => [1],
		list: async () => [{ path: 'Archive' }],
		messageCopy: async () => false,
		messageDelete: vi.fn(),
	};
	const ctx = {
		getNode: () => ({ typeVersion: 2 }),
		getNodeParameter: (k: string) => ({ uid: 1, targetFolder: 'Archive' })[k],
	};
	await expect(
		write(ctx as any, c as any, 'INBOX', 'move', 0, policy({ profile: 'full' })),
	).rejects.toThrow('confirm');
	expect(c.messageDelete).not.toHaveBeenCalled();
});
it('rejects unconfirmed flag updates', async () => {
	const c = {
		messageFlagsAdd: async () => true,
		async *fetch() {
			yield { uid: 1, flags: new Set() };
		},
	};
	await expect(setFlags(c as any, [1], '\\Seen', true)).rejects.toThrow();
	await expect(setFlags(c as any, [1], '\\Deleted', true)).rejects.toThrow();
});
it('keeps socket and connection timeouts distinct', () => {
	const o = config(
		{
			user: 'demo',
			password: 'demo',
			host: 'localhost',
			advanced: { connectionTimeout: 15, socketTimeout: 30 },
		},
		'imapApi',
	);
	expect([o.connectionTimeout, o.socketTimeout, o.tls?.rejectUnauthorized]).toEqual([15, 30, true]);
});
const ics = (method: string, special: string) =>
	[
		'BEGIN:VCALENDAR',
		'VERSION:2.0',
		'METHOD:' + method,
		'BEGIN:VEVENT',
		'UID:meeting',
		'SEQUENCE:2',
		special,
		'END:VEVENT',
		'END:VCALENDAR',
		'',
	].join('\r\n');
it('preserves wall time and TZID and compares sequences', () => {
	const text = ics(
		'REQUEST',
		'DTSTART;TZID=Europe/Berlin:20260711T113000\r\nDTEND;TZID=Europe/Berlin:20260711T123000',
	);
	expect(events(text, 1)[0]).toMatchObject({
		timezone: 'Europe/Berlin',
		eventUid: 'meeting',
		isUpdate: true,
		start: '2026-07-11T11:30:00',
	});
	expect(events(text, 2)[0].isUpdate).toBe(false);
});
it('handles cancellation without a start and stale sequence', () => {
	expect(events(ics('CANCEL', 'STATUS:CANCELLED'), 3)[0]).toMatchObject({
		cancelled: true,
		isUpdate: false,
		stale: true,
	});
});
it('keeps exclusive all-day ends', () => {
	expect(
		events(ics('REQUEST', 'DTSTART;VALUE=DATE:20260601\r\nDTEND;VALUE=DATE:20260602'))[0],
	).toMatchObject({ allDay: true, start: '2026-06-01', end: '2026-06-02' });
});
function fixture() {
	return {
		mailbox: { uidValidity: 7n, uidNext: 4 },
		search: async () => [2, 3],
		async *fetch(ids: number[]) {
			for (const uid of ids) yield { uid, flags: new Set(['\\Seen']) };
		},
	} as any;
}
it('detects removals, updates and new arrivals once', async () => {
	const c = fixture();
	const a = await scan(c, 'INBOX', 'changed', { validity: '7', last: 2, flags: { 1: [], 2: [] } });
	expect(a.items.map((i) => i.event)).toEqual(['flags', 'new', 'deleted']);
	expect((await scan(c, 'INBOX', 'changed', a.state)).items).toEqual([]);
});
it('resets cursor without replay on UIDVALIDITY change', async () => {
	const a = await scan(fixture(), 'INBOX', 'new', { validity: '6', last: 150 });
	expect(a).toMatchObject({ items: [], state: { validity: '7', last: 3 } });
});
it('filters old UID range endpoints and read arrivals', async () => {
	expect((await scan(fixture(), 'INBOX', 'unread', { validity: '7', last: 2 })).items).toHaveLength(
		0,
	);
});
