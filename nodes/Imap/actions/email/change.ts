import type { ImapFlow } from 'imapflow';
import type { IDataObject, IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { chosenEmails, confirmEmails, EmailRefError, type EmailRef } from '../../helpers/email';
import { explain } from '../../helpers/errors';
import { authorize, checkFolder, jsonSafe, select, type Policy } from '../../helpers/policy';
import { destination, mayCreate, remove, setFlags, transfer } from './write';

/** What an operation does with its emails, apart from which ones these are. */
export type Settings = { targetFolder: string; createFolder: boolean; flag: string };
export function settingsOf(ctx: IExecuteFunctions, i: number, op: string): Settings {
	const param = (name: string) => String(ctx.getNodeParameter(name, i, '') ?? '');
	return {
		targetFolder: param('targetFolder'),
		createFolder: mayCreate(op) && ctx.getNodeParameter('createFolder', i, false) === true,
		flag: ['flag', 'unflag'].includes(op) ? param('flag') : '\\Seen',
	};
}

/**
 * Check everything that is known in advance about emails of one folder and return what changes
 * them. So a mistake is found before the first of several folders was changed. The result has one
 * item per email, which names the email where it is now.
 */
export async function prepare(
	client: ImapFlow,
	p: Policy,
	op: string,
	refs: EmailRef[],
	{ targetFolder, createFolder, flag }: Settings,
): Promise<() => Promise<IDataObject[]>> {
	const [{ uidValidity }] = refs;
	const mailbox = checkFolder(p, refs[0].mailbox);
	const list = [...new Set(refs.map(({ uid }) => uid))];
	const emails = await confirmEmails(client, refs);
	const ready = () => select(client, mailbox, uidValidity);
	const each = (describe: (ref: EmailRef) => object) =>
		emails.map((ref) => jsonSafe(describe(ref)));
	const place = ({ uid }: EmailRef) => ({ mailbox, uid, uidValidity });

	if (op === 'delete')
		return async () => {
			await ready();
			await remove(client, list);
			return each((ref) => ({
				deleted: true,
				status: 'removedFromMailbox',
				messageId: ref.messageId,
				source: place(ref),
			}));
		};
	if (['flag', 'unflag', 'markRead', 'markUnread', 'bulkMarkRead'].includes(op)) {
		const add = op !== 'markUnread' && op !== 'unflag';
		return async () => {
			await ready();
			const flags = await setFlags(client, list, flag, add);
			return each((ref) => ({
				...place(ref),
				messageId: ref.messageId,
				flags: flags.get(ref.uid),
				flag,
				...(add ? { added: true } : { removed: true }),
			}));
		};
	}
	if (!['move', 'bulkMove', 'copy', 'archive', 'trash', 'restore'].includes(op))
		throw new Error('Unknown write operation');
	const target = await destination(client, p, op, mailbox, targetFolder);
	const copy = op === 'copy';
	return async () => {
		await ready();
		const { folderCreated, result, mapped } = await transfer(client, p, list, target, {
			copy,
			create: createFolder,
		});
		return each((ref) => {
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
		});
	};
}

/**
 * Change the emails that all these input items name, with one request per folder. Nothing is
 * changed before all folders were checked. `fail` receives the items of a folder that could not
 * be changed and either stops with an error or lets the other folders continue.
 */
export async function changeTogether(
	ctx: IExecuteFunctions,
	{ client, permissions: p }: { client: ImapFlow; permissions: Policy },
	op: string,
	items: number[],
	fail: (error: Error, items: number[]) => void,
) {
	authorize(p, 'email', op);
	const groups = new Map<string, { items: number[]; refs: EmailRef[]; settings: Settings }>();
	const different = new Set<string>();
	for (const item of items) {
		const [ref] = chosenEmails(ctx, item, op);
		different.add(JSON.stringify([ref.mailbox, ref.uid]));
		const settings = settingsOf(ctx, item, op);
		const key = JSON.stringify([ref.mailbox, ref.uidValidity, settings]);
		const group = groups.get(key) ?? { items: [], refs: [], settings };
		group.items.push(item);
		group.refs.push(ref);
		groups.set(key, group);
	}
	if (different.size > p.maxResults)
		throw new EmailRefError(
			`The input has ${different.size} emails, but this credential allows ${p.maxResults} at once. Nothing was changed.`,
			'Raise "Maximum Results per Input" in the credential, or split the input, for example with Loop Over Items.',
		);
	const steps: Array<{ items: number[]; run: () => Promise<IDataObject[]> }> = [];
	for (const group of groups.values())
		try {
			steps.push({
				items: group.items,
				run: await prepare(client, p, op, group.refs, group.settings),
			});
		} catch (error) {
			fail(error, group.items);
		}
	const done = new Map<number, INodeExecutionData[]>();
	for (const step of steps)
		try {
			const results = await step.run();
			step.items.forEach((item, k) => done.set(item, [{ json: results[k] }]));
		} catch (error) {
			const reason = explain(error);
			// The folders before this one are done, which nobody could see from the failure alone.
			if (done.size)
				reason.message += ` ${done.size} of ${items.length} emails were already changed.`;
			fail(reason, step.items);
		}
	return done;
}
