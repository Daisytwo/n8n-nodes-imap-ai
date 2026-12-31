import { describe, it, expect, vi } from 'vitest';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import type { IExecuteFunctions } from 'n8n-workflow';
import type { ImapFlow } from 'imapflow';
import { route } from '../nodes/Imap/Imap.node';
import { policy } from '../nodes/Imap/helpers/policy';
import { ImapGoogleOAuth2Api } from '../credentials/ImapGoogleOAuth2Api.credentials';
import { ImapMicrosoftOAuth2Api } from '../credentials/ImapMicrosoftOAuth2Api.credentials';

const mailbox = { path: 'INBOX', uidValidity: 12n };
const defaultInput = { mailboxName: 'Sales', uid: 7, uidValidity: '12', targetFolder: 'Archive' };
const raw = Buffer.from(
	'Subject: Example\r\nContent-Type: application/pdf; name="offer.pdf"\r\nContent-Disposition: attachment; filename="offer.pdf"\r\n\r\n%PDF',
);
function invoke(
	resource: string,
	operation: string,
	client: object,
	params: Record<string, unknown> = {},
	version = 2,
	profile: Record<string, unknown> = {},
) {
	const values: Record<string, unknown> = { ...defaultInput, resource, operation, ...params };
	const ctx = {
		getNode: () => ({ name: 'Test', typeVersion: version }),
		getNodeParameter: (name: string, _index: number, def: unknown) => values[name] ?? def,
		helpers: {
			prepareBinaryData: async (data: Readable | Buffer, fileName: string, mimeType: string) => ({
				data: Buffer.isBuffer(data) ? data : await buffer(data),
				fileName,
				mimeType,
			}),
			getBinaryDataBuffer: async () => raw,
		},
	} as unknown as IExecuteFunctions;
	return route(
		ctx,
		{
			client: { mailbox, ...client } as ImapFlow,
			permissions: policy({ profile: 'full', ...profile }),
		},
		0,
	);
}
it.each([new ImapGoogleOAuth2Api(), new ImapMicrosoftOAuth2Api()])(
	'keeps read only defaults for $name',
	(c) => {
		const defaults = Object.fromEntries(c.properties.map((p) => [p.name, p.default]));
		expect(defaults.profile).toBe('readOnly');
		expect(defaults.authUrl).toContain(
			c.name.includes('Google') ? 'accounts.google.com' : 'login.microsoftonline.com',
		);
		expect(defaults.scope).toMatch(/mail.google|IMAP/);
	},
);
it('lets an organization use its own Microsoft tenant', () => {
	const fields = new ImapMicrosoftOAuth2Api().properties;
	const value = (name: string) => String(fields.find((x) => x.name === name)?.default);
	expect(value('tenant')).toBe('common');
	for (const [name, endpoint] of [
		['authUrl', 'authorize'],
		['accessTokenUrl', 'token'],
	]) {
		const [, before, code, after] = /^=(.*)\{\{(.*)\}\}(.*)$/.exec(value(name))!;
		const url = (tenant?: string) =>
			before + new Function('$self', 'return ' + code)({ tenant }) + after;
		for (const tenant of ['common', '', undefined])
			expect(url(tenant)).toBe(`https://login.microsoftonline.com/common/oauth2/v2.0/${endpoint}`);
		expect(url('example.org')).toBe(
			`https://login.microsoftonline.com/example.org/oauth2/v2.0/${endpoint}`,
		);
	}
});
it('lists only permitted mailboxes and returns capabilities', async () => {
	const client = {
		list: async () => [{ path: 'INBOX', flags: new Set(['visible']) }, { path: 'Other' }],
		capabilities: new Map([['IDLE', true]]),
		authenticated: true,
	};
	expect(await invoke('mailbox', 'list', client, {}, 2, { allowedFolders: 'INBOX' })).toMatchObject(
		[{ json: { path: 'INBOX', flags: ['visible'] } }],
	);
	expect(await invoke('mailbox', 'testConnection', client)).toMatchObject([
		{ json: { success: true, capabilities: ['IDLE'] } },
	]);
});
it('reports mailbox status and quota with unsupported and failed cases', async () => {
	const call = (op: string, client: object) => invoke('mailbox', op, client);
	expect((await call('status', { status: async () => ({ messages: 3 }) }))[0].json).toMatchObject({
		messages: 3,
		mailbox: 'Sales',
	});
	await expect(call('status', { status: async () => false })).rejects.toThrow('STATUS');
	for (const supported of [true, false]) {
		const [row] = await call('quota', {
			getQuota: async () => (supported ? { limit: 20 } : false),
		});
		expect(row.json.supported).toBe(supported);
	}
	await expect(
		call('quota', {
			getQuota: async () => {
				throw new Error('offline');
			},
		}),
	).rejects.toThrow('Quota query failed');
});
it('routes folder creation, rename and confirmed deletion', async () => {
	const client = { mailboxCreate: vi.fn(), mailboxRename: vi.fn(), mailboxDelete: vi.fn() };
	await invoke('mailbox', 'create', client);
	await invoke('mailbox', 'rename', client, { newName: 'Old' });
	await expect(invoke('mailbox', 'delete', client)).rejects.toThrow('confirmation');
	expect(client.mailboxDelete).not.toHaveBeenCalled();
	await invoke('mailbox', 'delete', client, { confirmDelete: true });
	expect(client.mailboxCreate).toHaveBeenCalledWith('Sales');
	expect(client.mailboxRename).toHaveBeenCalledWith('Sales', 'Old');
	expect(client.mailboxDelete).toHaveBeenCalledWith('Sales');
});
const part = { type: 'application/pdf', part: '2', parameters: { name: 'sale/offer.pdf' } };
function files() {
	return {
		fetchOne: vi.fn(async () => ({
			size: raw.length,
			bodyStructure: part,
			envelope: { subject: 'Test / mail' },
		})),
		download: vi.fn(async (_id: string, part?: string) => ({
			content: Readable.from([part ? Buffer.from('%PDF') : raw]),
		})),
	};
}
it('lists parts without downloading and streams only matched parts', async () => {
	const c = files();
	const [list] = await invoke('download', 'listAttachments', c);
	expect(list.json.attachmentCount).toBe(1);
	const [none] = await invoke('download', 'downloadAttachments', c, {
		attachmentFilter: { mimeType: 'image/*' },
	});
	expect(none.binary).toBeUndefined();
	expect(c.download).not.toHaveBeenCalled();
	const [match] = await invoke('download', 'downloadAttachments', c);
	expect(match.binary?.attachment_0).toMatchObject({
		fileName: 'sale_offer.pdf',
		data: Buffer.from('%PDF'),
	});
	expect(match.json.attachments).toMatchObject([{ part: '2', binaryKey: 'attachment_0' }]);
	for (const [part, count] of [
		['2', 1],
		['3', 0],
	]) {
		const [row] = await invoke('download', 'downloadAttachments', c, {
			attachmentFilter: { part },
		});
		expect(row.json.attachmentCount).toBe(count);
	}
});
it('downloads files without a name after all others and an embedded one by its number', async () => {
	const logo = { type: 'image/png', part: '1.2', id: '<logo>' };
	const scan = { type: 'application/pdf', part: '2' };
	const client = {
		fetchOne: async () => ({
			bodyStructure: {
				type: 'multipart/mixed',
				childNodes: [
					{ type: 'multipart/related', childNodes: [{ type: 'text/html', part: '1.1' }, logo] },
					scan,
					{ ...part, part: '3' },
				],
			},
		}),
		download: async (_id: string, number: string) => ({
			content: Readable.from([Buffer.from('part ' + number)]),
		}),
	};
	const load = async (attachmentFilter: object, version: number) => {
		const [{ binary = {} }] = await invoke(
			'download',
			'downloadAttachments',
			client,
			{ attachmentFilter },
			version,
		);
		return Object.entries(binary).map(([key, { fileName, data }]) => [key, fileName, String(data)]);
	};
	for (const version of [2, 3]) {
		expect(await load({}, version)).toEqual([
			['attachment_0', 'sale_offer.pdf', 'part 3'],
			['attachment_1', 'attachment_1', 'part 2'],
		]);
		expect(await load({ part: '1.2' }, version)).toEqual([
			['attachment_0', 'attachment_0', 'part 1.2'],
		]);
		expect(await load({ part: '1.1' }, version)).toEqual([]);
	}
});
describe('a server that returns the header of the container instead of the part', () => {
	// GreenMail does so for "1.2.MIME", for example. Then the library cannot decode the content.
	const load = async (
		node: object,
		content: string,
		meta?: object,
		resource = 'download',
		operation = 'downloadAttachments',
	) => {
		const structure = {
			type: 'multipart/mixed',
			childNodes: [{ type: 'multipart/related', childNodes: [node] }],
		};
		const client = {
			fetchOne: async () => ({ bodyStructure: structure }),
			download: async () => ({ content: Readable.from([Buffer.from(content)]), meta }),
		};
		const [{ binary = {} }] = await invoke(resource, operation, client, {}, 3);
		return Object.values(binary).map(({ data }: any) => Buffer.from(data).toString('latin1'));
	};
	const file = { type: 'application/pdf', part: '1.2' };
	it.each([
		['base64', 'JVBERi0x\r\nLjQ=\r\n', '%PDF-1.4'],
		['BASE64', 'JVBERi0xLjQ=', '%PDF-1.4'],
		['quoted-printable', 'a=3D1=\r\n=FC', 'a=1\xfc'],
		['base64', '', ''],
	])('decodes %s by the structure of the message', async (encoding, content, expected) => {
		for (const meta of [undefined, {}, { contentType: 'multipart/related', encoding: '7bit' }])
			expect(await load({ ...file, encoding }, content, meta)).toEqual([expected]);
	});
	it('never decodes anything twice or without need', async () => {
		const text = 'JVBERi0xLjQ=';
		for (const encoding of ['base64', 'quoted-printable'])
			expect(await load({ ...file, encoding: 'base64' }, text, { encoding })).toEqual([text]);
		for (const encoding of [undefined, '7bit', '8BIT', 'binary', 'x-unknown'])
			expect(await load({ ...file, encoding }, text)).toEqual([text]);
		// A forwarded message can have the same number as the only file that it contains.
		const inner = { ...file, encoding: 'base64' };
		const forwarded = { ...file, type: 'message/rfc822', encoding: '7bit', childNodes: [inner] };
		expect(await load(forwarded, 'Subject: Hi\r\n\r\nJVBERi0=')).toEqual([
			'Subject: Hi\r\n\r\nJVBERi0=',
		]);
	});
	it('decodes invitations as well', async () => {
		const invitation = { type: 'text/calendar', part: '1.2', encoding: 'base64' };
		expect(await load(invitation, 'QkVHSU4=', {}, 'calendar', 'extractIcs')).toEqual(['BEGIN']);
	});
});
it('preserves EML and v1 binary output and enforces size before downloading', async () => {
	const c = files();
	const [eml] = await invoke('download', 'downloadEml', c);
	expect(eml.binary?.data).toMatchObject({
		data: raw,
		mimeType: 'message/rfc822',
		fileName: 'Test_mail.eml',
	});
	const [legacy] = await invoke('download', 'downloadAttachments', c, {}, 1);
	expect(legacy.binary?.attachment_0.fileName).toBe('offer.pdf');
	for (const op of ['downloadEml', 'downloadAttachments']) {
		await expect(
			invoke('download', op, { fetchOne: async () => ({ size: 30 * 1024 * 1024 }) }, {}, 1),
		).rejects.toThrow('size limit');
	}
	await expect(invoke('download', 'downloadEml', { fetchOne: async () => false })).rejects.toThrow(
		'No message with UID 7 in "INBOX"',
	);
});
it('builds a draft in the special folder and appends binary messages', async () => {
	const c = {
		list: async () => [{ specialUse: '\\Drafts', path: 'Drafts' }],
		append: vi.fn(async () => ({ uid: 42 })),
	};
	const [draft] = await invoke('email', 'saveDraft', c, {
		draftTo: 'to@example.org',
		draftSubject: 'Meeting',
		draftBody: 'Body',
		targetFolder: '',
	});
	expect(draft.json).toMatchObject({ mailbox: 'Drafts', draft: true, uid: 42 });
	// A draft must not appear as a new message.
	expect(c.append).toHaveBeenCalledWith('Drafts', expect.any(Buffer), ['\\Draft', '\\Seen']);
	await invoke('email', 'append', c, { appendSource: 'binary' });
	expect(c.append).toHaveBeenCalledWith('INBOX', raw, []);
	await expect(invoke('email', 'append', c)).rejects.toThrow('Empty');
	await expect(
		invoke('email', 'append', { append: async () => false }, { rawMessage: 'test' }),
	).rejects.toThrow('not confirmed');
	const append = async () => {
		throw Object.assign(new Error('Command failed'), { serverResponseCode: 'TRYCREATE' });
	};
	await expect(invoke('email', 'append', { append }, { rawMessage: 'test' })).rejects.toThrow(
		'Folder not found: "INBOX"',
	);
});
function writer() {
	return {
		capabilities: new Set(['UIDPLUS']),
		search: vi.fn().mockResolvedValueOnce([7]).mockResolvedValue([]),
		messageDelete: vi.fn(async () => true),
		messageCopy: vi.fn(async () => ({ uidMap: new Map([[7, 12]]) })),
		messageMove: vi.fn(async () => ({ uidMap: new Map([[7, 12]]) })),
	};
}
it('requires a verified copy for fallback moves', async () => {
	const c = writer();
	const [move] = await invoke('email', 'move', c);
	expect(move.json.moved).toBe(true);
	expect(c.messageDelete).toHaveBeenCalledWith([7], { uid: true });
	const missing = writer();
	missing.messageCopy.mockResolvedValue({ uidMap: new Map() });
	await expect(invoke('email', 'move', missing)).rejects.toThrow('Source kept');
	expect(missing.messageDelete).not.toHaveBeenCalled();
});
it('uses MOVE when supported and marks copies with no mapping unconfirmed', async () => {
	const c = writer();
	c.capabilities.add('MOVE');
	expect((await invoke('email', 'bulkMove', c, { uids: '7' }))[0].json.moved).toBe(true);
	expect(c.messageMove).toHaveBeenCalledOnce();
	const [copy] = await invoke('email', 'copy', { ...writer(), messageCopy: async () => ({}) });
	expect(copy.json).toMatchObject({ copied: null, status: 'unconfirmed' });
});
it('creates a missing target folder only on request and with Full Access', async () => {
	const boxes = (...paths: string[]) => paths.map((path) => ({ path, flags: new Set() }));
	const client = (...paths: string[]) => ({
		...writer(),
		capabilities: new Set(['MOVE']),
		list: vi.fn(async () => boxes('INBOX', ...paths)),
		mailboxCreate: vi.fn(async (path: string) => ({ path, created: true })),
	});
	const on = { createFolder: true, uids: '7' };
	for (const op of ['move', 'bulkMove', 'copy']) {
		const c = client();
		const [row] = await invoke('email', op, c, on);
		expect(row.json).toMatchObject({ target: 'Archive', folderCreated: true });
		expect(c.mailboxCreate).toHaveBeenCalledWith('Archive');
	}
	const there = client('Archive');
	expect((await invoke('email', 'move', there, on))[0].json.folderCreated).toBe(false);
	expect(there.mailboxCreate).not.toHaveBeenCalled();
	const off = client();
	expect((await invoke('email', 'move', off))[0].json).not.toHaveProperty('folderCreated');
	expect(off.mailboxCreate).not.toHaveBeenCalled();

	const assistant = client();
	await expect(invoke('email', 'move', assistant, on, 2, { profile: 'assistant' })).rejects.toThrow(
		'Full Access',
	);
	expect(assistant.messageMove).not.toHaveBeenCalled();
	const known = client('Archive');
	await invoke('email', 'move', known, on, 2, { profile: 'assistant' });
	expect(known.messageMove).toHaveBeenCalledOnce();
	const restricted = client();
	await expect(
		invoke('email', 'move', restricted, on, 2, { allowedFolders: 'INBOX' }),
	).rejects.toThrow('permitted');
	expect(restricted.mailboxCreate).not.toHaveBeenCalled();
});
it('leaves no empty folder behind and accepts one created by a parallel run', async () => {
	const base = {
		...writer(),
		capabilities: new Set(['MOVE']),
		mailboxCreate: vi.fn(async (): Promise<object> => ({ created: true })),
	};
	const on = { createFolder: true };
	await expect(
		invoke('email', 'move', { ...base, list: async () => [], search: async () => [] }, on),
	).rejects.toThrow('do not exist');
	await expect(
		invoke('email', 'move', { ...base, list: async () => [], capabilities: new Set() }, on),
	).rejects.toThrow('UIDPLUS');
	expect(base.mailboxCreate).not.toHaveBeenCalled();

	let created = false;
	const parallel = {
		...base,
		search: writer().search,
		list: async () => (created ? [{ path: 'Archive' }] : []),
		mailboxCreate: async () => {
			created = true;
			throw new Error('Mailbox already exists');
		},
	};
	expect((await invoke('email', 'move', parallel, on))[0].json.folderCreated).toBe(false);
	const refused = {
		...base,
		search: writer().search,
		list: async () => [{ path: 'Archive', flags: new Set(['\\Noselect']) }],
		mailboxCreate: async () => {
			throw new Error('Permission denied');
		},
	};
	await expect(invoke('email', 'move', refused, on)).rejects.toThrow('Permission denied');
	const namespace = {
		...base,
		search: writer().search,
		namespace: { prefix: 'INBOX.' },
		list: async () => [{ path: 'INBOX.Archive' }],
	};
	expect((await invoke('email', 'move', namespace, on))[0].json.folderCreated).toBe(false);
});
it('refuses transfers to disallowed targets and detects missing source UIDs', async () => {
	const c = { ...writer(), list: async () => [{ specialUse: '\\Trash', path: 'Archive' }] };
	await expect(invoke('email', 'move', c, {}, 2, { profile: 'assistant' })).rejects.toThrow(
		'Full Access',
	);
	expect(c.messageCopy).not.toHaveBeenCalled();
	// The server prefix can be left out, and some servers ignore upper and lower case.
	const prefixed = {
		...writer(),
		search: async () => [7],
		namespace: { prefix: 'INBOX.' },
		list: async () => [
			{ specialUse: '\\Trash', path: 'INBOX.Trash', delimiter: '.' },
			{ path: 'INBOX.Shop', delimiter: '.' },
			{ path: 'INBOX.Trashy', delimiter: '.' },
		],
	};
	const assistant = (op: string, targetFolder: string) =>
		invoke('email', op, prefixed, { targetFolder, uids: '7' }, 2, { profile: 'assistant' });
	for (const op of ['move', 'bulkMove', 'copy', 'restore', 'archive'])
		for (const target of ['INBOX.Trash', 'Trash', 'trash', 'inbox.TRASH', 'Trash.Old'])
			await expect(assistant(op, target)).rejects.toThrow('Full Access');
	expect(prefixed.messageCopy).not.toHaveBeenCalled();
	for (const target of ['Shop', 'INBOX.Shop', 'Trashy'])
		expect((await assistant('copy', target))[0].json.target).toBe(target);
	expect((await invoke('email', 'copy', prefixed, { targetFolder: 'Trash' }))[0].json.target).toBe(
		'Trash',
	);
	await expect(invoke('email', 'copy', { search: async () => [] })).rejects.toThrow('do not exist');
	await expect(
		invoke('email', 'archive', { ...writer(), list: async () => [] }, { targetFolder: '' }),
	).rejects.toThrow('special-use');
});
it('checks removal after permanent deletion', async () => {
	expect(
		(await invoke('email', 'delete', writer(), { confirmDelete: true }))[0].json,
	).toMatchObject({ expunged: true, deleted: true });
	await expect(
		invoke('email', 'delete', { ...writer(), search: async () => [7] }, { confirmDelete: true }),
	).rejects.toThrow('remain');
});
it.each(['flag', 'unflag', 'markRead', 'markUnread', 'bulkMarkRead'])(
	'confirms %s with flags from the server',
	async (op) => {
		const flag = op.toLowerCase().includes('flag') ? '\\Flagged' : '\\Seen';
		const add = !['unflag', 'markUnread'].includes(op);
		const c = {
			...writer(),
			messageFlagsAdd: vi.fn(async () => true),
			messageFlagsRemove: vi.fn(async () => true),
			async *fetch() {
				yield { uid: 7, flags: new Set(add ? [flag] : []) };
			},
		};
		const [row] = await invoke('email', op, c, { flag, uids: '7' });
		expect(row.json).toMatchObject({ flag, [add ? 'added' : 'removed']: true });
		expect(add ? c.messageFlagsAdd : c.messageFlagsRemove).toHaveBeenCalledWith([7], [flag], {
			uid: true,
		});
	},
);
