import type { ImapFlow } from 'imapflow';
import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { missingMessage } from './errors';
import { folderPath, integer, select, uids } from './policy';
import { nodeVersion } from './version';

/**
 * What names exactly one email. The same UID exists in every folder, and some servers even give
 * several folders the same UIDVALIDITY, so these three always belong together.
 */
export type EmailRef = {
	mailbox: string;
	uid: number;
	uidValidity: string;
	/** If known, it is compared with the server. It also tells folders and accounts apart. */
	messageId?: string;
};

/** The email of a reading operation. Older versions check their UID only after opening the folder. */
export type Email = Omit<EmailRef, 'uid'> & { uid: () => number };

export const bulkOps = ['bulkMove', 'bulkMarkRead'];
/** Operations that change given emails. */
export const changeOps = [
	'move',
	'copy',
	'archive',
	'trash',
	'restore',
	'delete',
	'markRead',
	'markUnread',
	'flag',
	'unflag',
	...bulkOps,
];
/** Operations on one given email, from reading to deleting it. */
export const emailOps = [
	'get',
	'getThread',
	'replyDraft',
	...changeOps.filter((op) => !bulkOps.includes(op)),
	'downloadAttachments',
	'downloadEml',
	'listAttachments',
	'prepareSync',
	'extractInvitation',
	'extractIcs',
	'meetingDetails',
	'detectUpdate',
	'detectCancellation',
];

/** An email that is not named completely or not without contradiction. */
export class EmailRefError extends Error {
	constructor(
		message: string,
		readonly description: string,
	) {
		super(message);
	}
}

const labels = { mailbox: 'Mailbox', uid: 'UID', uidValidity: 'UIDVALIDITY' };
type Field = keyof typeof labels;
type Values = Partial<Record<Field, unknown>>;
const plain = (value: unknown) => String(value ?? '').trim();
const blank = (value: unknown) => plain(value) === '';
const missing = (values: Values, needed = Object.keys(labels) as Field[]) =>
	needed.filter((name) => blank(values[name]));

function complete(values: Values, uid: unknown, messageId?: string): EmailRef {
	const uidValidity = plain(values.uidValidity);
	if (uidValidity && !/^\d{1,20}$/.test(uidValidity))
		throw new Error('UIDVALIDITY must be a number');
	return {
		mailbox: folderPath(String(values.mailbox)),
		uid: integer(uid, 'UID'),
		uidValidity,
		...(messageId === undefined ? {} : { messageId }),
	};
}

/** Other nodes may use this name for something else. A Message-ID is a text, or a list with one. */
const inputId = ({ messageId }: IDataObject) =>
	(typeof messageId === 'string' || Array.isArray(messageId)) && !blank(messageId)
		? String(messageId)
		: undefined;

/** Whether this version of the node only acts on emails that are named completely. */
export const namesEmails = (ctx: Pick<IExecuteFunctions, 'getNode'>) => nodeVersion(ctx) >= 4;

/** An AI agent has no previous step, so the tools of a node never offer this choice. */
export function usesPreviousStep(ctx: IExecuteFunctions) {
	const tool = String(ctx.getNode().type ?? '').endsWith('Tool');
	return ctx.getNodeParameter('emailSource', 0, tool ? 'manual' : 'previous') === 'previous';
}

/** The email of an input item, all of it from this item. */
function fromPreviousStep(item: IDataObject, unchanged: string): EmailRef {
	const gaps = missing(item);
	if (gaps.length)
		throw new EmailRefError(
			`The input item does not name an email completely. Missing: ${gaps.join(', ')}.${unchanged}`,
			'Connect this node to the IMAP node that found the email. If another node in between drops these fields, select "Enter Manually" and take all of them from that IMAP node with expressions.',
		);
	return complete(item, item.uid, inputId(item));
}

/** Emails that were entered by hand, by expressions or by an AI agent. */
function fromFields(ctx: IExecuteFunctions, i: number, op: string, unchanged: string): EmailRef[] {
	const param = (name: string) => ctx.getNodeParameter(name, i, '');
	const bulk = bulkOps.includes(op);
	const values = {
		mailbox: param('mailbox'),
		uid: param(bulk ? 'uids' : 'uid'),
		uidValidity: param('uidValidity'),
	};
	// Reading a wrong email does no harm to the mailbox, so UIDVALIDITY stays optional there.
	const gaps = missing(values, unchanged ? undefined : ['mailbox', 'uid']);
	if (gaps.length)
		throw new EmailRefError(
			`Missing: ${gaps.map((name) => labels[name]).join(', ')}.${unchanged}`,
			'Mailbox, UID and UIDVALIDITY only name an email together. Search and the trigger return all of them.',
		);
	const list = bulk ? uids(String(values.uid)) : [integer(values.uid, 'UID')];
	const entered = bulk ? undefined : param('messageId');
	const messageId = blank(entered) ? undefined : String(entered);
	const refs = list.map((uid) => complete(values, uid, messageId));

	// Folders and even accounts can share UID and UIDVALIDITY. If both come from the input, whatever
	// else it knows about this email has to fit, or the server would change another one without error.
	const item = ctx.getInputData()[i]?.json ?? {};
	const [uid, uidValidity] = [item.uid, item.uidValidity].map((value) => Number(plain(value)));
	const same = refs.find((ref) => ref.uid === uid);
	if (!same || missing(item).length || Number(same.uidValidity) !== uidValidity) return refs;
	const known = inputId(item);
	if (messageId && known && plainId(messageId) !== plainId(known)) {
		// With another Message-ID, somebody chose another email. The server has to confirm it later.
		if (plainId(messageId)) return refs;
		throw new EmailRefError(
			`The entered Message-ID is empty, but the input email has one.${unchanged}`,
			'Check the expression in "Message ID" or leave the field blank.',
		);
	}
	if (folderPath(String(item.mailbox)) !== same.mailbox)
		throw new EmailRefError(
			`UID and UIDVALIDITY belong to the input email in "${String(item.mailbox)}", but the mailbox is "${same.mailbox}".${unchanged}`,
			'Another email can have the same numbers in another folder. Take the mailbox from the same email, or select "Use Email from Previous Step". To choose the other one, enter its Message-ID as well.',
		);
	same.messageId ??= known;
	return refs;
}

/** The emails that an input item stands for. Only bulk operations with UIDs by hand have several. */
export function chosenEmails(ctx: IExecuteFunctions, i: number, op: string): EmailRef[] {
	const options = ctx.getNodeParameter('options', i, {}) as { markAsRead?: boolean };
	const changes =
		[...changeOps, 'replyDraft'].includes(op) || (op === 'get' && !!options.markAsRead);
	const unchanged = changes ? ' Nothing was changed.' : '';
	return usesPreviousStep(ctx)
		? [fromPreviousStep(ctx.getInputData()[i]?.json ?? {}, unchanged)]
		: fromFields(ctx, i, op, unchanged);
}

const byUid = { uid: true };
/** Servers and parsers treat brackets and line breaks around a Message-ID differently. */
const plainId = (id = '') => id.replace(/[\s<>]/g, '');

/**
 * Stop if the UID belongs to another email than the chosen one. Empty brackets are compared as well.
 * They are the ID of a few emails, but mostly the result of an expression that found nothing. An
 * email without the header has no ID at all, not an empty one.
 */
export async function confirmMessageId(
	client: ImapFlow,
	{ mailbox, uid, messageId }: EmailRef,
	actual?: string,
) {
	if (messageId === undefined) return;
	const fits = (id?: string) => !blank(id) && plainId(id) === plainId(messageId);
	if (fits(actual)) return;
	// The envelope only holds one Message-ID and leaves out what the server cannot read.
	const message = await client.fetchOne(String(uid), { uid: true, headers: ['Message-ID'] }, byUid);
	const headers = String((message && message.headers) || '').replace(/\r?\n[ \t]+/g, ' ');
	for (const [, id] of headers.matchAll(/^message-id:(.*)$/gim)) if (fits(id)) return;
	throw new EmailRefError(
		`UID ${uid} in "${mailbox}" is another email than the chosen one.`,
		'The Message-ID differs. Check that account, mailbox and Message-ID are those of the node that found the email, then search again.',
	);
}

/**
 * Check that these emails of one folder still exist and are the chosen ones. Returns them with their
 * Message-IDs. `fail` stops with an error, or leaves out an email that is gone or another one.
 */
export async function confirmEmails<T extends EmailRef>(
	client: ImapFlow,
	refs: T[],
	fail: (error: Error, ref: T) => void,
): Promise<T[]> {
	const [{ mailbox, uidValidity }] = refs;
	await select(client, mailbox, uidValidity);
	const found = new Map<number, string | undefined>();
	const list = refs.map(({ uid }) => uid);
	for await (const m of client.fetch(list, { uid: true, envelope: true }, byUid))
		found.set(m.uid, m.envelope?.messageId);
	const confirmed: T[] = [];
	for (const ref of refs)
		try {
			if (!found.has(ref.uid)) throw missingMessage(ref.uid, mailbox);
			const actual = found.get(ref.uid);
			await confirmMessageId(client, ref, actual);
			confirmed.push({ ...ref, messageId: ref.messageId ?? actual });
		} catch (error) {
			fail(error, ref);
		}
	return confirmed;
}
