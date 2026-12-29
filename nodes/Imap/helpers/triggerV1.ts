import type { ImapFlow } from 'imapflow';
import type { IDataObject, INodeExecutionData, ITriggerFunctions } from 'n8n-workflow';
import { Attempts } from './attempts';
import { matches, type Headers } from './filter';
import { checkFolder, integer } from './policy';
import { open, safeLogout } from './connection';
import { warnUnchecked, withContent } from './triggerContent';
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

export async function itemsV1(
	ctx: ITriggerFunctions,
	client: ImapFlow,
	items: IDataObject[],
	settings: ReturnType<typeof settingsV1>,
	maxBytes: number,
	attempts = new Attempts(),
) {
	const { events, filters, options } = settings;
	const only = (value?: string) => (value ? [value] : undefined);
	const wanted = {
		subject: only(filters.subject),
		from: only(filters.from),
		to: only(filters.to),
	};
	const result: INodeExecutionData[] = [];
	for (const item of items) {
		const event =
			item.event === 'new' ? 'newMessage' : item.event === 'flags' ? 'flagsChanged' : 'expunged';
		if (!events.includes(event)) continue;
		if (event !== 'newMessage') {
			result.push({ json: { ...item, path: item.mailbox, event } });
			continue;
		}
		if (!matches({ ...(item as Headers), cc: undefined }, wanted)) {
			if (item.contentSkipped) warnUnchecked(ctx, Number(item.uid));
			continue;
		}
		const content = options.includeBody || options.includeHeaders || options.includeAttachments;
		if (item.contentSkipped || !content) {
			result.push({ json: { ...item, event } });
			continue;
		}
		const parsing = {
			includeHeaders: options.includeHeaders,
			includeAttachments: options.includeAttachments,
			attachmentFilter: { maxSizeMB: options.maxAttachmentSizeMB ?? 25 },
			embedImages: true,
		};
		const { row } = await withContent(ctx, client, item, maxBytes, parsing, attempts);
		result.push({ ...row, json: { ...row.json, event } });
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
			{ detailed: true },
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
