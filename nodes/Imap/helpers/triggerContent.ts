import { buffer } from 'node:stream/consumers';
import type { ImapFlow } from 'imapflow';
import type { IDataObject, INodeExecutionData, ITriggerFunctions } from 'n8n-workflow';
import { integer, jsonSafe } from './policy';
import { Budget, DownloadLimitError } from './parts';
import { parseRawEmail } from './parser';
import type { TextLinks } from './htmlText';

type ContentOptions = NonNullable<Parameters<typeof parseRawEmail>[3]>;

/** Add the parsed message to a trigger item, or a reason why its content is missing. */
export async function withContent(
	ctx: ITriggerFunctions,
	client: ImapFlow,
	item: IDataObject,
	maxBytes: number,
	options: ContentOptions,
): Promise<INodeExecutionData> {
	const uid = integer(item.uid, 'UID');
	let raw: Buffer;
	try {
		if (Number(item.size) > maxBytes) throw new DownloadLimitError();
		raw = await buffer(await new Budget(maxBytes).stream(client, uid));
	} catch (error) {
		// Anything but the size limit is a connection problem and is retried by the watcher.
		if (!(error instanceof DownloadLimitError)) throw error;
		ctx.logger.warn(
			'IMAP trigger skipped content for UID ' + uid + ' because it exceeds ' + maxBytes + ' bytes.',
		);
		return {
			json: { ...item, contentSkipped: true, skipReason: 'sizeLimitExceeded', maxBytes },
		};
	}
	const parsed = await parseRawEmail(ctx, raw, uid, {
		...options,
		flags: item.flags as string[],
	});
	return {
		json: jsonSafe({ ...item, ...parsed.json }),
		...(parsed.binary ? { binary: parsed.binary } : {}),
	};
}

export type TriggerOptions = {
	includeBody?: boolean;
	includeHeaders?: boolean;
	textLinks?: TextLinks;
	separateExecutions?: boolean;
};
const attempts = 5;

/** Read the messages of a version 2 trigger. `failed` counts failed reads per UID across retries. */
export async function rowsV2(
	ctx: ITriggerFunctions,
	client: ImapFlow,
	items: IDataObject[],
	maxBytes: number,
	options: TriggerOptions,
	failed: Map<number, number>,
) {
	const rows: INodeExecutionData[] = [];
	for (const item of items) {
		const uid = Number(item.uid);
		if (item.event !== 'new' || !(options.includeBody || options.includeHeaders)) {
			rows.push({ json: item });
			continue;
		}
		// One unreadable message must not hold back every later arrival.
		if ((failed.get(uid) ?? 0) >= attempts) {
			ctx.logger.warn(
				'IMAP trigger skipped content for UID ' + uid + ' after ' + attempts + ' failed attempts.',
			);
			rows.push({ json: { ...item, contentSkipped: true, skipReason: 'unreadable' } });
			continue;
		}
		let row: INodeExecutionData;
		try {
			row = await withContent(ctx, client, item, maxBytes, options);
		} catch (error) {
			failed.set(uid, (failed.get(uid) ?? 0) + 1);
			throw error;
		}
		if (!options.includeBody) {
			delete row.json.textPlain;
			delete row.json.textHtml;
		}
		// Keep the IMAP part numbers reported by New Attachment.
		if (item.attachments) row.json.attachments = item.attachments;
		rows.push(row);
	}
	return rows;
}
