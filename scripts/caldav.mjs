// This fixture always uses a new local Radicale store. No external calendar is used.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { once } from 'node:events';

export async function testCalendars(one, email, parts, ics) {
	const modulePath = resolve(
		process.env.CALDAV_DIR || '../caldav',
		'dist/nodes/CalDav/CalDav.node.js',
	);
	const { CalDav } = await import(pathToFileURL(modulePath).href);
	const fixture = await mkdtemp(join(tmpdir(), 'imap-dav-'));
	const portProbe = createServer().listen(0, '127.0.0.1');
	await once(portProbe, 'listening');
	const addr = '127.0.0.1:' + portProbe.address().port;
	portProbe.close();
	await once(portProbe, 'close');
	const base = 'http://' + addr + '/';
	const server = spawn(
		'python3',
		[
			'-m',
			'radicale',
			'--config',
			'',
			'--server-hosts',
			addr,
			'--auth-type',
			'none',
			'--storage-filesystem-folder',
			fixture,
			'--logging-level',
			'warning',
		],
		{ stdio: 'inherit' },
	);
	const closed = once(server, 'exit');
	const work = base + 'demo/work/';
	const other = base + 'demo/other/';
	const state = {};
	const req = async ({ method, url, body, headers }) => {
		assert.equal(new URL(url).origin, base.slice(0, -1));
		const result = await fetch(url, {
			method,
			headers: {
				...headers,
				Authorization: 'Basic ' + Buffer.from('demo:demo').toString('base64'),
			},
			body,
			redirect: 'error',
		});
		return {
			body: await result.text(),
			statusCode: result.status,
			headers: Object.fromEntries(result.headers),
		};
	};
	const run = async (params) => {
		const values = { calendar: work, resource: 'event', ...params };
		const [[item]] = await new CalDav().execute.call({
			getCredentials: async () => ({ serverUrl: base, username: 'demo', password: 'demo' }),
			helpers: { httpRequestWithAuthentication: async (_, opts) => req(opts) },
			getNode: () => ({ name: 'Calendar', typeVersion: 2, parameters: values }),
			getNodeParameter: (name, _, def) => values[name] ?? def,
			getInputData: () => [{ json: {} }],
			getTimezone: () => 'Europe/Berlin',
			getWorkflowStaticData: () => state,
			continueOnFail: () => false,
		});
		assert.equal(item.pairedItem.item, 0);
		return item.json;
	};
	const preview = async (icsData) => {
		const data = parts
			.replace(ics, icsData)
			.replace(
				'method=REQUEST',
				icsData.includes('METHOD:CANCEL') ? 'method=CANCEL' : 'method=REQUEST',
			);
		const message = (await one('append', { rawMessage: email('invite', data) })).json;
		const item = (await one('prepareSync', { uid: message.uid }, 'calendar')).json;
		return run({ operation: 'previewInvitation', invitationIcs: item.invitationIcs });
	};
	const apply = (item, options = {}) =>
		run({
			operation: 'applyInvitation',
			invitationIcs: item.invitationIcs,
			reviewId: item.reviewId,
			approved: true,
			...options,
		});
	try {
		for (let retry = 0; ; retry++) {
			if (server.exitCode !== null || retry > 100)
				throw new Error('Local Radicale failed to start');
			try {
				await req({ method: 'PROPFIND', url: base, headers: { Depth: '0' } });
				break;
			} catch {
				await sleep(100);
			}
		}
		for (const url of [work, other]) {
			const r = await req({
				url,
				method: 'MKCALENDAR',
				headers: { 'Content-Type': 'application/xml' },
				body: '<c:mkcalendar xmlns:c="urn:ietf:params:xml:ns:caldav"/>',
			});
			assert.equal(r.statusCode, 201, r.body);
		}
		const meeting = ics.replace('20270101', '20370101').replace('20270101', '20370101');
		const plan = await preview(meeting);
		assert.equal(plan.action, 'create');
		const rehearsal = await apply(plan, { dryRun: true });
		assert.equal(rehearsal.changesApplied, false);
		assert.equal(rehearsal.applied, false);
		assert.equal((await preview(meeting)).action, 'create');
		assert.equal((await apply(plan, { approved: false })).status, 'declined');
		const conflict = await run({
			operation: 'create',
			calendar: other,
			summary: 'Busy',
			start: '2037-01-01T12:15:00Z',
			end: '2037-01-01T13:15:00Z',
		});
		await assert.rejects(apply(plan), /fresh review/);
		const busy = await preview(meeting);
		assert.equal(busy.conflicts.length, 1);
		assert.equal((await apply(busy)).reason, 'conflicts');
		await run({ operation: 'delete', calendar: other, eventUrl: conflict.url });
		const first = await apply(await preview(meeting), { returnFullEvent: true });
		assert.equal(first.uid, 'meeting-1');
		assert.equal(first.summary, 'Planning');
		assert.equal(first.applied, true);
		assert.equal((await preview(meeting)).reason, 'alreadyCurrent');
		const update = meeting.replace('Planning', 'Moved').replace('SEQUENCE:2', 'SEQUENCE:3');
		const changed = await preview(update);
		assert.equal(changed.action, 'update');
		assert.equal((await apply(changed)).applied, true);
		assert.equal((await run({ operation: 'get', eventUrl: first.url })).summary, 'Moved');
		assert.equal((await preview(meeting)).reason, 'stale');
		const duplicate = await run({
			operation: 'create',
			calendar: other,
			summary: 'Copy',
			additionalFields: { uid: 'meeting-1' },
			start: '2037-01-05T12:00:00Z',
			end: '2037-01-05T13:00:00Z',
		});
		assert.equal((await preview(update)).reason, 'duplicateAcrossCalendars');
		await run({ operation: 'delete', calendar: other, eventUrl: duplicate.url });
		const cancel = update.replace('METHOD:REQUEST', 'METHOD:CANCEL');
		const deletion = await preview(cancel);
		assert.equal(deletion.action, 'delete');
		assert.equal((await apply(deletion)).reason, 'deleteNotEnabled');
		const previewDelete = await apply(deletion, { allowDelete: true, dryRun: true });
		assert.equal(previewDelete.status, 'dryRun');
		assert.equal((await run({ operation: 'get', eventUrl: first.url })).summary, 'Moved');
		assert.equal((await apply(deletion, { allowDelete: true })).applied, true);
		assert.equal((await preview(meeting)).reason, 'previouslyCancelled');
		const repeat = meeting
			.replace('meeting-1', 'series')
			.replace('SUMMARY:Planning', 'RRULE:FREQ=WEEKLY;COUNT=4\r\nSUMMARY:Planning');
		const series = await preview(repeat);
		assert.equal(series.slotsChecked, 4);
		const saved = await apply(series);
		const change = meeting
			.replace('meeting-1', 'series')
			.replace('SEQUENCE:2', 'SEQUENCE:3\r\nRECURRENCE-ID:20370108T120000Z')
			.replace('20370101T120000Z', '20370108T140000Z')
			.replace('20370101T130000Z', '20370108T150000Z');
		const modify = await preview(change);
		assert.equal(modify.action, 'updateOccurrence');
		await apply(modify);
		const exception = await preview(change.replace('METHOD:REQUEST', 'METHOD:CANCEL'));
		assert.equal(exception.action, 'cancelOccurrence');
		await apply(exception);
		const again = await preview(change);
		assert.equal(again.reason, 'alreadyCurrent');
		const result = await req({ method: 'GET', url: saved.url });
		assert.match(result.body, /EXDATE.*20370108/);
		assert.doesNotMatch(result.body, /RECURRENCE-ID/);
		const entire = await preview(
			repeat.replace('METHOD:REQUEST', 'METHOD:CANCEL').replace('SEQUENCE:2', 'SEQUENCE:5'),
		);
		assert.equal((await apply(entire, { allowDelete: true })).reason, 'seriesNotEnabled');
		assert.equal((await apply(entire, { allowDelete: true, entireSeries: true })).applied, true);
		assert.equal((await req({ method: 'GET', url: saved.url })).statusCode, 404);
		console.log('GreenMail → IMAP AI → CalDAV Pro → Radicale integration passed');
	} finally {
		server.kill();
		await closed;
		await rm(fixture, { recursive: true, force: true });
	}
}
