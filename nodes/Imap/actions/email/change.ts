import type { ImapFlow, ListResponse } from 'imapflow';
import type { IDataObject, IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { confirmEmails, EmailRefError, usesPreviousStep, type EmailRef } from '../../helpers/email';
import {
	authorize,
	checkFolder,
	chunks,
	folderPath,
	jsonSafe,
	select,
	type Policy,
} from '../../helpers/policy';
import { destination, expectFolder, mayCreate, remove, setFlags, transfer } from './write';

/** What an operation does with its emails, apart from which ones these are. */
export type Settings = { targetFolder: string; createFolder: boolean; flag: string };
export function settingsOf(ctx: IExecuteFunctions, i: number, op: string): Settings {
	const param = (name: string) => String(ctx.getNodeParameter(name, i, '') ?? '');
	return {
		targetFolder: folderPath(param('targetFolder')),
		createFolder: mayCreate(op) && ctx.getNodeParameter('createFolder', i, false) === true,
		flag: ['flag', 'unflag'].includes(op) ? param('flag') : '\\Seen',
	};
}

/**
 * Check everything that is known in advance about emails of one folder, so that a mistake is found
 * before the first of several folders was changed. `fail` may leave out an email that is gone or
 * another one. `change` returns a result for each of its emails, which names it where it is now.
 */
export async function prepare<T extends EmailRef>(
	client: ImapFlow,
	p: Policy,
	op: string,
	refs: T[],
	{ targetFolder, createFolder, flag }: Settings,
	fail: (error: Error, ref: T) => void = (error) => {
		throw error;
	},
	/** All folders, if the target has to be checked as well. */
	listed?: ListResponse[],
): Promise<{ emails: T[]; change: (emails: EmailRef[]) => Promise<IDataObject[]> }> {
	const [{ uidValidity }] = refs;
	const mailbox = checkFolder(p, refs[0].mailbox);
	const transfers = ['move', 'bulkMove', 'copy', 'archive', 'trash', 'restore'].includes(op);
	const target = transfers ? await destination(client, p, op, mailbox, targetFolder, listed) : '';
	if (transfers && listed) await expectFolder(client, p, target, createFolder, listed);
	const place = ({ uid }: EmailRef) => ({ mailbox, uid, uidValidity });
	/** Change these messages and return what describes each of them. */
	const act = async (list: number[]): Promise<(ref: EmailRef) => object> => {
		if (op === 'delete') {
			await remove(client, list);
			return (ref) => ({
				deleted: true,
				status: 'removedFromMailbox',
				messageId: ref.messageId,
				source: place(ref),
			});
		}
		if (['flag', 'unflag', 'markRead', 'markUnread', 'bulkMarkRead'].includes(op)) {
			const add = op !== 'markUnread' && op !== 'unflag';
			const flags = await setFlags(client, list, flag, add);
			return (ref) => ({
				...place(ref),
				messageId: ref.messageId,
				flags: flags.get(ref.uid),
				flag,
				...(add ? { added: true } : { removed: true }),
			});
		}
		if (!transfers) throw new Error('Unknown write operation');
		const copy = op === 'copy';
		const { folderCreated, result, mapped } = await transfer(client, p, list, target, {
			copy,
			create: createFolder,
		});
		return (ref) => {
			const uid = result.uidMap?.get(ref.uid);
			const there = {
				mailbox: target,
				...(uid && result.uidValidity ? { uid, uidValidity: result.uidValidity } : {}),
			};
			// The next step continues with the moved email, but after a copy with the original.
			return copy
				? {
						...place(ref),
						messageId: ref.messageId,
						copied: mapped ? true : null,
						status: mapped ? 'confirmed' : 'unconfirmed',
						folderCreated,
						copy: there,
					}
				: {
						...there,
						messageId: ref.messageId,
						moved: true,
						status: 'confirmed',
						folderCreated,
						source: place(ref),
					};
		};
	};
	return {
		emails: await confirmEmails(client, refs, fail),
		change: async (emails) => {
			await select(client, mailbox, uidValidity);
			const describe = await act([...new Set(emails.map(({ uid }) => uid))]);
			return emails.map((ref) => jsonSafe(describe(ref)));
		},
	};
}

/** Lists of all entries with the same key, in the order of their first entry. */
function groupBy<T>(list: T[], key: (entry: T) => unknown[]): T[][] {
	const groups = new Map<string, T[]>();
	for (const entry of list) {
		const name = JSON.stringify(key(entry));
		const group = groups.get(name);
		if (group) group.push(entry);
		else groups.set(name, [entry]);
	}
	return [...groups.values()];
}

/** Where the results of the input items go. */
export type Output = {
	/** Without a position, a result follows the others of the same item. */
	done: (item: number, result: INodeExecutionData, position?: number) => void;
	/** Stops with an error, or adds it to the output of these items so that the others can go on. */
	fail: (error: Error, items: number[]) => void;
};

/**
 * Change the emails that all input items name, with one request per folder and target. Nothing is
 * changed before everything was checked, and no email twice, even if several items name it.
 */
export async function changeTogether(
	ctx: IExecuteFunctions,
	{ client, permissions: p }: { client: ImapFlow; permissions: Policy },
	op: string,
	chosen: Map<number, EmailRef[]>,
	{ done, fail }: Output,
) {
	authorize(p, 'email', op);
	/** An email as an input item names it. */
	type Email = EmailRef & { item: number; position: number; settings: Settings };
	const failed = new Set<number>();
	const leaveOut = (error: Error, emails: Array<{ item: number }>) => {
		const items = emails.map(({ item }) => item).filter((item) => !failed.has(item));
		if (items.length) fail(error, items);
		for (const item of items) failed.add(item);
	};
	const going = (emails: Email[]) => emails.filter(({ item }) => !failed.has(item));

	const all: Email[] = [];
	for (const [item, refs] of chosen)
		try {
			const settings = settingsOf(ctx, item, op);
			// Even an item that fails can contradict another one.
			for (const [position, ref] of refs.entries()) all.push({ ...ref, item, position, settings });
			if (refs.length > p.maxResults) throw new Error('Too many UIDs for this credential');
		} catch (error) {
			leaveOut(error, [{ item }]);
		}
	const named = groupBy(all, ({ mailbox, uidValidity, uid }) => [mailbox, uidValidity, uid]);
	if (usesPreviousStep(ctx) && named.length > p.maxResults)
		throw new EmailRefError(
			`The input has ${named.length} emails, but this credential allows ${p.maxResults} at once. Nothing was changed.`,
			'Raise "Maximum Results per Input" in the credential, or split the input, for example with Loop Over Items.',
		);
	for (const same of named) {
		const [first] = same;
		const other = same.find((x) => JSON.stringify(x.settings) !== JSON.stringify(first.settings));
		if (!other) continue;
		const [one, two] = [first, other].map(
			({ settings: { targetFolder, createFolder } }) =>
				`"${targetFolder}"${createFolder ? ' (created if missing)' : ''}`,
		);
		leaveOut(
			new EmailRefError(
				`The input has two targets for UID ${first.uid} in "${first.mailbox}": ${one} and ${two}. Nothing was changed.`,
				'An email can only be moved to one folder. Check the expression in "Target Folder", or remove duplicates from the input, for example after a Merge node.',
			),
			[other, ...same],
		);
	}

	const groups = groupBy(going(all), ({ mailbox, uidValidity, settings }) => [
		mailbox,
		uidValidity,
		settings,
	]).flatMap((group) =>
		// Together, UIDs by hand can be more than a server accepts in one request.
		chunks([...new Set(group.map(({ uid }) => uid))], p.maxResults).map((uids) => {
			const part = new Set(uids);
			return group.filter(({ uid }) => part.has(uid));
		}),
	);
	// If the target of a single request is missing, the server refuses it and nothing changes anyway.
	const listed = op === 'bulkMove' && groups.length > 1 ? await client.list() : undefined;
	const check = (emails: Email[]) =>
		prepare(
			client,
			p,
			op,
			emails,
			emails[0].settings,
			(error, email) => leaveOut(error, [email]),
			listed,
		);
	const steps: Array<Awaited<ReturnType<typeof check>>> = [];
	for (const group of groups)
		try {
			steps.push(await check(group));
		} catch (error) {
			leaveOut(error, group);
		}
	for (const [k, step] of steps.entries()) {
		let emails = going(step.emails);
		if (!emails.length) continue;
		try {
			// The changes before may have taken a while, or concerned a folder that has two names.
			if (k) emails = going((await check(emails)).emails);
			const results = emails.length ? await step.change(emails) : [];
			emails.forEach(({ item, position }, n) => done(item, { json: results[n] }, position));
		} catch (error) {
			leaveOut(error, emails);
		}
	}
}
