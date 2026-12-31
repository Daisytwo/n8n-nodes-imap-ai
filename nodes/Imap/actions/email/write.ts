import type { ImapFlow, ListResponse } from 'imapflow';
import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { namesEmails } from '../../helpers/email';
import { isMissingFolder, missingFolder, onFolder } from '../../helpers/errors';
import { checkFolder, integer, jsonSafe, select, uids, type Policy } from '../../helpers/policy';
import { resolveSequence, sequenceOps } from '../../helpers/uidSequence';
import { compose, type DraftSource } from './draft';

const byUid = { uid: true };
export async function setFlags(client: ImapFlow, list: number[], flag: string, add: boolean) {
	if (!/^(?:\\(?:Seen|Flagged|Answered|Draft)|[a-z0-9._$-]+)$/i.test(flag))
		throw new Error('Unsupported flag. Use Trash for deletion.');
	const ok = add
		? await client.messageFlagsAdd(list, [flag], byUid)
		: await client.messageFlagsRemove(list, [flag], byUid);
	if (!ok) throw new Error('Flag change rejected or not confirmed');
	const flags = new Map<number, string[]>();
	for await (const m of client.fetch(list, { uid: true, flags: true }, byUid)) {
		const values = Array.from(m.flags || []);
		if (m.flags && values.some((x) => x.toLowerCase() === flag.toLowerCase()) === add)
			flags.set(m.uid, values);
	}
	if (list.some((x) => !flags.has(x)))
		throw new Error('Flag change not confirmed for all UIDs. Check mailbox before retrying.');
	return flags;
}
async function resolveTarget(client: ImapFlow, p: Policy, manual: string, special: string) {
	if (manual) return checkFolder(p, manual);
	const boxes = await client.list();
	const target =
		boxes.find((b) => b.specialUse === special) ??
		// Gmail has no archive folder. An archived message is one that is only in All Mail.
		(special === '\\Archive' && client.capabilities.has('X-GM-EXT-1')
			? boxes.find((b) => b.specialUse === '\\All')
			: undefined);
	if (!target) throw new Error('No matching special-use folder. Choose a destination explicitly.');
	return checkFolder(p, target.path);
}
/** Servers with a namespace list "INBOX.Shop" for a folder that can be addressed as "Shop". */
function namespacePrefix(client: ImapFlow) {
	return (client as unknown as { namespace?: { prefix?: string } }).namespace?.prefix ?? '';
}
/** Whether a folder is the trash or lies in it, however its path is written. */
async function isTrash(client: ImapFlow, path: string, listed?: ListResponse[]) {
	const same = (x: string) => x.normalize('NFC').toLowerCase();
	const names = [path, namespacePrefix(client) + path].map(same);
	return (listed ?? (await client.list()))
		.filter((box) => box.specialUse === '\\Trash')
		.some((box) => {
			const trash = same(box.path);
			return names.some(
				(x) => x === trash || (box.delimiter && x.startsWith(trash + box.delimiter)),
			);
		});
}
async function folderExists(client: ImapFlow, path: string, listed?: ListResponse[]) {
	return (listed ?? (await client.list())).some(
		(box) =>
			[path, namespacePrefix(client) + path].includes(box.path) &&
			!['\\Noselect', '\\NonExistent'].some((x) => box.flags?.has(x)),
	);
}
function allowCreation(p: Policy) {
	if (p.profile !== 'full')
		throw new Error('The target folder does not exist. Creating it requires Full Access.');
}
/** Stop if a target folder is missing and will not be created either. */
export async function expectFolder(
	client: ImapFlow,
	p: Policy,
	path: string,
	create: boolean,
	listed: ListResponse[],
) {
	if (await folderExists(client, path, listed)) return;
	if (create) return allowCreation(p);
	// Some servers accept folders that they do not list.
	try {
		if (await client.status(path, { uidNext: true })) return;
	} catch (error) {
		if (!isMissingFolder(error)) throw error;
	}
	throw missingFolder(path);
}
/** Returns whether the folder had to be created. Parallel runs may create the same one. */
async function ensureFolder(client: ImapFlow, p: Policy, path: string) {
	const usable = () => folderExists(client, path);
	if (await usable()) return false;
	allowCreation(p);
	try {
		const result = await client.mailboxCreate(path);
		if (!result) throw new Error('Folder creation not confirmed');
		return result.created;
	} catch (error) {
		if (await usable()) return false;
		throw error;
	}
}
export async function existing(client: ImapFlow, list: number[]) {
	const found = await client.search({ uid: list.join(',') }, byUid);
	if (!found) throw new Error('Could not verify message UIDs');
	return new Set(found);
}
export async function remove(client: ImapFlow, list: number[]) {
	if (!client.capabilities.has('UIDPLUS'))
		throw new Error('Permanent deletion requires UIDPLUS. Use Trash instead.');
	if (!(await client.messageDelete(list, byUid)))
		throw new Error('Deletion not confirmed. Messages may still be marked for deletion.');
	if ((await existing(client, list)).size)
		throw new Error('Some UIDs remain after deletion. Check the mailbox.');
}
/** Operations with an explicit target folder. Special folders are never created. */
export const mayCreate = (op: string) => ['move', 'bulkMove', 'copy'].includes(op);
/** The folder that an operation moves or copies to. */
export async function destination(
	client: ImapFlow,
	p: Policy,
	op: string,
	mailbox: string,
	chosen: string,
	listed?: ListResponse[],
) {
	const special = op === 'archive' ? '\\Archive' : op === 'trash' ? '\\Trash' : '';
	const manual = chosen || (op === 'restore' ? 'INBOX' : '');
	const target = special ? await resolveTarget(client, p, manual, special) : checkFolder(p, manual);
	if (mailbox === target) throw new Error('Select a different target folder');
	if (p.profile === 'assistant' && (await isTrash(client, target, listed)))
		throw new Error('Transfers to Trash require Full Access');
	return target;
}
/** Move or copy messages of the open folder and check the result. */
export async function transfer(
	client: ImapFlow,
	p: Policy,
	list: number[],
	target: string,
	{ copy, create }: { copy: boolean; create: boolean },
) {
	const fallback = !copy && !client.capabilities.has('MOVE');
	if (fallback && !client.capabilities.has('UIDPLUS'))
		throw new Error('Safe move requires MOVE or UIDPLUS');
	// Create the folder last, so a wrong UID or an unsupported server leaves no empty one behind.
	const folderCreated = create ? await ensureFolder(client, p, target) : undefined;
	const result =
		copy || fallback
			? await client.messageCopy(list, target, byUid)
			: await client.messageMove(list, target, byUid);
	if (!result) {
		if (!(await folderExists(client, target))) throw missingFolder(target);
		throw new Error('Server did not confirm the requested transfer');
	}
	const mapped = list.every((x) => result.uidMap?.has(x));
	if (fallback) {
		if (!mapped)
			throw new Error('Copy not verified. Source kept. Check destination before retrying.');
		await remove(client, list);
	} else if (!copy && (await existing(client, list)).size)
		throw new Error('Move incomplete. Check both folders before retrying.');
	return { folderCreated, result, mapped };
}
export async function write(
	ctx: IExecuteFunctions,
	client: ImapFlow,
	mailbox: string,
	op: string,
	i: number,
	p: Policy,
	source: DraftSource,
) {
	const param = (name: string) => String(ctx.getNodeParameter(name, i, '') ?? '');
	if (['append', 'saveDraft', 'replyDraft'].includes(op)) {
		const draft = op !== 'append';
		const dest = draft
			? await resolveTarget(client, p, param('targetFolder'), '\\Drafts')
			: mailbox;
		let raw: Buffer;
		let details: IDataObject | undefined;
		if (draft) {
			({ raw, details } = await compose(
				ctx,
				client,
				i,
				p,
				op === 'replyDraft' ? source : undefined,
			));
		} else if (param('appendSource') === 'binary') {
			raw = await ctx.helpers.getBinaryDataBuffer(i, param('binaryProperty') || 'data');
		} else raw = Buffer.from(param('rawMessage'), 'utf8');
		if (!raw.length || raw.length > p.maxBytes) throw new Error('Empty or oversized message');
		// A draft is no new message, so it must not count as unread.
		const flags = draft ? ['\\Draft', '\\Seen'] : [];
		const result = await onFolder(dest, () => client.append(dest, raw, flags));
		if (!result) throw new Error('APPEND not confirmed');
		return jsonSafe({
			appended: true,
			mailbox: dest,
			draft,
			result,
			uid: result.uid,
			// Together, these name the new message for the next step.
			...(namesEmails(ctx) ? { uidValidity: result.uidValidity } : {}),
			...details,
		});
	}
	await select(client, mailbox, param('uidValidity'));
	const legacy =
		ctx.getNode?.().typeVersion === 1 && sequenceOps.includes(op)
			? await resolveSequence(client, param('uids'), p.maxResults)
			: undefined;
	const list =
		legacy?.list ??
		(op.startsWith('bulk') ? uids(param('uids'), p.maxResults) : [integer(param('uid'), 'UID')]);
	const identity = {
		mailbox,
		uid: list.length === 1 ? list[0] : undefined,
		uids: legacy?.sequence ?? list,
		requestedCount: legacy?.requestedCount,
	};
	const exists = await existing(client, list);
	if (list.some((x) => !exists.has(x)))
		throw new Error('One or more UIDs do not exist. Search again.');
	if (op === 'delete') {
		await remove(client, list);
		return jsonSafe({ ...identity, deleted: true, expunged: true, status: 'removedFromMailbox' });
	}
	if (['flag', 'unflag', 'markRead', 'markUnread', 'bulkMarkRead'].includes(op)) {
		const flag = op === 'flag' || op === 'unflag' ? param('flag') : '\\Seen';
		const add = op !== 'markUnread' && op !== 'unflag';
		const flags = await setFlags(client, list, flag, add);
		return jsonSafe({
			...identity,
			flag,
			flagsByUid: flags,
			...(add ? { added: true } : { removed: true }),
		});
	}
	if (!['move', 'bulkMove', 'copy', 'archive', 'trash', 'restore'].includes(op))
		throw new Error('Unknown write operation');
	const target = await destination(client, p, op, mailbox, param('targetFolder'));
	const copy = op === 'copy';
	const { folderCreated, result, mapped } = await transfer(client, p, list, target, {
		copy,
		create: mayCreate(op) && ctx.getNodeParameter('createFolder', i, false) === true,
	});
	const verified = copy ? mapped : true;
	return jsonSafe({
		...identity,
		target,
		folderCreated,
		result,
		status: verified ? 'confirmed' : 'unconfirmed',
		...(copy ? { copied: mapped ? true : null } : { moved: true }),
	});
}
