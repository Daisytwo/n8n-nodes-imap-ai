import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { account, credentials, methods, open, safeLogout } from './helpers/connection';
import { properties } from './descriptions';
import { explain } from './helpers/errors';
import { allowed, authorize, checkFolder, integer, jsonSafe, select } from './helpers/policy';
import { Budget } from './helpers/parts';
import * as boxes from './actions/mailbox';
import { read, type ReadOptions } from './actions/email';
import { write } from './actions/email/write';
import { download } from './actions/download';
import { calendar } from './actions/calendar';

export async function route(
	ctx: IExecuteFunctions,
	session: Pick<Awaited<ReturnType<typeof open>>, 'client' | 'permissions'> & { user?: string },
	i: number,
): Promise<INodeExecutionData[]> {
	const { client, permissions: p, user } = session;
	const param = (name: string, defaultValue = '') =>
		String(ctx.getNodeParameter(name, i, defaultValue));
	const op = param('operation');
	const resource = param('resource');
	authorize(p, resource, op, ctx.getNodeParameter('confirmDelete', i, false) === true);
	if (resource === 'mailbox') {
		if (op === 'list')
			return (await boxes.listMailboxes(client))
				.filter((b) => allowed(p, String(b.path)))
				.slice(0, p.maxResults)
				.map((json) => ({ json }));
		if (op === 'testConnection') return [{ json: await boxes.testConnection(client) }];
		const name = checkFolder(p, param('mailboxName'));
		switch (op) {
			case 'create':
				return [{ json: await boxes.createMailbox(client, name) }];
			case 'rename':
				return [
					{ json: await boxes.renameMailbox(client, name, checkFolder(p, param('newName'))) },
				];
			case 'status':
				return [{ json: await boxes.mailboxStatus(ctx, client, name) }];
			case 'quota':
				return [{ json: await boxes.mailboxQuota(ctx, client, name) }];
			case 'delete':
				return [{ json: await boxes.deleteMailbox(client, name) }];
			default:
				throw new NodeOperationError(ctx.getNode(), 'Unknown mailbox action');
		}
	}
	const mailbox = op === 'saveDraft' ? '' : checkFolder(p, param('mailbox', 'INBOX'));
	const budget = new Budget(p.maxBytes);
	if (resource === 'email') {
		if (op === 'get' && (ctx.getNodeParameter('options', i, {}) as ReadOptions).markAsRead)
			authorize(p, resource, 'markRead');
		if (['search', 'get', 'getThread', 'getLatest', 'count'].includes(op))
			return read(ctx, client, mailbox, op, i, p, budget);
		return [{ json: await write(ctx, client, mailbox, op, i, p, { mailbox, budget, user }) }];
	}
	const uid = integer(param('uid'), 'UID');
	await select(client, mailbox, param('uidValidity'));
	if (resource === 'download') return [await download(ctx, client, mailbox, uid, op, i, budget)];
	if (resource === 'calendar')
		return calendar(ctx, client, mailbox, uid, op, i, budget, p.maxResults);
	throw new NodeOperationError(ctx.getNode(), 'Unsupported resource');
}
function errorItem(ctx: IExecuteFunctions, index: number, error: Error): INodeExecutionData {
	const details: INodeExecutionData['json'] = { error: error.message };
	if (ctx.getNode().typeVersion === 1) {
		// 0.4.0 workflows may route errors by operation or message identity.
		for (const name of ['resource', 'operation', 'mailbox', 'uids', 'uid', 'targetFolder']) {
			try {
				const value = ctx.getNodeParameter(name, index, '');
				if (
					value &&
					(typeof value === 'string' || typeof value === 'number' || Array.isArray(value))
				)
					details[name] = value;
			} catch {
				// An unresolved expression must not mask the original failure.
			}
		}
	}
	return { json: details, pairedItem: { item: index } };
}

export class Imap implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'IMAP (AI)',
		name: 'imap',
		icon: 'file:imap.svg',
		group: ['transform'],
		version: [1, 2, 3],
		defaultVersion: 3,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Search and manage messages, files and calendar invitations via IMAP',
		defaults: { name: 'IMAP (AI)' },
		inputs: ['main'],
		outputs: ['main'],
		usableAsTool: true,
		credentials,
		properties: [account, ...properties],
	};
	methods = methods;
	async execute(this: IExecuteFunctions) {
		const inputs = this.getInputData();
		const out: INodeExecutionData[] = [];
		let session: Awaited<ReturnType<typeof open>> | undefined;
		let failure: Error | undefined;
		try {
			for (let i = 0; i < inputs.length; i++) {
				try {
					// Another attempt for every item could lock the account or take hours.
					if (failure) throw failure;
					session ??= await open(this).catch((error) => {
						failure = error;
						throw error;
					});
					for (const item of await route(this, session, i))
						out.push({ ...item, json: jsonSafe(item.json), pairedItem: { item: i } });
				} catch (err) {
					const error = explain(err);
					if (!this.continueOnFail())
						throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
					out.push(errorItem(this, i, error));
					if (session && !session.client.usable) {
						await safeLogout(session.client);
						session = undefined;
					}
				}
			}
		} finally {
			await safeLogout(session?.client);
		}
		return [out];
	}
}
