import { NodeOperationError } from 'n8n-workflow';
import type {
	IDataObject,
	INodeType,
	INodeTypeDescription,
	ITriggerFunctions,
	ITriggerResponse,
} from 'n8n-workflow';
import type { ImapFlow } from 'imapflow';
import { Attempts } from './helpers/attempts';
import {
	account,
	ConnectionFailure,
	credentials,
	methods,
	open,
	safeLogout,
	failureReason,
} from './helpers/connection';
import { isMissingFolder, missingFolder } from './helpers/errors';
import { checkFolder, folderPath, integer, names, chunks } from './helpers/policy';
import { messageFilter, type MessageFilter } from './helpers/filter';
import { Outage } from './helpers/outage';
import { nodeVersion } from './helpers/version';
import { scan, type Cursor, type ScanOptions } from './helpers/watch';
import { triggerV1, triggerV2Filters, triggerV2Options, forVersion } from './descriptions';
import { localized } from './helpers/language';
import { cursorV1, itemsV1, sampleV1, settingsV1 } from './helpers/triggerV1';
import { rowsV2, warnUnchecked, type TriggerOptions } from './helpers/triggerContent';

/** n8n writes this error to its log, so it must not contain the answer of the server. */
function activationError(error: Error, folder: string) {
	if (isMissingFolder(error)) return missingFolder(folder);
	return error.message === 'Command failed'
		? new Error(`Cannot open "${folder}". ${failureReason(error)}`)
		: error;
}

type WatchSettings = {
	/** The path as typed. The position in the folder is saved under it. */
	folder: string;
	event: string;
	idle: boolean;
	interval: number;
	data: IDataObject;
	legacy?: ReturnType<typeof settingsV1>;
	options?: TriggerOptions;
	filter?: MessageFilter;
	outage: Outage;
};
async function watch(
	ctx: ITriggerFunctions,
	{ folder, event, idle, interval, data, legacy, options = {}, filter, outage }: WatchSettings,
) {
	const path = folderPath(folder);
	const content = !!(options.includeBody || options.includeHeaders);
	const scanning = new Attempts();
	const reading = new Attempts();
	const keyOf = (name: string) =>
		JSON.stringify([
			ctx.getNode().credentials?.[String(ctx.getNode().parameters.account || 'imapApi')]?.id,
			name,
			event,
		]);
	const key = keyOf(folder);
	// The inbox is the same folder in any spelling, so the position goes on after a new one.
	const spellings = () =>
		path === 'INBOX'
			? Object.keys(data).filter((x) => x === keyOf(/,"(inbox)",/i.exec(x)?.[1] ?? ''))
			: [];
	const saved = () => {
		const validity = client && client.mailbox && String(client.mailbox.uidValidity);
		// Older versions saved one for every spelling. The highest UID belongs to the latest one.
		const [latest] = [key, ...spellings()]
			.flatMap((x) => (data[x] as unknown as Cursor | undefined) ?? [])
			.sort(
				(a, b) =>
					Number(b.validity === validity) - Number(a.validity === validity) || b.last - a.last,
			);
		return latest ?? (legacy ? cursorV1(data) : undefined);
	};
	const filterable = !legacy && ['new', 'unread', 'attachment'].includes(event);
	const save = (cursor: Cursor) => {
		for (const other of spellings()) if (other !== key) delete data[other];
		data[key] = {
			...cursor,
			...(filterable ? { filter: filter ?? null } : {}),
		} as unknown as IDataObject;
	};
	let earlier: ScanOptions['earlier'];
	let timer: ReturnType<typeof setTimeout> | undefined;
	let client: ImapFlow | undefined;
	let stopped = false;
	let running = false;
	let dirty = false;
	let failures = 0;
	let lastFailure = '';
	let batch = 1;
	let maxBytes = 0;
	let opened = false;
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
	async function connect() {
		stage = 'connecting';
		const session = await open(ctx, idle);
		client = session.client;
		if (stopped) return safeLogout(client);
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
		const box = await client.mailboxOpen(checkFolder(session.permissions, path), {
			readOnly: true,
		});
		// Messages that an earlier filter left out may still be waiting, because n8n does not save the
		// position for them. A new filter must not report them later.
		const before = opened ? undefined : saved()?.filter;
		if (before && JSON.stringify(before) !== JSON.stringify(filter))
			earlier = { filter: before, before: box.uidNext || Infinity };
		opened = true;
		if (idle) {
			client.on('exists', wake);
			client.on('expunge', wake);
			// FETCH itself may generate flag notifications. Ignore those during a scan.
			client.on('flags', () => {
				if (!running && ['flags', 'changed'].includes(event)) wake();
			});
		}
		const current = client;
		current.once('close', () => {
			// A connection that was given up already has its next attempt scheduled.
			if (client === current) wake();
		});
	}
	async function tick() {
		if (stopped || running) return;
		running = true;
		dirty = false;
		try {
			if (client?.usable) {
				stage = 'checking for changes';
				// Some servers only include new mail in a search after another command.
				await client.noop();
			} else await connect();
			if (stopped || !client) return;
			stage = 'checking for changes';
			const { state, items, files, unchecked } = await scan(client, path, event, saved(), {
				detailed: !!legacy || content,
				filter,
				earlier,
				ignoreEmbedded: options.ignoreEmbedded ?? nodeVersion(ctx) >= 3,
				attempts: scanning,
			});
			stage = 'reading message content';
			reading.start(client);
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
					? await itemsV1(ctx, client, group, legacy, maxBytes, reading)
					: await rowsV2(ctx, client, group, maxBytes, options, files, reading);
				if (stopped) return;
				if (legacy) {
					delete data.lastUidNext;
					delete data.uidValidity;
				}
				const complete = group === groups[groups.length - 1];
				save({ ...state, ...(complete ? {} : { last: Number(group[group.length - 1].uid) }) });
				for (const chunk of chunks(rows, size)) ctx.emit([chunk]);
			}
			// Without new mail there is no group, but skipped messages still move the cursor.
			if (!groups.length) save(state);
			for (const uid of unchecked) warnUnchecked(ctx, uid);
			earlier = undefined;
			scanning.reset();
			reading.reset();
			failures = 0;
			lastFailure = '';
			outage.recovered(folder);
			schedule(dirty ? 300 : interval);
		} catch (error) {
			const broken = client;
			client = undefined;
			broken?.close();
			// Only a wrong setting stops the activation. Everything else is tried again.
			if (!opened) throw activationError(error, path);
			if (stopped) return;
			// The next attempt leaves out a message that was given up.
			if ([scanning.progress(), reading.progress()].includes(true)) {
				failures = 0;
				outage.recovered(folder);
			}
			failures++;
			const reason = 'IMAP sync interrupted while ' + stage + '. ' + failureReason(error);
			if (reason !== lastFailure) ctx.logger.warn(reason + ' Reconnecting automatically.');
			lastFailure = reason;
			const rejected = error instanceof ConnectionFailure && error.rejected;
			schedule(outage.failed(folder, reason, rejected, failures));
		} finally {
			running = false;
		}
	}
	await tick();
	return async () => {
		stopped = true;
		clearTimeout(timer);
		await safeLogout(client);
	};
}
export class ImapTrigger implements INodeType {
	description: INodeTypeDescription = localized({
		displayName: 'IMAP AI Trigger',
		name: 'imapTrigger',
		icon: 'file:imap.svg',
		group: ['trigger'],
		version: [1, 2, 3],
		defaultVersion: 3,
		defaults: { name: 'IMAP AI Trigger' },
		description: 'Watch folders for new messages, attachments, flag changes and removals',
		inputs: [],
		outputs: ['main'],
		credentials,
		properties: [
			account,
			...triggerV1,
			...forVersion(
				[2, 3],
				[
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
							{
								name: 'Email Deleted',
								value: 'deleted',
								description: 'An email was deleted or moved to another folder',
							},
							{
								name: 'Flags Changed',
								value: 'flags',
								description: 'An email was marked, for example as read or starred',
							},
							{
								name: 'Mailbox Changed',
								value: 'changed',
								description: 'A new email, changed flags or a removed email',
							},
							{ name: 'New Email', value: 'new', description: 'Every new email' },
							{
								name: 'New Email with Attachments',
								value: 'attachment',
								description:
									'Returns a list of the files. Use Download Attachments to get the files.',
							},
							{
								name: 'New Unread Email',
								value: 'unread',
								description: 'New emails that nobody has read yet',
							},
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
				],
			),
			triggerV2Filters,
			...triggerV2Options,
		],
	});
	methods = methods;
	async trigger(this: ITriggerFunctions): Promise<ITriggerResponse> {
		const legacy = this.getNode().typeVersion === 1 ? settingsV1(this) : undefined;
		if (legacy && this.getMode() === 'manual')
			return { manualTriggerFunction: () => sampleV1(this, legacy) };
		// The inbox can be written in different ways but is only watched once.
		const folders = (
			legacy ? [legacy.folder] : names(String(this.getNodeParameter('mailboxes', 'INBOX')))
		).filter((x, i, all) => all.findIndex((y) => folderPath(y) === folderPath(x)) === i);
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
		const outage = new Outage(this);
		const settings = { event, idle, interval, data, legacy, options, filter, outage };
		const stops: Array<() => Promise<void>> = [];
		const closeFunction = async () => {
			await Promise.all(stops.map((stop) => stop()));
		};
		try {
			for (const folder of folders) stops.push(await watch(this, { folder, ...settings }));
		} catch (e) {
			await closeFunction();
			throw e;
		}
		return { closeFunction };
	}
}
