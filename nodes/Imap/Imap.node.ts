import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { account, credentials, methods, open, safeLogout } from './helpers/connection';
import { properties } from './descriptions';
import {
	bulkOps,
	changeOps,
	chosenEmails,
	emailOps,
	EmailRefError,
	namesEmails,
	type Email,
	type EmailRef,
} from './helpers/email';
import { explain } from './helpers/errors';
import { allowed, authorize, checkFolder, integer, jsonSafe, select } from './helpers/policy';
import { localized } from './helpers/language';
import { Budget } from './helpers/parts';
import * as boxes from './actions/mailbox';
import { read, type ReadOptions } from './actions/email';
import { changeTogether, prepare, settingsOf } from './actions/email/change';
import { write } from './actions/email/write';
import { download } from './actions/download';
import { calendar } from './actions/calendar';

export async function route(
	ctx: IExecuteFunctions,
	session: Pick<Awaited<ReturnType<typeof open>>, 'client' | 'permissions'> & { user?: string },
	i: number,
	/** The emails that this input item names, unless the operation or the version needs none. */
	named?: EmailRef[],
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
	if (named && changeOps.includes(op)) {
		const { emails, change } = await prepare(client, p, op, named, settingsOf(ctx, i, op));
		return (await change(emails)).map((json) => ({ json }));
	}
	const mailbox =
		op === 'saveDraft' ? '' : checkFolder(p, named ? named[0].mailbox : param('mailbox', 'INBOX'));
	const email: Email = named
		? { ...named[0], mailbox, uid: () => named[0].uid }
		: {
				mailbox,
				uid: () => integer(ctx.getNodeParameter('uid', i), 'UID'),
				uidValidity: param('uidValidity'),
			};
	const budget = new Budget(p.maxBytes);
	if (resource === 'email') {
		if (op === 'get' && (ctx.getNodeParameter('options', i, {}) as ReadOptions).markAsRead)
			authorize(p, resource, 'markRead');
		if (['search', 'get', 'getThread', 'getLatest', 'count'].includes(op))
			return read(ctx, client, email, op, i, p, budget);
		return [{ json: await write(ctx, client, mailbox, op, i, p, { ...email, budget, user }) }];
	}
	const ref = { ...email, uid: email.uid() };
	await select(client, mailbox, email.uidValidity);
	if (resource === 'download') return [await download(ctx, client, ref, op, i, budget)];
	if (resource === 'calendar') return calendar(ctx, client, ref, op, i, budget, p.maxResults);
	throw new NodeOperationError(ctx.getNode(), 'Unsupported resource');
}
/** Whether an operation acts on given emails. */
function needsEmail(resource: string, op: string) {
	return (
		['email', 'download', 'calendar'].includes(resource) && [...emailOps, ...bulkOps].includes(op)
	);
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
	description: INodeTypeDescription = localized({
		displayName: 'IMAP (AI)',
		name: 'imap',
		icon: 'file:imap.svg',
		group: ['transform'],
		version: [1, 2, 3, 4],
		defaultVersion: 4,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Search and manage messages, files and calendar invitations via IMAP',
		defaults: { name: 'IMAP (AI)' },
		inputs: ['main'],
		outputs: ['main'],
		usableAsTool: true,
		credentials,
		properties: [account, ...properties],
	});
	methods = methods;
	async execute(this: IExecuteFunctions) {
		const inputs = this.getInputData();
		const out: INodeExecutionData[][] = inputs.map(() => []);
		// Every input item is only read once, so that exactly those emails change that were checked.
		const named = new Map<number, EmailRef[]>();
		let changing = '';
		const done = (i: number, item: INodeExecutionData, position = out[i].length) => {
			out[i][position] = { ...item, json: jsonSafe(item.json), pairedItem: { item: i } };
		};
		const fail = (cause: Error, items: number[]) => {
			const error = explain(cause);
			if (this.continueOnFail()) {
				for (const i of items) out[i] = [errorItem(this, i, error)];
				return;
			}
			// A step with several items has already named the one that failed.
			if (error instanceof NodeOperationError) throw error;
			const description = error instanceof EmailRefError ? error.description : undefined;
			// Nobody could see from the failure alone how far the node got.
			const changed = changing ? out.flat().length : 0;
			if (changed)
				error.message += ` ${changed} of ${[...named.values()].flat().length} emails were already changed.`;
			throw new NodeOperationError(this.getNode(), error, { itemIndex: items[0], description });
		};

		let steps = inputs.map((_, i) => [i]);
		if (inputs.length && namesEmails(this)) {
			const op = String(this.getNodeParameter('operation', 0));
			if (needsEmail(String(this.getNodeParameter('resource', 0)), op)) {
				if (changeOps.includes(op)) changing = op;
				// Find an incomplete email in any input item before the first email is changed.
				steps = steps.filter(([i]) => {
					try {
						named.set(i, chosenEmails(this, i, op));
						return true;
					} catch (error) {
						fail(error, [i]);
						return false;
					}
				});
				if (steps.length && bulkOps.includes(op)) steps = [steps.flat()];
			}
		}

		let session: Awaited<ReturnType<typeof open>> | undefined;
		let failure: Error | undefined;
		try {
			for (const items of steps) {
				try {
					// Another attempt for every item could lock the account or take hours.
					if (failure) throw failure;
					session ??= await open(this).catch((error) => {
						failure = error;
						throw error;
					});
					if (bulkOps.includes(changing))
						await changeTogether(this, session, changing, named, { done, fail });
					else {
						const [i] = items;
						for (const item of await route(this, session, i, named.get(i))) done(i, item);
					}
				} catch (error) {
					fail(error, items);
					if (session && !session.client.usable) {
						await safeLogout(session.client);
						session = undefined;
					}
				}
			}
		} finally {
			await safeLogout(session?.client);
		}
		return [out.flat()];
	}
}
