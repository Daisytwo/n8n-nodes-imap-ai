import { describe, expect, it } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import { route } from '../nodes/Imap/Imap.node';
import { cleanText } from '../nodes/Imap/actions/email';
import { explain } from '../nodes/Imap/helpers/errors';
import { matching, parts } from '../nodes/Imap/helpers/parts';
import { policy } from '../nodes/Imap/helpers/policy';

type Mail = { id: string; refs?: string[]; body?: string; structure?: object; arrived?: number };
type Mails = Record<string, Record<number, Mail>>;
const refused = (extra: object) => Object.assign(new Error('Command failed'), extra);

/** A small mail server. `vanish` lists UIDs that disappear after the search. */
function server(mails: Mails, vanish: number[] = []) {
	const raw = ({ id, refs = [], body }: Mail) =>
		Buffer.from(
			[
				'From: Max <max@example.org>',
				`Subject: ${id}`,
				'Date: Tue, 15 Dec 2026 18:00:00 +0000',
				`Message-ID: <${id}>`,
				...(refs.length ? ['References: ' + refs.map((x) => `<${x}>`).join(' ')] : []),
				body ?? 'Content-Type: text/plain\r\n\r\nText ' + id,
			].join('\r\n'),
		);
	const client = {
		searches: [] as string[],
		mailbox: false as false | { path: string; uidValidity: bigint },
		capabilities: new Set(['MOVE']),
		async list() {
			return Object.keys(mails).map((path) => ({
				path,
				flags: new Set(),
				specialUse: { Sent: '\\Sent', Trash: '\\Trash' }[path],
			}));
		},
		async mailboxOpen(path: string) {
			if (!mails[path]) throw refused({ mailboxMissing: true, responseText: 'secret' });
			return (client.mailbox = { path, uidValidity: 7n });
		},
		get box() {
			return mails[client.mailbox ? client.mailbox.path : ''] ?? {};
		},
		async search(query: any) {
			client.searches.push(client.mailbox && client.mailbox.path);
			const wanted: any[] = query.or ?? [query];
			const matchesOne = (uid: string, { id, refs = [] }: Mail) =>
				wanted.some(
					(x) =>
						x.all ||
						x.uid === uid ||
						(x.header?.['Message-ID'] ?? x.header?.References) === `<${id}>` ||
						refs.some((ref) => x.header?.References === `<${ref}>`),
				);
			return Object.entries(client.box)
				.filter(([uid, mail]) => matchesOne(uid, mail))
				.map(([uid]) => Number(uid));
		},
		async fetchOne(uid: string) {
			const mail = client.box[Number(uid)];
			return mail ? { uid: Number(uid), headers: raw(mail) } : false;
		},
		async *fetch(uids: number[], query: any) {
			for (const uid of uids) {
				const mail = client.box[uid];
				if (!mail || vanish.includes(uid)) continue;
				yield {
					uid,
					size: raw(mail).length,
					flags: new Set(),
					envelope: { subject: mail.id, from: [{ address: 'max@example.org' }] },
					internalDate: new Date((mail.arrived ?? uid) * 1000),
					bodyStructure: mail.structure ?? { type: 'text/plain' },
					source: query.source ? raw(mail) : undefined,
					headers: query.headers ? raw(mail) : undefined,
					bodyParts: new Map([['1', Buffer.from('Text ' + mail.id)]]),
				};
			}
		},
		async messageMove() {
			return false;
		},
	};
	return client;
}
async function run(
	client: object,
	operation: string,
	params: Record<string, unknown> = {},
	typeVersion = 3,
	profile: Record<string, unknown> = {},
) {
	const values: Record<string, unknown> = {
		resource: 'email',
		operation,
		mailbox: 'INBOX',
		uid: 1,
		...params,
	};
	const ctx = {
		getNode: () => ({ name: 'Test', typeVersion }),
		getNodeParameter: (name: string, _i: number, def: unknown) => values[name] ?? def,
	} as unknown as IExecuteFunctions;
	const permissions = policy({ profile: 'full', ...profile });
	const items = await route(ctx, { client: client as any, permissions }, 0);
	return items.map(({ json }) => json as Record<string, any>);
}
const inbox = (...ids: string[]) => ({
	INBOX: Object.fromEntries(ids.map((id, i) => [i + 1, { id }])),
});

describe('messages that disappear', () => {
	it.each([{}, { includeBody: true }, { format: 'compact' }])(
		'are left out of a search with %j',
		async (options) => {
			const result = await run(server(inbox('a', 'b', 'c'), [2]), 'search', { options });
			expect(result.map(({ uid }) => uid)).toEqual([3, 1]);
		},
	);
	it('are reported by name when they were asked for', async () => {
		for (const operation of ['get', 'getThread'])
			await expect(run(server(inbox('a')), operation, { uid: 9 })).rejects.toThrow(
				'No message with UID 9 in "INBOX"',
			);
	});
});

describe('threads', () => {
	const mails: Mails = {
		INBOX: {
			1: { id: 'question' },
			2: { id: 'other' },
			5: { id: 'thanks', refs: ['question', 'answer'] },
		},
		Sent: {
			1: { id: 'news' },
			3: { id: 'answer', refs: ['question'], arrived: 4 },
			5: { id: 'x' },
		},
	};
	const thread = async (options: object, version = 3, profile = {}) =>
		(await run(server(mails), 'getThread', { uid: 5, options }, version, profile)).map(
			({ mailbox, subject }) => `${mailbox}: ${subject}`,
		);
	const own = ['INBOX: thanks', 'INBOX: question'];
	it('include your own replies from the sent folder', async () => {
		const all = ['INBOX: thanks', 'Sent: answer', 'INBOX: question'];
		expect(await thread({})).toEqual(all);
		expect(await thread({ includeSent: true }, 2)).toEqual(all);
	});
	it('stay in one folder if wanted, in older nodes and without access', async () => {
		expect(await thread({ includeSent: false })).toEqual(own);
		expect(await thread({}, 2)).toEqual(own);
		expect(await thread({}, 3, { allowedFolders: 'INBOX' })).toEqual(own);
	});
	it('never take the UID for a message of another folder', async () => {
		const alone = server({ INBOX: { 5: { id: '' } }, Sent: { 5: { id: 'x' } } });
		const result = await run(alone, 'getThread', { uid: 5 });
		expect(result.map(({ mailbox }) => mailbox)).toEqual(['INBOX']);
	});
});

describe('embedded images', () => {
	const image = (disposition?: string, id = '<a>') => ({
		type: 'image/png',
		part: '2',
		id,
		disposition,
		parameters: { name: 'logo.png' },
	});
	const related = (child: object) => ({
		type: 'multipart/related',
		childNodes: [{ type: 'text/html', part: '1' }, child],
	});
	const list = (structure: object) => parts(structure as any);
	it('are told apart from real attachments', () => {
		const marked = (structure: object) => !!list(structure)[0].embedded;
		expect(marked(related(image('inline')))).toBe(true);
		expect(marked(related(image()))).toBe(true);
		expect(marked(related(image('attachment')))).toBe(false);
		expect(marked(related(image('inline', '')))).toBe(false);
		expect(marked(related({ ...image('inline'), type: 'application/pdf' }))).toBe(false);
		expect(marked({ ...related(image('inline')), type: 'multipart/mixed' })).toBe(false);
	});
	it('do not count as attachments in new nodes', async () => {
		const pdf = { type: 'application/pdf', part: '2', disposition: 'attachment' };
		const mails = {
			INBOX: {
				1: { id: 'logo', structure: related(image('inline')) },
				2: { id: 'file', structure: related(pdf) },
			},
		};
		const found = async (searchFilters: object, version = 3) =>
			(await run(server(mails), 'search', { searchFilters }, version)).map((x) => x.subject);
		expect(await found({ hasAttachment: true })).toEqual(['file']);
		expect(await found({ mimeType: 'image/*' })).toEqual([]);
		expect(await found({ hasAttachment: true, ignoreEmbedded: false })).toEqual(['file', 'logo']);
		expect(await found({ hasAttachment: true }, 2)).toEqual(['file', 'logo']);
		const options = { format: 'compact' };
		const flags = async (version: number, searchFilters = {}) =>
			(await run(server(mails), 'search', { options, searchFilters }, version)).map(
				(x) => x.hasAttachments,
			);
		expect(await flags(3)).toEqual([true, false]);
		expect(await flags(2)).toEqual([true, true]);
		// The option of the search also applies to its output.
		expect(await flags(3, { hasAttachment: true, ignoreEmbedded: false })).toEqual([true, true]);
		expect(await flags(2, { ignoreEmbedded: true })).toEqual([true, false]);
	});
});

describe('files without a name', () => {
	const leaf = (type: string, part: string, more: object = {}) => ({ type, part, ...more });
	const multi = (kind: string, ...childNodes: object[]) => ({
		type: 'multipart/' + kind,
		childNodes,
	});
	const text = leaf('text/plain', '1');
	const numbers = (structure: object, every = false) =>
		parts(structure as any, every).map(({ part }) => part);
	it.each(['application/pdf', 'APPLICATION/PDF', 'application/zip', 'image/tiff', 'audio/wav'])(
		'%s counts as an attachment',
		(type) => {
			for (const disposition of [undefined, 'inline', 'INLINE', 'attachment', 'attachement'])
				expect(numbers(multi('mixed', text, leaf(type, '2', { disposition })))).toEqual(['2']);
			// The message can also consist of the file alone.
			expect(parts({ type } as any)).toMatchObject([{ part: '1', filename: '' }]);
		},
	);
	it('is a PDF everywhere, but nothing else that belongs to the text or the message', () => {
		const signatures = ['pgp-signature', 'pkcs7-signature', 'x-pkcs7-signature'];
		for (const kind of ['alternative', 'related', 'signed', 'encrypted', 'report', 'mixed']) {
			const inside = (type: string) => numbers(multi(kind, text, leaf(type, '2')));
			expect(inside('application/pdf')).toEqual(['2']);
			for (const type of signatures) expect(inside('application/' + type)).toEqual([]);
			const expected = ['signed', 'mixed'].includes(kind) ? ['2'] : [];
			for (const type of ['application/octet-stream', 'image/png'])
				expect(inside(type)).toEqual(expected);
		}
		const logo = leaf('image/png', '2', { id: '<logo>' });
		const others = [
			logo,
			{ ...logo, disposition: 'inline' },
			leaf('text/enriched', '2'),
			leaf('text/x-amp-html', '2'),
			leaf('message/delivery-status', '2'),
			leaf('message/disposition-notification', '2'),
			multi('mixed'),
		];
		for (const part of others) expect(numbers(multi('mixed', text, part))).toEqual([]);
		expect(numbers({ type: 'text/plain' })).toEqual([]);
		expect(numbers(multi('related', text, logo))).toEqual([]);
	});
	it('never renumbers the files with a name', () => {
		const named = leaf('application/pdf', '4', { parameters: { name: 'a.pdf' } });
		const event = leaf('text/calendar', '5');
		const all = multi('mixed', text, leaf('application/pdf', '2'), leaf('image/png', '3'));
		all.childNodes.push(named, event);
		expect(numbers(all)).toEqual(['4', '5', '2', '3']);
	});
	it('can be chosen by every number that Get lists', () => {
		const logo = leaf('image/png', '1.2', { id: '<logo>' });
		const all = multi(
			'mixed',
			multi('related', leaf('text/html', '1.1'), logo),
			leaf('message/delivery-status', '2'),
			leaf('text/rfc822-headers', '3'),
			leaf('text/plain', '4', { disposition: 'attachement' }),
			{ type: 'message/rfc822', part: '5', childNodes: [text, leaf('application/pdf', '5.2')] },
		);
		expect(numbers(all)).toEqual(['5']);
		expect(numbers(all, true)).toEqual(['5', '1.2', '3', '4', '5.2']);
		expect(parts(all as any, true)[1]).toMatchObject({ embedded: true });
	});
	it('are found by a search for files, but not by a name', async () => {
		const pdf = leaf('application/pdf', '2', { disposition: 'inline' });
		const mails = {
			INBOX: {
				1: { id: 'file', structure: multi('mixed', text, pdf) },
				2: {
					id: 'logo',
					structure: multi('related', text, leaf('image/png', '2', { id: '<logo>' })),
				},
			},
		};
		for (const version of [1, 2, 3]) {
			const found = async (searchFilters: object, options = {}) =>
				(await run(server(mails), 'search', { searchFilters, options }, version)).map(
					({ subject, hasAttachments }) => [subject, hasAttachments],
				);
			expect(await found({ hasAttachment: true })).toEqual([['file', undefined]]);
			expect(await found({ mimeType: 'application/pdf' })).toEqual([['file', undefined]]);
			expect(await found({ mimeType: 'image/*' })).toEqual([]);
			expect(await found({ filename: 'pdf' })).toEqual([]);
			expect(await found({}, { format: 'compact' })).toEqual([
				['logo', false],
				['file', true],
			]);
		}
	});
});

describe('attachment filters', () => {
	const file = (part: string, filename: string, contentType = 'application/pdf') => ({
		part,
		filename,
		contentType,
		inline: false,
	});
	const files = [file('2', 'März.pdf'), file('3', 'b.PNG', 'image/png'), file('10', 'c.pdf')];
	const numbers = (filter: object) => matching(files, filter).map(({ part }) => part);
	it('accept wildcards, spaces and composed letters', () => {
		for (const mimeType of ['', ' ', '*', '*/*', ' */* '])
			expect(numbers({ mimeType })).toHaveLength(3);
		expect(numbers({ mimeType: 'Application/PDF ' })).toEqual(['2', '10']);
		expect(numbers({ mimeType: ' image/* ' })).toEqual(['3']);
		expect(numbers({ filename: 'ma\u0308rz' })).toEqual(['2']);
	});
	it('select parts by their number', () => {
		expect(numbers({ part: '2, 10' })).toEqual(['2', '10']);
		expect(numbers({ part: 3 })).toEqual(['3']);
		expect(numbers({ part: '1' })).toEqual([]);
		expect(numbers({ part: ' ' })).toHaveLength(3);
	});
	it('reach files inside a forwarded message by their number', () => {
		const forwarded = {
			type: 'message/rfc822',
			part: '2',
			childNodes: [{ type: 'application/pdf', part: '2.2', parameters: { name: 'a.pdf' } }],
		};
		const all = { type: 'multipart/mixed', childNodes: [forwarded] };
		expect(parts(all as any).map(({ part }) => part)).toEqual(['2']);
		expect(parts(all as any, true).map(({ part }) => part)).toEqual(['2', '2.2']);
	});
});

describe('output', () => {
	it('returns headers in the same text form with and without the body', async () => {
		const headers = async (options: object, version = 3) => {
			const all = { includeHeaders: true, ...options };
			return (await run(server(inbox('a')), 'search', { options: all }, version))[0].headers;
		};
		const expected = {
			from: 'Max <max@example.org>',
			subject: 'a',
			date: 'Tue, 15 Dec 2026 18:00:00 +0000',
			'message-id': '<a>',
			'content-type': 'text/plain',
		};
		expect(await headers({})).toEqual(expected);
		expect(await headers({ includeBody: true })).toEqual(expected);
		expect((await headers({}, 2)).from).toHaveProperty('value');
		expect(typeof (await headers({ includeBody: true }, 2)).from).toBe('string');
	});
	it('keeps the HTML of a shortened message without any text', async () => {
		const body = 'Content-Type: text/html\r\n\r\n<img src="https://x.example/a.png">';
		const get = async (options: object) =>
			(await run(server({ INBOX: { 1: { id: 'a', body } } }), 'get', { options }))[0];
		const options = { textLinks: 'none', maxTextLength: 100 };
		expect((await get(options)).textHtml).toContain('<img');
		expect(await get({ ...options, stripHtml: true })).not.toHaveProperty('textHtml');
		expect(await get({ maxTextLength: 100 })).not.toHaveProperty('textHtml');
	});
	it('never cuts an emoji in half', () => {
		expect(cleanText('ab😀cd', { maxTextLength: 3 })).toBe('ab');
		expect(cleanText('ab😀cd', { maxTextLength: 4 })).toBe('ab😀');
		expect(cleanText('ab😀', { maxTextLength: 4 })).toBe('ab😀');
	});
});

describe('folders', () => {
	it('treats the inbox as one folder in every spelling', async () => {
		const client = server(inbox('a', 'b'));
		const options = { otherFolders: 'inbox\nInbox' };
		expect(await run(client, 'count', { options })).toEqual([{ count: 2, folders: ['INBOX'] }]);
		expect(client.searches).toEqual(['INBOX']);
		for (const allowedFolders of ['Inbox', 'inbox\nSales'])
			for (const mailbox of ['INBOX', 'inbox'])
				expect(await run(server(inbox('a')), 'search', { mailbox }, 3, { allowedFolders })).toEqual(
					[expect.objectContaining({ mailbox: 'INBOX' })],
				);
		await expect(
			run(client, 'search', { mailbox: 'sales' }, 3, { allowedFolders: 'Sales' }),
		).rejects.toThrow('permitted');
	});
	it('names a missing folder', async () => {
		const client = server(inbox('a'));
		const missing = 'Folder not found: "Rechnungen". Use the exact path returned by List.';
		await expect(run(client, 'search', { mailbox: 'Rechnungen' })).rejects.toThrow(missing);
		await expect(run(client, 'move', { targetFolder: 'Rechnungen' })).rejects.toThrow(missing);
	});
	it('explains refusals', () => {
		const text = (extra: object, folder?: string) => explain(refused(extra), folder).message;
		expect(text({ serverResponseCode: 'TRYCREATE' }, 'X')).toContain('Folder not found: "X"');
		expect(text({ code: 'NotFound' }, 'X')).toContain('Folder not found: "X"');
		expect(text({ serverResponseCode: 'OVERQUOTA', responseText: 'Quota exceeded' })).toBe(
			'The mailbox is full. Its answer: Quota exceeded',
		);
		expect(text({ responseText: 'No.' })).toBe('The server refused the request. Its answer: No.');
		expect(text({})).toBe('The server refused the request.');
		const other = new Error('Something else');
		expect(explain(other, 'X')).toBe(other);
	});
	it('archives to All Mail in Gmail only', async () => {
		const client = (gmail: boolean, path = '[Gmail]/Alle Nachrichten') => ({
			...server(inbox('a')),
			capabilities: new Set(gmail ? ['MOVE', 'X-GM-EXT-1'] : ['MOVE']),
			list: async () => [{ path, specialUse: '\\All', flags: new Set() }],
			search: async () => (client.moved ? [] : [1]),
			messageMove: async () => ((client.moved = true), { uidMap: new Map([[1, 9]]) }),
		});
		client.moved = false;
		await expect(run(client(false), 'archive')).rejects.toThrow('special-use');
		expect((await run(client(true), 'archive'))[0]).toMatchObject({
			target: '[Gmail]/Alle Nachrichten',
			moved: true,
		});
	});
});
