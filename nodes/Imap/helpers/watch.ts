import type { ImapFlow } from 'imapflow';
import type { IDataObject } from 'n8n-workflow';
import { matches, type MessageFilter } from './filter';
import { parts } from './parts';
import { chunks, jsonSafe } from './policy';

export interface Cursor {
	validity: string;
	last: number;
	flags?: Record<string, string[]>;
}
export async function scan(
	client: ImapFlow,
	path: string,
	event: string,
	prior?: Cursor,
	detailed = false,
	filter?: MessageFilter,
) {
	if (!client.mailbox) throw new Error('Mailbox closed');
	const validity = String(client.mailbox.uidValidity);
	const old = prior?.validity === validity ? prior : undefined;
	const changes = ['deleted', 'flags', 'changed'].includes(event);
	const state: Cursor = { validity, last: old?.last ?? 0 };
	const items: IDataObject[] = [];
	// New mail subscriptions begin at activation. Never replay a different UID generation.
	if (!old && !changes && client.mailbox.uidNext > 0) {
		state.last = client.mailbox.uidNext - 1;
		return { state, items };
	}
	const ids = await client.search(changes || !old ? { all: true } : { uid: old.last + 1 + ':*' }, {
		uid: true,
	});
	if (!ids) throw new Error('IMAP synchronization failed');
	const current = ids.filter((uid) => changes || uid > state.last).sort((a, b) => a - b);
	if (changes) state.flags = {};
	const base = { mailbox: path, uidValidity: validity };
	// Separate old and new UID batches so a routine flag scan needs no envelopes.
	const split = event === 'changed' && old ? current.findIndex((uid) => uid > old.last) : -1;
	const batches =
		split > 0
			? [...chunks(current.slice(0, split)), ...chunks(current.slice(split))]
			: chunks(current);
	for (const group of batches) {
		const envelope = !!old && (!changes || (event === 'changed' && group[0] > old.last));
		for await (const m of client.fetch(
			group,
			{
				uid: true,
				flags: true,
				envelope,
				bodyStructure: event === 'attachment',
				size: detailed && envelope,
				internalDate: detailed && envelope,
			},
			{ uid: true },
		)) {
			const flags = [...(m.flags || [])].filter((x) => x !== '\\Recent').sort();
			if (state.flags) state.flags[m.uid] = flags;
			state.last = Math.max(state.last, m.uid);
			if (!old) continue;
			const previous = old.flags?.[m.uid];
			if (m.uid > old.last && !['deleted', 'flags'].includes(event)) {
				const attachments = parts(m.bodyStructure);
				if (event === 'unread' && flags.includes('\\Seen')) continue;
				if (event === 'attachment' && !attachments.length) continue;
				if (filter && !matches(m.envelope ?? {}, filter)) continue;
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
			} else if (
				previous &&
				event !== 'deleted' &&
				JSON.stringify(previous) !== JSON.stringify(flags)
			) {
				items.push({ ...base, uid: m.uid, event: 'flags', flags, previous });
			}
		}
	}
	if (state.flags && old?.flags && (event === 'deleted' || event === 'changed')) {
		for (const id of Object.keys(old.flags))
			if (!state.flags[id]) items.push({ ...base, uid: Number(id), event: 'deleted' });
	}
	return { state, items };
}
