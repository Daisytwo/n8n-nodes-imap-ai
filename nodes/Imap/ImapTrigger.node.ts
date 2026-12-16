import { NodeOperationError } from 'n8n-workflow';
import type {
	IDataObject,
	INodeType,
	INodeTypeDescription,
	ITriggerFunctions,
	ITriggerResponse,
} from 'n8n-workflow';
import type { ImapFlow } from 'imapflow';
import {
	account,
	credentials,
	methods,
	open,
	safeLogout,
	failureReason,
} from './helpers/connection';
import { checkFolder, integer, names, chunks } from './helpers/policy';
import { messageFilter, type MessageFilter } from './helpers/filter';
import { scan, type Cursor } from './helpers/watch';
import { triggerV1, triggerV2Filters, triggerV2Options, forVersion } from './descriptions';
import { cursorV1, itemsV1, sampleV1, settingsV1 } from './helpers/triggerV1';
import { rowsV2, type TriggerOptions } from './helpers/triggerContent';

async function watch(
	ctx: ITriggerFunctions,
	folder: string,
	event: string,
	idle: boolean,
	interval: number,
	data: IDataObject,
	legacy?: ReturnType<typeof settingsV1>,
	options: TriggerOptions = {},
	filter?: MessageFilter,
) {
	const content = !!(options.includeBody || options.includeHeaders);
	const failed = new Map<number, number>();
	const key = JSON.stringify([
		ctx.getNode().credentials?.[String(ctx.getNode().parameters.account || 'imapApi')]?.id,
		folder,
		event,
	]);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let client: ImapFlow | undefined;
	let stopped = false;
	let running = false;
	let dirty = false;
	let failures = 0;
	let lastFailure = '';
	let batch = 1;
	let maxBytes = 0;
	let stage = 'connecting';
	function schedule(ms: number) {
		if (stopped) return;
		clearTimeout(timer);
		timer = setTimeout(() => void tick(), ms);
	}
	function wake() {
		if (running) dirty = true;
		else schedule(300);
	}
	async function tick(first = false) {
		if (stopped || running) return;
		running = true;
		dirty = false;
		try {
			if (!client?.usable) {
				stage = 'connecting';
				const session = await open(ctx, idle);
				client = session.client;
				if (stopped) {
					await safeLogout(client);
					return;
				}
				batch = session.permissions.maxResults;
				maxBytes = session.permissions.maxBytes;
				if (
					legacy &&
					ctx.getNodeParameter('mode', 'auto') === 'idle' &&
					!client.capabilities.has('IDLE')
				)
					throw new NodeOperationError(
						ctx.getNode(),
						'The server does not support IDLE. Select Auto or Poll.',
					);
				stage = 'opening the folder';
				await client.mailboxOpen(checkFolder(session.permissions, folder), { readOnly: true });
				if (idle) {
					client.on('exists', wake);
					client.on('expunge', wake);
					// FETCH itself may generate flag notifications. Ignore those during a scan.
					client.on('flags', () => {
						if (!running && ['flags', 'changed'].includes(event)) wake();
					});
				}
				client.once('close', wake);
			}
			stage = 'checking for changes';
			const { state, items } = await scan(
				client,
				folder,
				event,
				(data[key] as unknown as Cursor | undefined) ?? (legacy ? cursorV1(data) : undefined),
				!!legacy || content,
				filter,
			);
			stage = 'reading message content';
			const size = options.separateExecutions ? 1 : batch;
			// Save progress with every emitted group of new messages. Snapshots of flags and
			// removals are only valid as a whole.
			const groups =
				content && !state.flags
					? chunks(
							items.sort((a, b) => Number(a.uid) - Number(b.uid)),
							size,
						)
					: [items];
			for (const group of groups) {
				const rows = legacy
					? await itemsV1(ctx, client, group, legacy, maxBytes)
					: await rowsV2(ctx, client, group, maxBytes, options, failed);
				if (stopped) return;
				if (legacy) {
					delete data.lastUidNext;
					delete data.uidValidity;
				}
				const complete = group === groups[groups.length - 1];
				data[key] = {
					...state,
					...(complete ? {} : { last: Number(group[group.length - 1].uid) }),
				} as unknown as IDataObject;
				for (const chunk of chunks(rows, size)) ctx.emit([chunk]);
			}
			// Without new mail there is no group, but skipped messages still move the cursor.
			if (!groups.length) data[key] = state as unknown as IDataObject;
			failed.clear();
			failures = 0;
			lastFailure = '';
			schedule(dirty ? 300 : interval);
		} catch (error) {
			const failed = client;
			client = undefined;
			failed?.close();
			if (first) throw error;
			if (!stopped) {
				failures++;
				const reason = 'IMAP sync interrupted while ' + stage + '. ' + failureReason(error);
				if (reason !== lastFailure) ctx.logger.warn(reason + ' Reconnecting automatically.');
				lastFailure = reason;
				schedule(Math.min(60000, 1000 * 2 ** Math.min(6, failures)));
			}
		} finally {
			running = false;
		}
	}
	await tick(true);
	return async () => {
		stopped = true;
		clearTimeout(timer);
		await safeLogout(client);
	};
}
export class ImapTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'IMAP AI Trigger',
		name: 'imapTrigger',
		icon: 'file:imap.svg',
		group: ['trigger'],
		version: [1, 2],
		defaultVersion: 2,
		defaults: { name: 'IMAP AI Trigger' },
		description: 'Watch folders for new messages, attachments, flag changes and removals',
		inputs: [],
		outputs: ['main'],
		credentials,
		properties: [
			account,
			...triggerV1,
			...forVersion(2, [
				{
					displayName: 'Mailboxes',
					name: 'mailboxes',
					type: 'string',
					typeOptions: { rows: 3 },
					default: 'INBOX',
					required: true,
					description: 'One exact path per line. Each folder uses one connection.',
				},
				{
					displayName: 'Event',
					name: 'event',
					type: 'options',
					default: 'new',
					options: [
						{ name: 'Email Deleted', value: 'deleted' },
						{ name: 'Flags Changed', value: 'flags' },
						{ name: 'Mailbox Changed', value: 'changed' },
						{ name: 'New Attachment', value: 'attachment' },
						{ name: 'New Email', value: 'new' },
						{ name: 'New Unread Email', value: 'unread' },
					],
				},
				{
					displayName: 'Mode',
					name: 'mode',
					type: 'options',
					default: 'idle',
					options: [
						{ name: 'IDLE with Periodic Check', value: 'idle' },
						{ name: 'Polling', value: 'poll' },
					],
				},
				{
					displayName: 'Check Interval (Seconds)',
					name: 'interval',
					type: 'number',
					typeOptions: { minValue: 5, maxValue: 3600 },
					default: 60,
				},
			]),
			triggerV2Filters,
			...triggerV2Options,
		],
	};
	methods = methods;
	async trigger(this: ITriggerFunctions): Promise<ITriggerResponse> {
		const legacy = this.getNode().typeVersion === 1 ? settingsV1(this) : undefined;
		if (legacy && this.getMode() === 'manual')
			return { manualTriggerFunction: () => sampleV1(this, legacy) };
		const folders = legacy
			? [legacy.folder]
			: names(String(this.getNodeParameter('mailboxes', 'INBOX')));
		if (!folders.length) throw new NodeOperationError(this.getNode(), 'Select at least one folder');
		const event = legacy
			? legacy.events.some((e) => e !== 'newMessage')
				? 'changed'
				: 'new'
			: String(this.getNodeParameter('event', 'new'));
		const idle = this.getNodeParameter('mode', legacy ? 'auto' : 'idle') !== 'poll';
		const interval =
			integer(
				this.getNodeParameter(legacy ? 'pollInterval' : 'interval', 60),
				'Interval',
				5,
				legacy ? 2147483 : 3600,
			) * 1000;
		const options = legacy
			? undefined
			: (this.getNodeParameter('options', {}) as unknown as TriggerOptions);
		// Flag changes and removals are reported without sender, recipient or subject.
		const filter =
			!legacy && ['new', 'unread', 'attachment'].includes(event)
				? messageFilter(this.getNodeParameter('filters', {}) as IDataObject)
				: undefined;
		const data = this.getMode() === 'manual' ? {} : this.getWorkflowStaticData('node');
		const stops: Array<() => Promise<void>> = [];
		const closeFunction = async () => {
			await Promise.all(stops.map((stop) => stop()));
		};
		try {
			for (const folder of folders)
				stops.push(await watch(this, folder, event, idle, interval, data, legacy, options, filter));
		} catch (e) {
			await closeFunction();
			throw e;
		}
		return { closeFunction };
	}
}
