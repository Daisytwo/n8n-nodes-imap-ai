import { buffer } from 'node:stream/consumers';
import type { ImapFlow } from 'imapflow';
import type { IDataObject, INodeExecutionData, ITriggerFunctions } from 'n8n-workflow';
import type { Attempts } from './attempts';
import { LocalFailure } from './errors';
import { integer, jsonSafe } from './policy';
import { Budget, DownloadLimitError, type Part } from './parts';
import { readEmail, storeFiles } from './parser';
import type { TextLinks } from './htmlText';
import { headerInfo, wantsHeaderInfo, type HeaderOptions } from './headerInfo';
import { nodeVersion } from './version';
import { unreadable } from './watch';

type ContentOptions = NonNullable<Parameters<typeof readEmail>[2]>;
type Content = { row: INodeExecutionData; raw?: Buffer };

/** A message that nobody could check does not start the workflow, but it must not vanish silently. */
export function warnUnchecked(ctx: ITriggerFunctions, uid: number) {
	ctx.logger.warn(
		`IMAP trigger skipped UID ${uid}. The server could not deliver the data needed to check it.`,
	);
}
async function isGone(client: ImapFlow, uid: number) {
	const found = await client.search({ uid: String(uid) }, { uid: true });
	return Array.isArray(found) && !found.includes(uid);
}

/** Add the parsed message to a trigger item, or a reason why its content is missing. */
export async function withContent(
	ctx: ITriggerFunctions,
	client: ImapFlow,
	item: IDataObject,
	maxBytes: number,
	options: ContentOptions,
	attempts: Attempts,
): Promise<Content> {
	const uid = integer(item.uid, 'UID');
	const skip = (reason: string, details: IDataObject): Content => {
		ctx.logger.warn(`IMAP trigger skipped content for UID ${uid} because ${reason}.`);
		return { row: { json: { ...item, contentSkipped: true, ...details } } };
	};
	// One unreadable message must not hold back every later arrival.
	if (attempts.gaveUp(uid)) return skip('it could not be read', unreadable);
	const tooLarge = () =>
		skip(`it exceeds ${maxBytes} bytes`, { skipReason: 'sizeLimitExceeded', maxBytes });
	if (Number(item.size) > maxBytes) return tooLarge();
	let raw: Buffer | undefined;
	try {
		raw = await attempts.load([uid], async () => {
			try {
				return await buffer(await new Budget(maxBytes).stream(client, uid));
			} catch (error) {
				// Anything but the size limit is a connection problem and is retried by the watcher.
				if (error instanceof DownloadLimitError) return undefined;
				throw error;
			}
		});
	} catch (error) {
		// Rules and other mail programs often move a message right after its arrival.
		if (client.usable && (await isGone(client, uid)))
			return skip('it was moved or deleted', { skipReason: 'removed' });
		throw error;
	}
	if (!raw) return tooLarge();
	const source = raw;
	const { json, files } = await attempts.evaluate(uid, async () => {
		const email = await readEmail(source, uid, { ...options, flags: item.flags as string[] });
		return { json: jsonSafe({ ...item, ...email.json }), files: email.files };
	});
	try {
		const binary = await storeFiles(ctx, files);
		return { raw, row: { json, ...(binary ? { binary } : {}) } };
	} catch {
		// This concerns n8n and not the message, so it is tried again for as long as it takes.
		throw new LocalFailure(`n8n could not store the files of UID ${uid}.`);
	}
}

export type TriggerOptions = HeaderOptions & {
	includeBody?: boolean;
	includeHeaders?: boolean;
	textLinks?: TextLinks;
	embedImages?: boolean;
	ignoreEmbedded?: boolean;
	separateExecutions?: boolean;
};

/** Load only the headers, so they are also there for messages above the size limit. */
async function loadHeaders(client: ImapFlow, uids: number[], attempts: Attempts) {
	const headers = new Map<number, Buffer>();
	for (const group of attempts.groups(uids))
		await attempts.load(group, async () => {
			for await (const m of client.fetch(group, { uid: true, headers: true }, { uid: true }))
				if (m.headers) headers.set(m.uid, m.headers);
		});
	return headers;
}

/** Read the new messages of a trigger from version 2 on. `files` lists the attachments per UID. */
export async function rowsV2(
	ctx: ITriggerFunctions,
	client: ImapFlow,
	items: IDataObject[],
	maxBytes: number,
	options: TriggerOptions,
	files: Map<number, Part[]>,
	attempts: Attempts,
) {
	const current = nodeVersion(ctx) >= 3;
	const { includeBody, includeHeaders } = options;
	const readable = (item: IDataObject) => item.event === 'new' && !item.contentSkipped;
	const downloads = (item: IDataObject) => !!includeBody && !(Number(item.size) > maxBytes);
	const headers = await loadHeaders(
		client,
		includeHeaders || wantsHeaderInfo(options)
			? items.filter((item) => readable(item) && !downloads(item)).map((item) => Number(item.uid))
			: [],
		attempts,
	);
	const rows: INodeExecutionData[] = [];
	for (const item of items) {
		const uid = Number(item.uid);
		if (!readable(item)) {
			// Every new message has the chosen fields, even if nobody can read them.
			const info = item.event === 'new' ? await headerInfo(undefined, options) : {};
			rows.push({ json: { ...item, ...info } });
			continue;
		}
		const parsing = {
			includeHeaders,
			plainHeaders: current,
			embedImages: options.embedImages ?? !current,
			textLinks: options.textLinks,
		};
		const attachments = files.get(uid);
		let row: INodeExecutionData = { json: item };
		const header = headers.get(uid);
		let raw = header;
		if (includeHeaders && header)
			row.json = await attempts.evaluate(uid, async () => {
				const { json } = await readEmail(header, uid, {
					...parsing,
					flags: item.flags as string[],
				});
				// These are only the headers, so any text would come from a misread boundary.
				delete json.textPlain;
				delete json.textHtml;
				return jsonSafe({ ...item, ...json, attachments });
			});
		if (includeBody) {
			const content = await withContent(ctx, client, row.json, maxBytes, parsing, attempts);
			row = content.row;
			raw ??= content.raw;
		} else if (attempts.gaveUp(uid)) {
			ctx.logger.warn(`IMAP trigger skipped the headers of UID ${uid} after several attempts.`);
			row = { json: { ...item, ...unreadable } };
		}
		// Keep the IMAP parts reported by New Attachment.
		if (item.attachments) row.json.attachments = item.attachments;
		Object.assign(row.json, await attempts.evaluate(uid, () => headerInfo(raw, options)));
		rows.push(row);
	}
	return rows;
}
