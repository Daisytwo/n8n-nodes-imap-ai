import { invitations } from './sync';
import { eventTimes } from './timezone';
import { ICAL } from '../../vendor';
import type { ImapFlow } from 'imapflow';
import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { confirmMessageId, namesEmails, type EmailRef } from '../../helpers/email';
import { missingMessage } from '../../helpers/errors';
import { parts, Budget } from '../../helpers/parts';
import { integer, jsonSafe } from '../../helpers/policy';

function calendarText(bytes: Buffer, charset = 'utf-8') {
	// Servers such as Dovecot report us-ascii for a text part that declares no
	// charset, while calendar text defaults to UTF-8. TextDecoder would read that
	// label as windows-1252 and garble umlauts without an error, so try UTF-8 first.
	if (/^\s*(?:us-)?ascii\s*$/i.test(charset)) {
		try {
			return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		} catch {
			// Not UTF-8. Decode it as labelled below.
		}
	}
	try {
		return new TextDecoder(charset.trim() || 'utf-8', { fatal: true }).decode(bytes);
	} catch {
		throw new Error(
			'Invalid calendar encoding or unsupported MIME charset. Download the original ICS to inspect it.',
		);
	}
}

export function events(text: string, known?: number) {
	const root = new ICAL.Component(ICAL.parse(text.replace(/^\uFEFF/, '')));
	if (root.name !== 'vcalendar') throw new Error('Expected VCALENDAR');
	const method = String(root.getFirstPropertyValue('method') || '').toUpperCase();
	const timesOf = eventTimes(root);
	return root.getAllSubcomponents('vevent').map((c) => {
		// Without this list, every event would look for its exceptions among all others.
		const e = new ICAL.Event(c, { exceptions: [] });
		if (!e.uid) throw new Error('Missing calendar event UID');
		const status = String(c.getFirstPropertyValue('status') || '').toUpperCase();
		const cancelled = method === 'CANCEL' || status === 'CANCELLED';
		const sequence = e.sequence || 0;
		const stale = known !== undefined && sequence < known;
		const isUpdate =
			!cancelled && ['REQUEST', 'PUBLISH', ''].includes(method) && sequence > (known ?? 0);
		const { start, end, startUtc, endUtc } = timesOf(c);
		return {
			eventUid: e.uid,
			summary: e.summary,
			description: e.description,
			location: e.location,
			method,
			status,
			organizer: e.organizer,
			attendees: e.attendees.map((a) => String(a.getFirstValue())),
			sequence,
			recurrenceId: e.recurrenceId?.toString(),
			rrule: c.getFirstPropertyValue('rrule')?.toString(),
			start: start?.toString(),
			end: end?.toString(),
			startUtc,
			endUtc,
			allDay: start?.isDate ?? false,
			timezone:
				c.getFirstProperty('dtstart')?.getParameter('tzid') ||
				(start?.zone.tzid === 'UTC' ? 'UTC' : ''),
			isUpdate,
			cancelled,
			stale,
		};
	});
}
export async function calendar(
	ctx: IExecuteFunctions,
	client: ImapFlow,
	email: EmailRef,
	op: string,
	index: number,
	budget: Budget,
	limit: number,
) {
	const { mailbox, uid } = email;
	const m = await client.fetchOne(
		String(uid),
		{ bodyStructure: true, ...(namesEmails(ctx) ? { envelope: true } : {}) },
		{ uid: true },
	);
	if (!m) throw missingMessage(uid, mailbox);
	const messageId = m.envelope?.messageId;
	await confirmMessageId(client, email, messageId);
	const seq = ctx.getNodeParameter('knownSequence', index, -1);
	const known = seq === -1 ? undefined : integer(seq, 'Known sequence', 0);
	const attachments = parts(m.bodyStructure).filter(
		(a) =>
			['text/calendar', 'application/ics', 'application/icalendar'].includes(a.contentType) ||
			/\.ics$/i.test(a.filename),
	);
	const out: INodeExecutionData[] = [];
	const seen = new Set<string>();
	for (const file of attachments) {
		const stream = await budget.stream(client, uid, file.part, m.bodyStructure);
		const chunks: Buffer[] = [];
		let size = 0;
		for await (const chunk of stream) {
			size += chunk.length;
			if (op === 'prepareSync' && size > 2 * 1024 * 1024)
				throw new Error('Invitations for CalDAV Sync are limited to 2 MiB');
			chunks.push(chunk);
		}
		const bytes = Buffer.concat(chunks);
		const base = {
			uid,
			mailbox,
			part: file.part,
			uidValidity: client.mailbox && String(client.mailbox.uidValidity),
			messageId,
		};
		const text = op === 'extractIcs' ? '' : calendarText(bytes, file.charset);
		if (op === 'prepareSync') {
			for (const group of invitations(text)) {
				if (seen.has(group.invitationIcs)) continue;
				seen.add(group.invitationIcs);
				out.push({ json: jsonSafe({ ...base, ...group }) });
				if (out.length > limit) throw new Error('Too many invitations for this credential');
			}
		} else if (op === 'extractIcs') {
			out.push({
				json: jsonSafe(base),
				binary: {
					data: await ctx.helpers.prepareBinaryData(
						bytes,
						'invitation-' + file.part + '.ics',
						'text/calendar',
					),
				},
			});
		} else {
			for (const e of events(text, known)) {
				const key = JSON.stringify([e.eventUid, e.recurrenceId, e.sequence, e.method, e.cancelled]);
				if (seen.has(key)) continue;
				seen.add(key);
				if (op === 'detectUpdate' || op === 'detectCancellation') {
					out.push({
						json: jsonSafe({
							...base,
							eventUid: e.eventUid,
							sequence: e.sequence,
							recurrenceId: e.recurrenceId,
							stale: e.stale,
							detected: op === 'detectUpdate' ? e.isUpdate : e.cancelled,
						}),
					});
				} else
					out.push({
						json: jsonSafe({
							...base,
							...e,
							...(op === 'extractInvitation' ? { ics: text } : {}),
						}),
					});
			}
		}
		if (op !== 'prepareSync' && out.length >= limit) break;
	}
	return out.slice(0, limit);
}
