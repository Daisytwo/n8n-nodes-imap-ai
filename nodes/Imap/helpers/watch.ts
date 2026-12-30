import type { ImapFlow } from 'imapflow';
import type { IDataObject } from 'n8n-workflow';
import { Attempts } from './attempts';
import { matches, type MessageFilter } from './filter';
import { matching, parts, type Part } from './parts';
import { chunks, jsonSafe } from './policy';

export interface Cursor {
	validity: string;
	last: number;
	flags?: Record<string, string[]>;
	/** The filter up to this message, or null for none. Missing in states of older versions. */
	filter?: MessageFilter | null;
}
export interface ScanOptions {
	/** Also read recipients, dates, sizes and attachments. */
	detailed?: boolean;
	filter?: MessageFilter;
	/** The filter that applied to messages before this UID. */
	earlier?: { filter: MessageFilter; before: number };
	/** Do not count pictures inside the HTML text as a new attachment. */
	ignoreEmbedded?: boolean;
	attempts?: Attempts;
}
export async function scan(
	client: ImapFlow,
	path: string,
	event: string,
	prior?: Cursor,
	{
		detailed = false,
		filter,
		earlier,
		ignoreEmbedded,
		attempts = new Attempts(),
	}: ScanOptions = {},
) {
	if (!client.mailbox) throw new Error('Mailbox closed');
	const validity = String(client.mailbox.uidValidity);
	const old = prior?.validity === validity ? prior : undefined;
	const changes = ['deleted', 'flags', 'changed'].includes(event);
	const state: Cursor = { validity, last: old?.last ?? 0 };
	const items: IDataObject[] = [];
	const files = new Map<number, Part[]>();
	// New messages that nobody could check against the filter.
	const unchecked: number[] = [];
	const result = { state, items, files, unchecked };
	attempts.start(client);
	// New mail subscriptions begin at activation. Never replay a different UID generation.
	if (!old && !changes && client.mailbox.uidNext > 0) {
		state.last = client.mailbox.uidNext - 1;
		return result;
	}
	const ids = await client.search(changes || !old ? { all: true } : { uid: old.last + 1 + ':*' }, {
		uid: true,
	});
	if (!ids) throw new Error('IMAP synchronization failed');
	const current = ids.filter((uid) => changes || uid > state.last).sort((a, b) => a - b);
	if (changes) state.flags = {};
	const base = { mailbox: path, uidValidity: validity };
	// Separate old and new UID batches so a routine flag scan needs no envelopes.
	const reportsNew = !!old && !['deleted', 'flags'].includes(event);
	const arrived = reportsNew ? current.filter((uid) => uid > old.last) : [];
	const known = reportsNew ? current.slice(0, current.length - arrived.length) : current;

	if (!changes) state.last = known.at(-1) ?? state.last;
	for (const group of changes ? chunks(known) : [])
		for await (const m of client.fetch(group, { uid: true, flags: true }, { uid: true })) {
			const flags = flagList(m.flags);
			if (state.flags) state.flags[m.uid] = flags;
			state.last = Math.max(state.last, m.uid);
			const previous = old?.flags?.[m.uid];
			if (previous && event !== 'deleted' && JSON.stringify(previous) !== JSON.stringify(flags))
				items.push({ ...base, uid: m.uid, event: 'flags', flags, previous });
		}
	for (const group of attempts.groups(arrived))
		await attempts.load(group, async () => {
			for await (const m of client.fetch(
				group,
				{
					uid: true,
					flags: true,
					envelope: true,
					bodyStructure: event === 'attachment' || detailed,
					size: detailed,
					internalDate: detailed,
				},
				{ uid: true },
			)) {
				const flags = flagList(m.flags);
				if (state.flags) state.flags[m.uid] = flags;
				state.last = Math.max(state.last, m.uid);
				const attachments = parts(m.bodyStructure);
				const envelope = m.envelope ?? {};
				if (event === 'unread' && flags.includes('\\Seen')) continue;
				if (event === 'attachment' && !matching(attachments, { ignoreEmbedded }).length) continue;
				if (filter && !matches(envelope, filter)) continue;
				if (earlier && m.uid < earlier.before && !matches(envelope, earlier.filter)) continue;
				if (attachments.length) files.set(m.uid, attachments);
				items.push(
					jsonSafe({
						...base,
						uid: m.uid,
						event: 'new',
						flags,
						subject: m.envelope?.subject,
						from: m.envelope?.from,
						messageId: m.envelope?.messageId,
						...(detailed
							? {
									to: m.envelope?.to,
									cc: m.envelope?.cc,
									date: m.envelope?.date,
									size: m.size,
									internalDate: m.internalDate,
								}
							: {}),
						attachments: event === 'attachment' ? attachments : undefined,
					}),
				);
			}
		});
	for (const uid of arrived.filter((x) => attempts.gaveUp(x))) {
		state.last = Math.max(state.last, uid);
		if (items.some((item) => item.uid === uid)) continue;
		if (filter || earlier || event === 'attachment') unchecked.push(uid);
		else if (event === 'unread') {
			// A broken envelope says nothing about \Seen, so the flags are read alone.
			const message = await attempts.ask(uid, () =>
				client.fetchOne(String(uid), { uid: true, flags: true }, { uid: true }),
			);
			if (!message || !message.flags) unchecked.push(uid);
			else if (!message.flags.has('\\Seen'))
				items.push({ ...base, uid, event: 'new', flags: flagList(message.flags), ...unreadable });
		} else items.push({ ...base, uid, event: 'new', ...unreadable });
	}
	if (state.flags && old?.flags && (event === 'deleted' || event === 'changed')) {
		for (const id of Object.keys(old.flags))
			if (!state.flags[id]) items.push({ ...base, uid: Number(id), event: 'deleted' });
	}
	return result;
}
/** Marks a message that nobody could read. */
export const unreadable = { contentSkipped: true, skipReason: 'unreadable' };
const flagList = (flags?: Set<string>) =>
	[...(flags ?? [])].filter((flag) => flag !== '\\Recent').sort();
