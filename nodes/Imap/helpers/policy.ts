import type { IDataObject } from 'n8n-workflow';
import type { ImapFlow } from 'imapflow';
import { onFolder } from './errors';

export type Policy = {
	profile: 'readOnly' | 'assistant' | 'full';
	folders: string[];
	maxResults: number;
	maxBytes: number;
};
export function integer(value: unknown, name: string, min = 1, max = 4294967295): number {
	const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
	if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max)
		throw new Error(`${name} must be an integer between ${min} and ${max}`);
	return n;
}
export function uids(raw: string, max = Infinity): number[] {
	const list = Array.from(new Set(raw.split(',').map((s) => integer(s.trim(), 'UID'))));
	if (list.length > max) throw new Error('Too many UIDs for this credential');
	return list;
}
export function names(raw: string): string[] {
	return Array.from(
		new Set(
			raw
				.split(/\r?\n/)
				.map((x) => x.trim())
				.filter(Boolean),
		),
	);
}
/** The inbox is the only folder whose name is the same in upper and lower case. */
export const folderPath = (path: string) => (/^inbox$/i.test(path) ? 'INBOX' : path);
/** Folder paths with one per line, each of them only once. */
export const folderPaths = (raw: string) => [...new Set(names(raw).map(folderPath))];
export function policy(data: Record<string, unknown>): Policy {
	const profile =
		data.profile === 'full' || data.profile === 'assistant' ? data.profile : 'readOnly';
	return {
		profile,
		folders: folderPaths(String(data.allowedFolders || '')),
		maxResults: integer(data.maxResults ?? 250, 'Maximum results', 1, 5000),
		maxBytes: integer(data.maxMB ?? 25, 'Maximum MB', 1, 512) * 1024 * 1024,
	};
}
export function allowed(p: Policy, folder: string): boolean {
	return !!folder.trim() && (!p.folders.length || p.folders.includes(folderPath(folder)));
}
export function checkFolder(p: Policy, folder: string): string {
	if (!allowed(p, folder)) throw new Error('Select a folder permitted by this credential');
	return folderPath(folder);
}
export function authorize(p: Policy, resource: string, op: string, confirm = false) {
	const read: Record<string, string[]> = {
		mailbox: ['list', 'status', 'testConnection', 'quota'],
		email: ['get', 'search', 'getLatest', 'getThread', 'count'],
		download: ['listAttachments', 'downloadAttachments', 'downloadEml'],
		calendar: [
			'prepareSync',
			'extractInvitation',
			'extractIcs',
			'meetingDetails',
			'detectUpdate',
			'detectCancellation',
		],
	};
	if (read[resource]?.includes(op)) return;
	if (p.profile === 'readOnly') throw new Error('This credential is read-only');
	if (
		resource === 'email' &&
		[
			'flag',
			'unflag',
			'markRead',
			'markUnread',
			'bulkMarkRead',
			'move',
			'bulkMove',
			'copy',
			'archive',
			'restore',
			'saveDraft',
			'replyDraft',
		].includes(op)
	)
		return;
	if (p.profile !== 'full') throw new Error('This action requires Full Access');
	if (op === 'delete' && !confirm)
		throw new Error('Explicit confirmation is required for permanent deletion');
	if (resource === 'mailbox' && ['rename', 'delete'].includes(op) && p.folders.length)
		throw new Error('Folder restrictions prevent changing a mailbox hierarchy');
}
export function jsonSafe(value: unknown): IDataObject {
	return JSON.parse(
		JSON.stringify(value, (_, v) =>
			typeof v === 'bigint'
				? String(v)
				: v instanceof Map
					? Object.fromEntries(v)
					: v instanceof Set
						? [...v]
						: v,
		),
	);
}
export async function select(client: ImapFlow, folder: string, expected?: string) {
	const box =
		client.mailbox && client.mailbox.path === folder
			? client.mailbox
			: await onFolder(folder, () => client.mailboxOpen(folder));
	if (expected && String(box.uidValidity) !== expected)
		throw new Error('UIDVALIDITY changed. Search again before using this UID.');
	return box;
}
export function chunks<T>(values: T[], size = 100): T[][] {
	const groups: T[][] = [];
	for (let i = 0; i < values.length; i += size) groups.push(values.slice(i, i + size));
	return groups;
}
