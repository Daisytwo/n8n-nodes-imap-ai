import type { ImapFlow } from 'imapflow';
import { integer } from './policy';

export const sequenceOps = ['move', 'copy', 'delete', 'flag', 'unflag', 'markRead', 'markUnread'];

// Version 0.4.0 accepted an IMAP UID sequence. Resolve it once so a write cannot
// include late arrivals, expand an unbounded interval in memory or exceed the profile.
export async function resolveSequence(client: ImapFlow, input: string, maximum: number) {
	const intervals = input.split(',').map((token) => {
		const match = /^(\d+)(?:\s*:\s*(\d+|\*))?$/.exec(token.trim());
		if (!match) throw new Error('Invalid UID sequence');
		const start = integer(match[1], 'UID');
		const end = match[2] === '*' ? Infinity : integer(match[2] ?? start, 'UID');
		if (end < start) throw new Error('Descending UID range');
		return {
			start,
			end,
			value: match[2] ? start + ':' + (end === Infinity ? '*' : end) : String(start),
		};
	});
	if (intervals.length > maximum) throw new Error('Too many UID segments for this credential');
	const sequence = intervals.map((x) => x.value).join(',');
	const count = intervals.reduce((n, x) => n + (x.end - x.start + 1), 0);
	const found = await client.search({ uid: sequence }, { uid: true });
	if (!found) throw new Error('Could not resolve UID sequence');
	// IMAP interprets 100:* as a descending range if the last UID is below 100.
	const list = found.filter((uid) => intervals.some((x) => uid >= x.start && uid <= x.end));
	if (!list.length) throw new Error('No message UIDs exist in the requested range');
	if (list.length > maximum) throw new Error('Too many UIDs for this credential');
	return { list, sequence, requestedCount: Number.isFinite(count) ? count : null };
}
