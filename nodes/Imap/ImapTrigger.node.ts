import { NodeOperationError } from 'n8n-workflow';
import type {
	IDataObject,
	INodeType,
	INodeTypeDescription,
	ITriggerFunctions,
	ITriggerResponse,
} from 'n8n-workflow';
import type { ImapFlow } from 'imapflow';
import { account, credentials, methods, open, safeLogout } from './helpers/connection';
import { checkFolder, integer, names, chunks } from './helpers/policy';
import { scan, type Cursor } from './helpers/watch';

async function watch(
	ctx: ITriggerFunctions,
	folder: string,
	event: string,
	idle: boolean,
	interval: number,
	data: IDataObject,
) {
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
	let batch = 1;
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
				const session = await open(ctx, idle);
				client = session.client;
				if (stopped) {
					await safeLogout(client);
					return;
				}
				batch = session.permissions.maxResults;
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
			const { state, items } = await scan(
				client,
				folder,
				event,
				data[key] as unknown as Cursor | undefined,
			);
			if (stopped) return;
			data[key] = state as unknown as IDataObject;
			for (const chunk of chunks(items, batch)) ctx.emit([chunk.map((json) => ({ json }))]);
			failures = 0;
			schedule(dirty ? 300 : interval);
		} catch (error) {
			const failed = client;
			client = undefined;
			failed?.close();
			if (first) throw error;
			if (!stopped) {
				failures++;
				if (failures === 1) ctx.logger.warn('IMAP sync interrupted. Reconnecting automatically.');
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
		version: 1,
		defaults: { name: 'IMAP AI Trigger' },
		description: 'Watch folders for new messages, attachments, flag changes and removals',
		inputs: [],
		outputs: ['main'],
		credentials,
		properties: [
			account,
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
		],
	};
	methods = methods;
	async trigger(this: ITriggerFunctions): Promise<ITriggerResponse> {
		const folders = names(String(this.getNodeParameter('mailboxes', 'INBOX')));
		if (!folders.length) throw new NodeOperationError(this.getNode(), 'Select at least one folder');
		const event = String(this.getNodeParameter('event', 'new'));
		const idle = this.getNodeParameter('mode', 'idle') === 'idle';
		const interval = integer(this.getNodeParameter('interval', 60), 'Interval', 5, 3600) * 1000;
		const data = this.getMode() === 'manual' ? {} : this.getWorkflowStaticData('node');
		const stops: Array<() => Promise<void>> = [];
		const closeFunction = async () => {
			await Promise.all(stops.map((stop) => stop()));
		};
		try {
			for (const folder of folders)
				stops.push(await watch(this, folder, event, idle, interval, data));
		} catch (e) {
			await closeFunction();
			throw e;
		}
		return { closeFunction };
	}
}
