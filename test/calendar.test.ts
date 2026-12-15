import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { invitations } from '../nodes/Imap/actions/calendar/sync';
import { calendar } from '../nodes/Imap/actions/calendar';
import { parts, Budget } from '../nodes/Imap/helpers/parts';
import { authorize, policy } from '../nodes/Imap/helpers/policy';
const event = (uid: string, extra = '') =>
	[
		'BEGIN:VEVENT',
		'UID:' + uid,
		'ORGANIZER:mailto:test@example.org',
		'SUMMARY:Demo ' + uid,
		extra,
		'END:VEVENT',
	]
		.filter(Boolean)
		.join('\r\n');
const wrap = (body: string, method = 'REQUEST') =>
	['BEGIN:VCALENDAR', 'VERSION:2.0', 'METHOD:' + method, body, 'END:VCALENDAR', ''].join('\r\n');
const text = wrap(
	[
		event('a', 'DTSTART:20370401T100000Z\r\nRRULE:FREQ=DAILY;COUNT=4'),
		event('b'),
		event('a', 'RECURRENCE-ID:20370402T100000Z\r\nDTSTART:20370402T120000Z'),
	].join('\r\n'),
);
it('groups exceptions under the same UID and isolates other invitations', () => {
	const groups = invitations(text);
	expect(groups.map((g) => [g.eventUid, g.components])).toEqual([
		['a', 2],
		['b', 1],
	]);
	expect(groups[0].invitationIcs).toContain('RECURRENCE-ID');
	expect(groups[0].invitationIcs).not.toContain('UID:b');
	expect(groups[1].invitationIcs).not.toContain('RRULE');
});
it('keeps time zones and organizer fields', () => {
	const data = wrap(
		'BEGIN:VTIMEZONE\r\nTZID:Europe/Berlin\r\nEND:VTIMEZONE\r\n' +
			event('tz', 'DTSTART;TZID=Europe/Berlin:20370325T100000'),
	);
	expect(invitations(data)[0].invitationIcs).toContain('BEGIN:VTIMEZONE');
	expect(invitations(data)[0].invitationIcs).toContain('ORGANIZER:mailto:test@example.org');
});
it('accepts a cancellation without a new start', () => {
	expect(invitations(wrap(event('c'), 'CANCEL'))[0]).toMatchObject({
		method: 'CANCEL',
		eventUid: 'c',
	});
});
it.each(['REPLY', 'COUNTER', 'REFRESH', ''])('does not sync %s as a new meeting', (method) => {
	expect(invitations(wrap(event('a'), method))).toEqual([]);
});
it('rejects ambiguous methods and missing UIDs', () => {
	expect(() => invitations(wrap(event('a'), 'REQUEST\r\nMETHOD:CANCEL'))).toThrow(/Ambiguous/);
	expect(() => invitations(wrap(event('')))).toThrow(/UID/);
});
it('limits oversized invitations and groups', () => {
	expect(() => invitations('x'.repeat(2097153))).toThrow(/2 MiB/);
	expect(() => invitations(wrap(Array(251).fill(event('x')).join('\r\n')))).toThrow(/Too many/);
});
it('allows grouping with read-only IMAP credentials and recognizes unnamed ICS parts', () => {
	expect(() => authorize(policy({}), 'calendar', 'prepareSync')).not.toThrow();
	expect(parts({ type: 'application/icalendar' } as any)).toHaveLength(1);
});
const run = (limit: number) =>
	calendar(
		{ getNodeParameter: () => -1 } as any,
		{
			mailbox: { uidValidity: 78n },
			fetchOne: async () => ({
				bodyStructure: {
					type: 'multipart/mixed',
					childNodes: [1, 2].map((n) => ({ type: 'text/calendar', part: String(n) })),
				},
			}),
			download: async () => ({ content: Readable.from([Buffer.from(text)]) }),
		} as any,
		'INBOX',
		42,
		'prepareSync',
		0,
		new Budget(100000),
		limit,
	);
it('deduplicates MIME alternatives and preserves message identity', async () => {
	const rows = await run(10);
	expect(rows).toHaveLength(2);
	expect(rows[0].json).toMatchObject({
		mailbox: 'INBOX',
		uid: 42,
		uidValidity: '78',
		part: '1',
		eventUid: 'a',
	});
});
it('raises an error rather than silently dropping approvals', async () => {
	await expect(run(1)).rejects.toThrow(/Too many invitations/);
});
it('requires a separate decision for each approved write', () => {
	const workflow = JSON.parse(readFileSync('examples/calendar.json', 'utf8'));
	const action = (operation: string) =>
		workflow.nodes.find((n: any) => n.parameters.operation === operation);
	const apply = action('applyInvitation');
	expect(workflow.active).toBe(false);
	expect(
		workflow.nodes.find((n: any) => n.type === 'n8n-nodes-base.splitInBatches').parameters
			.batchSize,
	).toBe(1);
	expect(action('sendAndWait').parameters.approvalOptions.values.approvalType).toBe('double');
	expect(apply.parameters.approved).toBe('={{ $json.data?.approved === true }}');
	expect(apply.parameters.reviewId).toContain('Review snapshot');
	expect(apply.parameters.allowConflicts).toBe(false);
	expect(workflow.connections[action('sendAndWait').name].main[0][0].node).toBe(apply.name);
	expect(workflow.nodes.filter((n: any) => n.type.endsWith('.calDav'))).toHaveLength(2);
});
it('uses CalDAV Pro 4.1 version 2 and keeps the selected calendar consistent', () => {
	const workflow = JSON.parse(readFileSync('examples/calendar.json', 'utf8'));
	const nodes = workflow.nodes.filter((node: any) => node.type === 'n8n-nodes-caldav-pro.calDav');
	expect(nodes.map((n: any) => [n.typeVersion, n.parameters.operation])).toEqual([
		[2, 'previewInvitation'],
		[2, 'applyInvitation'],
	]);
	expect(nodes[1].parameters.calendar).toBe(nodes[0].parameters.calendar);
	expect(nodes[1].parameters.invitationIcs).toContain('Review snapshot');
});
