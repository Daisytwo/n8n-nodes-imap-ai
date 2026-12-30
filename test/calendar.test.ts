import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { invitations } from '../nodes/Imap/actions/calendar/sync';
import { calendar, events } from '../nodes/Imap/actions/calendar';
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
		{ getNode: () => ({ typeVersion: 3 }), getNodeParameter: () => -1 } as any,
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
		{ mailbox: 'INBOX', uid: 42, uidValidity: '' },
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

describe('times in UTC', () => {
	const zone = (summer: string, winter: string, tzid = 'W. Europe Standard Time') =>
		[
			'BEGIN:VTIMEZONE',
			'TZID:' + tzid,
			'BEGIN:STANDARD',
			'DTSTART:16010101T030000',
			'TZOFFSETFROM:+0200',
			'TZOFFSETTO:+0100',
			'RRULE:' + winter,
			'END:STANDARD',
			'BEGIN:DAYLIGHT',
			'DTSTART:16010101T020000',
			'TZOFFSETFROM:+0100',
			'TZOFFSETTO:+0200',
			'RRULE:' + summer,
			'END:DAYLIGHT',
			'END:VTIMEZONE',
		].join('\r\n');
	const outlook = zone('FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3', 'FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10');
	const times = (lines: string, zones = '') => {
		const [{ startUtc, endUtc }] = events(
			wrap([zones, event('a', lines)].filter(Boolean).join('\r\n')),
		);
		return [startUtc, endUtc];
	};
	it.each([
		['20260711T113000', '20260711T123000', '2026-07-11T09:30', '2026-07-11T10:30'],
		['20261229T113000', '20261229T123000', '2026-12-29T10:30', '2026-12-29T11:30'],
		// The clock changes at two or three in the night.
		['20260329T015900', '20260329T030000', '2026-03-29T00:59', '2026-03-29T01:00'],
		['20261025T015900', '20261025T030000', '2026-10-24T23:59', '2026-10-25T02:00'],
	])('are calculated for %s to %s in Berlin', (start, end, startUtc, endUtc) => {
		for (const [tzid, zones] of [
			['Europe/Berlin', ''],
			['W. Europe Standard Time', outlook],
		])
			expect(times(`DTSTART;TZID=${tzid}:${start}\r\nDTEND;TZID=${tzid}:${end}`, zones)).toEqual([
				startUtc + ':00.000Z',
				endUtc + ':00.000Z',
			]);
	});
	it('use the first of two equal times and the old offset for a skipped one', () => {
		expect(times('DTSTART;TZID=Europe/Berlin:20261025T023000')[0]).toBe('2026-10-25T00:30:00.000Z');
		expect(times('DTSTART;TZID=Europe/Berlin:20260329T023000')[0]).toBe('2026-03-29T01:30:00.000Z');
	});
	it('support UTC, durations and different zones for start and end', () => {
		expect(times('DTSTART:20260711T113000Z\r\nDURATION:PT90M')).toEqual([
			'2026-07-11T11:30:00.000Z',
			'2026-07-11T13:00:00.000Z',
		]);
		const flight =
			'DTSTART;TZID=Europe/Berlin:20260711T113000\r\nDTEND;TZID=America/New_York:20260711T140000';
		expect(times(flight)).toEqual(['2026-07-11T09:30:00.000Z', '2026-07-11T18:00:00.000Z']);
	});
	const lasting = (duration: string, start: string, tzid = 'Europe/Berlin', zones = '') => {
		const [e] = events(
			wrap(
				[zones, event('a', `DTSTART;TZID=${tzid}:${start}\r\nDURATION:${duration}`)].join('\r\n'),
			),
		);
		const seconds = (Date.parse(e.endUtc!) - Date.parse(e.startUtc!)) / 1000;
		return { start: e.startUtc, end: e.end, seconds };
	};
	it.each([
		// The clock changes during the first and the last one.
		['20260329T013000', '2026-03-29T00:30:00.000Z', '2026-03-29T04:30:00'],
		['20260412T013000', '2026-04-11T23:30:00.000Z', '2026-04-12T03:30:00'],
		['20261025T023000', '2026-10-25T00:30:00.000Z', '2026-10-25T03:30:00'],
	])('last exactly two hours from %s in Berlin with PT2H', (local, start, end) => {
		expect(lasting('PT2H', local)).toEqual({ start, end, seconds: 7200 });
		expect(lasting('PT2H', local, 'W. Europe Standard Time', outlook)).toEqual({
			start,
			end,
			seconds: 7200,
		});
	});
	it.each([
		['P1D', '20260328T120000', '2026-03-29T12:00:00', 23],
		['PT24H', '20260328T120000', '2026-03-29T13:00:00', 24],
		['P1W', '20260325T120000', '2026-04-01T12:00:00', 167],
		['P1D', '20261024T120000', '2026-10-25T12:00:00', 25],
		['PT24H', '20261024T120000', '2026-10-25T11:00:00', 24],
		['P1DT2H', '20261024T120000', '2026-10-25T14:00:00', 27],
		// The night with two hours between two and three.
		['PT2H', '20261025T013000', '2026-10-25T02:30:00', 2],
	])('treat days as days of the calendar with %s from %s', (duration, local, end, hours) => {
		for (const [tzid, zones] of [
			['Europe/Berlin', ''],
			['W. Europe Standard Time', outlook],
		])
			expect(lasting(duration, local, tzid, zones)).toMatchObject({ end, seconds: hours * 3600 });
	});
	it('use the first of two equal times in described zones too', () => {
		const start = 'DTSTART;TZID=W. Europe Standard Time:20261025T023000';
		expect(times(start, outlook)[0]).toBe('2026-10-25T00:30:00.000Z');
	});
	it.each([
		['DTSTART:20260329T013000\r\nDURATION:PT2H', '2026-03-29T03:30:00'],
		['DTSTART:20260329T013000Z\r\nDURATION:P1DT2H', '2026-03-30T03:30:00Z'],
		['DTSTART;VALUE=DATE:20260328\r\nDURATION:P2D', '2026-03-30'],
		['DTSTART;VALUE=DATE:20260328', '2026-03-29'],
		['DTSTART;TZID=Europe/Berlin:20260329T013000', '2026-03-29T01:30:00'],
		['DTSTART:20260329T013000Z\r\nDTEND:20260329T020000Z', '2026-03-29T02:00:00Z'],
	])('keep the local end of %s', (lines, end) => {
		expect(events(wrap(event('a', lines)))[0].end).toBe(end);
	});
	it.each([
		['whole days', 'DTSTART;VALUE=DATE:20260711'],
		['a time without a zone', 'DTSTART:20260711T113000'],
		['an unknown zone', 'DTSTART;TZID=W. Europe Standard Time:20260711T113000'],
	])('are left out for %s', (_name, start) => {
		expect(times(start)).toEqual([undefined, undefined]);
	});
	it('do not block n8n with hostile rules', () => {
		const started = Date.now();
		const start = 'DTSTART;TZID=W. Europe Standard Time:20260711T113000';
		for (const rule of [
			'FREQ=SECONDLY',
			'FREQ=YEARLY;BYDAY=MO,TU,WE,TH,FR,SA,SU',
			'FREQ=YEARLY;BYMONTH=1;BYHOUR=1,2,3;BYMINUTE=1,2,3',
		])
			expect(times(start, zone(rule, rule))).toEqual([undefined, undefined]);
		const names = Array.from({ length: 100 }, (_, i) => 'Zone ' + i);
		const rule = 'FREQ=YEARLY;BYMONTH=10;BYMONTHDAY=1,2,3,4,5,6,7';
		const many = names.map((name) => zone(rule, rule, name));
		const list = names.map((name, i) => event(name, `DTSTART;TZID=${name}:${1970 + i}0711T113000`));
		expect(events(wrap([...many, ...list].join('\r\n')))).toHaveLength(100);
		expect(Date.now() - started).toBeLessThan(15000);
	}, 30000);
	it('do not block n8n with hostile durations or thousands of entries', () => {
		const started = Date.now();
		for (const start of ['TZID=Europe/Berlin:20260711T113000', 'VALUE=DATE:20260711'])
			for (const days of ['9'.repeat(10), '9'.repeat(400)]) {
				const [e] = events(wrap(event('a', `DTSTART;${start}\r\nDURATION:P${days}D`)));
				expect(e.start).toContain('2026-07-11');
				expect([e.end, e.endUtc]).toEqual([undefined, undefined]);
			}
		const list = Array.from({ length: 5000 }, (_, i) => [
			event('a' + i, 'DTSTART:20260711T113000Z'),
			event('b' + i, 'DTSTART:20260711T113000Z\r\nRECURRENCE-ID:20260711T113000Z'),
		]);
		expect(events(wrap(list.flat().join('\r\n')))).toHaveLength(10000);
		expect(Date.now() - started).toBeLessThan(5000);
	}, 60000);
});
