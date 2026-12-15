import { buffer } from 'node:stream/consumers';
import type { ImapFlow } from 'imapflow';
import type { IDataObject, INodeExecutionData, ITriggerFunctions } from 'n8n-workflow';
import { checkFolder, integer, jsonSafe } from './policy';
import { Budget, DownloadLimitError } from './parts';
import { open, safeLogout } from './connection';
import { parseRawEmail } from './parser';
import { scan, type Cursor } from './watch';

type Filters = { subject?: string; from?: string; to?: string };
type FetchOptions = {
	includeBody?: boolean;
	includeAttachments?: boolean;
	includeHeaders?: boolean;
	maxAttachmentSizeMB?: number;
};

export function settingsV1(ctx: ITriggerFunctions) {
	const events = ctx.getNodeParameter('events', ['newMessage']) as string[];
	if (
		!Array.isArray(events) ||
		!events.length ||
		events.some((e) => !['newMessage', 'expunged', 'flagsChanged'].includes(e))
	)
		throw new Error('Select one or more IMAP events');
	return {
		events,
		folder: String(ctx.getNodeParameter('mailbox', 'INBOX')),
		filters: ctx.getNodeParameter('triggerFilters', {}) as Filters,
		options: ctx.getNodeParameter('fetchOptions', {}) as FetchOptions,
	};
}

export function cursorV1(data: IDataObject): Cursor | undefined {
	if (data.uidValidity === undefined || data.lastUidNext === undefined) return;
	return { validity: String(data.uidValidity), last: integer(data.lastUidNext, 'Next UID') - 1 };
}

function matches(item: IDataObject, filter: Filters) {
	const includes = (text: string, value?: string) =>
		!value || text.toLowerCase().includes(value.toLowerCase());
	const addresses = (name: string) =>
		((item[name] ?? []) as IDataObject[]).map((a) => [a.name, a.address].join(' ')).join(' ');
	return (
		includes(String(item.subject ?? ''), filter.subject) &&
		includes(addresses('from'), filter.from) &&
		includes(addresses('to'), filter.to)
	);
}

export async function itemsV1(
	ctx: ITriggerFunctions,
	client: ImapFlow,
	items: IDataObject[],
	settings: ReturnType<typeof settingsV1>,
	maxBytes: number,
) {
	const { events, filters, options } = settings;
	const result: INodeExecutionData[] = [];
	for (const item of items) {
		const event =
			item.event === 'new' ? 'newMessage' : item.event === 'flags' ? 'flagsChanged' : 'expunged';
		if (!events.includes(event)) continue;
		if (event !== 'newMessage') {
			result.push({ json: { ...item, path: item.mailbox, event } });
			continue;
		}
		if (!matches(item, filters)) continue;
		if (!options.includeBody && !options.includeHeaders && !options.includeAttachments) {
			result.push({ json: { ...item, event } });
			continue;
		}
		const uid = integer(item.uid, 'UID');
		let raw: Buffer;
		try {
			if (Number(item.size) > maxBytes) throw new DownloadLimitError();
			raw = await buffer(await new Budget(maxBytes).stream(client, uid));
		} catch (error) {
			if (!(error instanceof DownloadLimitError)) throw error;
			ctx.logger.warn(
				'IMAP trigger skipped content for UID ' +
					uid +
					' because it exceeds ' +
					maxBytes +
					' bytes.',
			);
			result.push({
				json: { ...item, event, contentSkipped: true, skipReason: 'sizeLimitExceeded', maxBytes },
			});
			continue;
		}
		const parsed = await parseRawEmail(ctx, raw, uid, {
			includeHeaders: options.includeHeaders,
			includeAttachments: options.includeAttachments,
			attachmentFilter: { maxSizeMB: options.maxAttachmentSizeMB ?? 25 },
			flags: item.flags as string[],
		});
		result.push({
			json: jsonSafe({ ...item, ...parsed.json, event }),
			...(parsed.binary ? { binary: parsed.binary } : {}),
		});
	}
	return result;
}

export async function sampleV1(ctx: ITriggerFunctions, settings: ReturnType<typeof settingsV1>) {
	const { client, permissions } = await open(ctx);
	try {
		const mailbox = checkFolder(permissions, settings.folder);
		const box = await client.mailboxOpen(mailbox, { readOnly: true });
		const size = Math.min(
			permissions.maxResults,
			integer(ctx.getNodeParameter('manualSample', 5), 'Sample size', 1, 50),
		);
		const uidNext = box.uidNext;
		const { items } = await scan(
			client,
			mailbox,
			'new',
			{
				validity: String(box.uidValidity),
				last: Math.max(0, uidNext - size - 1),
			},
			true,
		);
		const rows = await itemsV1(
			ctx,
			client,
			items.slice(-size),
			{ ...settings, events: ['newMessage'] },
			permissions.maxBytes,
		);
		if (!rows.length)
			rows.push({
				json: {
					_sample: true,
					mailbox,
					uidNext,
					note: 'No matching messages in the last sample window',
				},
			});
		ctx.emit([rows]);
	} finally {
		await safeLogout(client);
	}
}
