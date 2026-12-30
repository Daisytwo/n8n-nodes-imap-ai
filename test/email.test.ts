import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeHelpers, type IDataObject, type INodeParameters } from 'n8n-workflow';
import { Imap } from '../nodes/Imap/Imap.node';
import { bulkOps, changeOps, emailOps } from '../nodes/Imap/helpers/email';

/** `envelopeId` is what the server makes of the header, or null if it reports none. */
type Mail = { id: string; flags: string[]; header?: string; envelopeId?: string | null };
type Folder = { validity: number; next: number; mails: Map<number, Mail> };
/** A mail server that only knows what the commands below tell it. */
const server = vi.hoisted(() => ({
	folders: {} as Record<string, any>,
	logins: 0,
	commands: [] as string[],
	/** Commands on this folder fail as if the server refused them. */
	refuses: '',
	/** Without UIDPLUS, nobody learns the new UID of a moved message. */
	silent: false,
	/** Folders that exist, although the list does not contain them. */
	hidden: [] as string[],
}));
vi.mock('imapflow', async () => {
	const { EventEmitter } = await import('node:events');
	return {
		ImapFlow: class extends EventEmitter {
			usable = true;
			mailbox: false | { path: string; uidValidity: bigint; flags: Set<string> } = false;
			capabilities = new Set(['MOVE', 'UIDPLUS']);
			async connect() {
				server.logins++;
			}
			get folder(): Folder {
				return server.folders[this.mailbox ? this.mailbox.path : ''];
			}
			async list() {
				return Object.keys(server.folders)
					.filter((path) => !server.hidden.includes(path))
					.map((path) => ({
						path,
						specialUse: { Archive: '\\Archive', Trash: '\\Trash', Drafts: '\\Drafts' }[path],
						flags: new Set(path === 'Parent' ? ['\\Noselect'] : []),
					}));
			}
			async status(path: string) {
				if (path === 'Parent') return false;
				if (!server.folders[path]) throw Object.assign(new Error('Missing'), { code: 'NotFound' });
				return { path, uidNext: server.folders[path].next };
			}
			async mailboxCreate(path: string) {
				const created = !server.folders[path];
				if (created) server.folders[path] = { validity: 9, next: 1, mails: new Map() };
				server.commands.push('create ' + path);
				return { path, created };
			}
			async mailboxOpen(path: string) {
				const folder = server.folders[path];
				if (!folder) throw Object.assign(new Error('Command failed'), { mailboxMissing: true });
				const flags = new Set(['\\Seen', path]);
				return (this.mailbox = { path, uidValidity: BigInt(folder.validity), flags });
			}
			async search({ uid }: any) {
				const all = [...this.folder.mails.keys()];
				return uid ? all.filter((x) => String(uid).split(',').includes(String(x))) : all;
			}
			async *fetch(uids: number[]) {
				for (const uid of uids) if (this.folder.mails.has(uid)) yield this.describe(uid);
			}
			async fetchOne(uid: string) {
				return this.folder.mails.has(Number(uid)) && this.describe(Number(uid));
			}
			describe(uid: number) {
				const { id, flags, header, envelopeId = `<${id}>` } = this.folder.mails.get(uid)!;
				const headers = header ?? `Message-ID: <${id}>\r\n\r\n`;
				return {
					uid,
					flags: new Set(flags),
					size: 100,
					envelope: {
						subject: id,
						messageId: envelopeId ?? undefined,
						from: [{ address: 'max@example.org' }],
					},
					bodyStructure: {
						type: 'multipart/mixed',
						childNodes: [
							{ type: 'text/plain', part: '1' },
							{ type: 'text/calendar', part: '2' },
						],
					},
					headers: Buffer.from(headers),
					source: Buffer.from(`Subject: ${id}\r\nMessage-ID: <${id}>\r\n\r\nText ${id}`),
					bodyParts: new Map([['1', Buffer.from('Text ' + id)]]),
				};
			}
			async download() {
				const lines = ['BEGIN:VCALENDAR', 'METHOD:REQUEST', 'BEGIN:VEVENT', 'UID:meeting'];
				lines.push('DTSTART:20270112T140000Z', 'END:VEVENT', 'END:VCALENDAR', '');
				return { content: Readable.from([Buffer.from(lines.join('\r\n'))]) };
			}
			private write(command: string, uids: number[]) {
				const { path } = this.mailbox as { path: string };
				server.commands.push(`${command} ${path} ${uids.join()}`);
				if (server.refuses === path) throw new Error('Command failed');
			}
			private transfer(uids: number[], target: string, keep: boolean) {
				const from = this.folder;
				const to = server.folders[target];
				if (!to || target === 'Parent') return false;
				// A server confirms the request as well if the messages are already gone.
				const found = uids.filter((uid) => from.mails.has(uid));
				const uidMap = new Map(
					found.map((uid) => {
						to.mails.set(to.next, { ...from.mails.get(uid) });
						if (!keep) from.mails.delete(uid);
						return [uid, to.next++];
					}),
				);
				return server.silent ? {} : { uidMap, uidValidity: BigInt(to.validity) };
			}
			async messageMove(uids: number[], target: string) {
				this.write('move', uids);
				return this.transfer(uids, target, false);
			}
			async messageCopy(uids: number[], target: string) {
				this.write('copy', uids);
				return this.transfer(uids, target, true);
			}
			async messageDelete(uids: number[]) {
				this.write('delete', uids);
				for (const uid of uids) this.folder.mails.delete(uid);
				return true;
			}
			async messageFlagsAdd(uids: number[], flags: string[]) {
				this.write('add', uids);
				for (const uid of uids) this.folder.mails.get(uid)!.flags.push(...flags);
				return true;
			}
			async messageFlagsRemove(uids: number[], flags: string[]) {
				this.write('remove', uids);
				for (const uid of uids) {
					const mail = this.folder.mails.get(uid)!;
					mail.flags = mail.flags.filter((x) => !flags.includes(x));
				}
				return true;
			}
			async append(path: string) {
				server.commands.push('append ' + path);
				const folder = server.folders[path];
				folder.mails.set(folder.next, { id: 'draft', flags: ['\\Draft'] });
				return { uid: folder.next++, uidValidity: BigInt(folder.validity) };
			}
			async logout() {}
			close() {
				this.usable = false;
			}
		},
	};
});

const node = new Imap();
/** Run a saved node with the parameters that n8n resolves for it. */
async function run(
	operation: string,
	params: INodeParameters = {},
	inputs: IDataObject[] = [{}],
	{ tool = false, proceed = false, version = 4, credentials = {}, resource = 'email' } = {},
) {
	const name = 'n8n-nodes-imap-agent.imap' + (tool ? 'Tool' : '');
	const description = { ...node.description, name };
	const parameters = NodeHelpers.getNodeParameters(
		description.properties,
		{ resource, operation, ...params },
		true,
		false,
		{ typeVersion: version },
		description,
	)!;
	const ctx = {
		getNode: () => ({ name: 'Test', type: name, typeVersion: version, parameters }),
		getCredentials: async () => ({
			...{ user: 'u', password: 'p', host: 'h', profile: 'full' },
			...credentials,
		}),
		getTimezone: () => 'Europe/Berlin',
		getInputData: () => inputs.map((json) => ({ json })),
		getNodeParameter: (key: string, i: number, fallback: unknown) => {
			const value = parameters[key];
			const field = /^=\{\{ \$json\.(\w+) \}\}$/.exec(String(value))?.[1];
			return (field ? inputs[i][field] : value) ?? fallback;
		},
		continueOnFail: () => proceed,
		helpers: { prepareBinaryData: async (data: unknown) => ({ data }) },
	};
	const [items] = await node.execute.call(ctx as any);
	return items;
}
/** The message and the explanation of a failure. */
const failure = async (work: Promise<unknown>) => {
	const error: any = await work.then(
		() => undefined,
		(e) => e,
	);
	expect(error).toBeDefined();
	return { message: error.message as string, description: String(error.description), error };
};
const snapshot = () =>
	Object.fromEntries(
		Object.entries(server.folders).map(([path, { mails }]) => [
			path,
			[...mails].map(([uid, { id, flags }]) => [uid, id, ...flags].join(' ')),
		]),
	);

// Two folders in which the same numbers stand for different emails.
const bill = { mailbox: 'Bills', uid: 1, uidValidity: '5', messageId: '<bill1>' };
const other = { ...bill, mailbox: 'Private', messageId: '<private1>' };
beforeEach(() => {
	const folder = (validity: number, ...ids: string[]): Folder => ({
		validity,
		next: ids.length + 1,
		mails: new Map(ids.map((id, i) => [i + 1, { id, flags: ['\\Answered'] }])),
	});
	server.folders = {
		INBOX: folder(1, 'new1', 'new2'),
		Bills: folder(5, 'bill1', 'bill2', 'bill3'),
		Private: folder(5, 'private1', 'private2', 'private3'),
		...{ Done: folder(9), Archive: folder(9), Trash: folder(9), Drafts: folder(9) },
	};
	Object.assign(server, { logins: 0, refuses: '', silent: false, hidden: [] });
	server.commands.length = 0;
});

const target = { targetFolder: 'Done' };
const settings: Record<string, INodeParameters> = {
	...{ move: target, copy: target, restore: target, bulkMove: target },
	...{ archive: {}, trash: {}, markRead: {}, markUnread: {}, flag: {}, unflag: {} },
	...{ bulkMarkRead: {}, delete: { confirmDelete: true }, replyDraft: { draftBody: 'Hi' } },
	get: { options: { markAsRead: true } },
};
const changing = Object.keys(settings);
const uidField = (operation: string) => (bulkOps.includes(operation) ? 'uids' : 'uid');
const byHand = (operation: string, values: INodeParameters = {}): INodeParameters => ({
	emailSource: 'manual',
	mailbox: 'Bills',
	[uidField(operation)]: '1',
	uidValidity: '5',
	...settings[operation],
	...values,
});

describe('the email that a node of version 4 changes', () => {
	it('is covered here for every operation that changes one', () => {
		expect(changing).toEqual(expect.arrayContaining(changeOps));
	});
	it.each(changing)('%s only touches the email of the previous step', async (operation) => {
		const before = snapshot();
		const [item, ...more] = await run(operation, settings[operation], [bill]);
		expect(more).toEqual([]);
		expect(item.pairedItem).toEqual({ item: 0 });
		const after = snapshot();
		expect(after.Private).toEqual(before.Private);
		expect(after.Bills.slice(-2)).toEqual(before.Bills.slice(-2));
		expect(server.commands.filter((x) => !/^(?:\w+ Bills 1|append Drafts)$/.test(x))).toEqual([]);
		expect(server.commands.length).toBeGreaterThan(0);
	});
	it.each(changing)('%s does the same with an email entered by hand', async (operation) => {
		await run(operation, settings[operation], [bill]);
		const [after, commands] = [snapshot(), [...server.commands]];
		server.folders.Bills.mails = new Map([
			[1, { id: 'bill1', flags: ['\\Answered'] }],
			...[...server.folders.Bills.mails].filter(([uid]: any) => uid > 1),
		] as any);
		for (const path of ['Done', 'Archive', 'Trash', 'Drafts'])
			Object.assign(server.folders[path], { next: 1, mails: new Map() });
		server.commands.length = 0;
		await run(operation, byHand(operation));
		expect(snapshot()).toEqual(after);
		expect(server.commands).toEqual(commands);
	});
	it.each(changing.flatMap((x) => ['mailbox', 'uid', 'uidValidity'].map((gap) => [x, gap])))(
		'%s changes nothing if any input item lacks %s',
		async (operation, gap) => {
			const before = snapshot();
			for (const blank of [undefined, null, '', ' ']) {
				const inputs = [bill, { ...bill, uid: 2, messageId: '<bill2>' }, { ...bill, [gap]: blank }];
				const { message, error } = await failure(run(operation, settings[operation], inputs));
				expect(message).toBe(
					`The input item does not name an email completely. Missing: ${gap}. Nothing was changed.`,
				);
				expect(error.context.itemIndex).toBe(2);
			}
			const label = { mailbox: 'Mailbox', uid: 'UID', uidValidity: 'UIDVALIDITY' }[gap];
			const field = gap === 'uid' ? uidField(operation) : gap;
			const { message } = await failure(run(operation, byHand(operation, { [field]: '' })));
			expect(message).toBe(`Missing: ${label}. Nothing was changed.`);
			expect(server.logins).toBe(0);
			expect(snapshot()).toEqual(before);
		},
	);
	it.each(changing)(
		'%s notices the folder of another email although UID and UIDVALIDITY fit',
		async (operation) => {
			const before = snapshot();
			const expression = (name: string) => `={{ $json.${name} }}`;
			const params = byHand(operation, {
				mailbox: 'Private',
				[uidField(operation)]: expression('uid'),
				uidValidity: expression('uidValidity'),
			});
			const { message } = await failure(run(operation, params, [bill]));
			expect(message).toMatch(/belong to the input email in "Bills", but the mailbox is "Private"/);
			// The same numbers from another email than that of the input are a deliberate choice.
			await run(operation, byHand(operation, { mailbox: 'Private' }), [{ subject: 'x' }]);
			expect(snapshot().Bills).toEqual(before.Bills);
		},
	);
	it.each(changing)('%s stops if the UID now belongs to another email', async (operation) => {
		const before = snapshot();
		const attempts: Array<[object, RegExp]> = [
			[{ messageId: '<elsewhere@example.org>' }, /is another email than the chosen one/],
			[{ uidValidity: '6' }, /UIDVALIDITY changed/],
			[{ uid: 9 }, /No message with UID 9 in "Bills"/],
			[{ mailbox: 'Gone' }, /Folder not found: "Gone"/],
			[{ uid: '1:3' }, /UID must be an integer/],
			[{ uidValidity: 'five' }, /UIDVALIDITY must be a number/],
		];
		for (const [change, pattern] of attempts)
			expect(
				(await failure(run(operation, settings[operation], [{ ...bill, ...change }]))).message,
			).toMatch(pattern);
		expect(server.commands).toEqual([]);
		expect(snapshot()).toEqual(before);
	});
	it.each(changing.filter((x) => !bulkOps.includes(x)))(
		'%s notices a wrong folder by hand if the Message-ID is given',
		async (operation) => {
			const before = snapshot();
			// Nothing in the input tells which email was meant.
			const params = byHand(operation, { mailbox: 'Private', messageId: '<bill1>' });
			const { message } = await failure(run(operation, params));
			expect(message).toBe('UID 1 in "Private" is another email than the chosen one.');
			expect(snapshot()).toEqual(before);
			await run(operation, { ...params, mailbox: 'Bills' });
			expect(server.commands.length).toBeGreaterThan(0);
		},
	);
	it.each(changing)(
		'%s by hand notices another account if the input names the same email',
		async (operation) => {
			const before = snapshot();
			// The account has the same folder with the same numbers, but the input knows another ID.
			const elsewhere = { ...bill, messageId: '<elsewhere@example.org>' };
			const { message } = await failure(run(operation, byHand(operation), [elsewhere]));
			expect(message).toBe('UID 1 in "Bills" is another email than the chosen one.');
			expect(server.commands).toEqual([]);
			expect(snapshot()).toEqual(before);
		},
	);
	it('compares the Message-ID of the input only with the same email of a list', async () => {
		const params = byHand('bulkMarkRead', { uids: '2,1,3' });
		const elsewhere = { ...bill, messageId: '<elsewhere@example.org>' };
		const { message } = await failure(run('bulkMarkRead', params, [elsewhere]));
		expect(message).toBe('UID 1 in "Bills" is another email than the chosen one.');
		expect(server.commands).toEqual([]);
		expect(await run('bulkMarkRead', params, [bill])).toHaveLength(3);
	});
	it('prefers an entered Message-ID to the one of the input', async () => {
		const elsewhere = { ...bill, messageId: '<elsewhere@example.org>' };
		const markRead = (messageId: string, input: IDataObject) =>
			run('markRead', byHand('markRead', { messageId }), [input]);
		expect((await markRead('<bill1>', elsewhere))[0].json).toMatchObject(bill);
		await markRead('bill1', bill);
		expect((await failure(markRead('<x>', bill))).message).toMatch(/another email than the chosen/);
		expect(server.commands).toEqual(['add Bills 1', 'add Bills 1']);
	});
	it.each(changing.filter((x) => !bulkOps.includes(x)))(
		'%s by hand does not skip the comparison for empty brackets',
		async (operation) => {
			const before = snapshot();
			const elsewhere = { ...bill, messageId: '<elsewhere@example.org>' };
			for (const messageId of ['<>', ' < > ', '<><>']) {
				const params = byHand(operation, { messageId });
				expect((await failure(run(operation, params, [elsewhere]))).message).toBe(
					'The entered Message-ID is empty, but the input email has one. Nothing was changed.',
				);
				expect((await failure(run(operation, params))).message).toBe(
					'UID 1 in "Bills" is another email than the chosen one.',
				);
			}
			expect(server.commands).toEqual([]);
			expect(snapshot()).toEqual(before);
		},
	);
	it('accepts empty brackets if the email really has them', async () => {
		server.folders.Bills.mails.get(1).id = '';
		const input = { ...bill, messageId: '<>' };
		await run('markRead', {}, [input]);
		await run('markRead', byHand('markRead', { messageId: '<>' }), [input]);
		await run('markRead', byHand('markRead', { messageId: '<>' }));
		expect(server.commands).toHaveLength(3);
		expect((await failure(run('markRead', {}, [bill]))).message).toMatch(/another email/);
		// Some servers leave them out of the envelope.
		server.folders.Bills.mails.get(1).envelopeId = null;
		await run('markRead', {}, [input]);
		expect(server.commands).toHaveLength(4);
	});
	it.each(changing)('%s tells empty brackets from a missing Message-ID', async (operation) => {
		const before = snapshot();
		const input = { ...bill, messageId: '<>' };
		for (const envelopeId of [null, ''])
			for (const header of ['\r\n', 'Message-ID:\r\n\r\n', 'Message-ID: \r\n\t\r\n\r\n']) {
				Object.assign(server.folders.Bills.mails.get(1), { envelopeId, header });
				for (const params of [settings[operation], byHand(operation)])
					expect((await failure(run(operation, params, [input]))).message).toBe(
						'UID 1 in "Bills" is another email than the chosen one.',
					);
			}
		expect(server.commands).toEqual([]);
		expect(snapshot()).toEqual(before);
		await run(operation, settings[operation], [{ ...bill, messageId: '' }]);
		expect(server.commands.length).toBeGreaterThan(0);
	});
	it('compares an entered Message-ID even if it is no text', async () => {
		const byField = byHand('markRead', { messageId: '={{ $json.id }}' });
		await run('markRead', byField, [{ id: ['<bill1>'] }]);
		for (const id of [42, ['<bill1>', '<bill2>'], { id: '<bill1>' }])
			expect((await failure(run('markRead', byField, [{ id }]))).message).toMatch(/another email/);
		expect(server.commands).toHaveLength(1);
	});
	it('recognizes the email of the input however its numbers are written', async () => {
		const messageId = '<elsewhere@example.org>';
		for (const uid of [1, '1', '01', [1]])
			for (const uidValidity of [5, '5', ' 5 ', '05', ['5']])
				for (const id of [messageId, [messageId]]) {
					const input = { ...bill, uid, uidValidity, messageId: id };
					expect((await failure(run('markRead', byHand('markRead'), [input]))).message).toBe(
						'UID 1 in "Bills" is another email than the chosen one.',
					);
				}
		expect(server.commands).toEqual([]);
	});
	it('can choose another email than the input by hand', async () => {
		const markRead = (values: INodeParameters, input: IDataObject = bill) =>
			run('markRead', byHand('markRead', values), [input]);
		await markRead({ uid: '2' });
		await markRead({}, { ...other, uid: 2 });
		// Its numbers are those of the input, so the Message-ID has to tell them apart.
		const [item] = await markRead({ mailbox: 'Private', messageId: other.messageId });
		expect(item.json).toMatchObject(other);
		expect(server.commands).toEqual(['add Bills 2', 'add Bills 1', 'add Private 1']);
	});
	it('notices a wrong folder by hand even if it holds a copy of the same email', async () => {
		server.folders.Private.mails.set(1, { id: 'bill1', flags: [] });
		for (const messageId of ['', bill.messageId]) {
			const params = byHand('delete', { mailbox: 'Private', messageId });
			const { message, description } = await failure(run('delete', params, [bill]));
			expect(message).toMatch(/input email in "Bills", but the mailbox is "Private"/);
			expect(description).toMatch(/enter its Message-ID/);
		}
		expect(server.commands).toEqual([]);
	});
	it('accepts a Message-ID that server and parser report differently', async () => {
		const mail = server.folders.Bills.mails.get(1);
		mail.envelopeId = '<first@example.org>';
		mail.header = 'Message-ID: <first@example.org>\r\nmessage-id:\r\n <second@example.org>\r\n\r\n';
		for (const messageId of ['<second@example.org>', 'first@example.org', '', undefined])
			await run('markRead', {}, [{ ...bill, messageId }]);
		const { message } = await failure(
			run('markRead', {}, [{ ...bill, messageId: 'cond@example' }]),
		);
		expect(message).toMatch(/another email/);
	});
	it('keeps the limits of the credential', async () => {
		const attempt = async (operation: string, credentials: object) =>
			(await failure(run(operation, settings[operation], [bill], { credentials }))).message;
		for (const operation of changing)
			expect(await attempt(operation, { profile: 'readOnly' })).toMatch(/read-only/);
		for (const operation of changing)
			expect(await attempt(operation, { allowedFolders: 'INBOX\nDone' })).toMatch(/permitted/);
		expect(await attempt('trash', { profile: 'assistant' })).toMatch(/Full Access/);
		expect(server.commands).toEqual([]);
	});
});

describe('every combination of input and fields', () => {
	// Both folders use the same numbers. The Message-ID of an email consists of its folder and UID,
	// but one of them has only empty brackets and another one no Message-ID at all.
	const idAt = (mailbox: string, uid: unknown) => (mailbox + uid).replace('Private2', '');
	const nameless = (mailbox: string, uid: unknown) => mailbox + uid === 'Bills2';
	const ids = ['', '<>', '<Bills1>', '<Private1>', '<elsewhere>'];
	const emails = ['Bills', 'Private', ''].flatMap((mailbox) =>
		[1, 2, ''].flatMap((uid) =>
			['5', '6', ''].flatMap((uidValidity) =>
				ids.map((messageId) => ({ mailbox, uid, uidValidity, messageId })),
			),
		),
	);
	type Named = (typeof emails)[number];
	const complete = ({ mailbox, uid, uidValidity }: Named) => !!(mailbox && uid && uidValidity);
	const exists = ({ mailbox, uid, uidValidity, messageId }: Named) =>
		uidValidity === '5' &&
		(!messageId || (messageId === `<${idAt(mailbox, uid)}>` && !nameless(mailbox, uid)));
	const expectChange = async (params: INodeParameters, input: Named, chosen: Named | null) => {
		for (const path of ['Bills', 'Private'])
			server.folders[path].mails = new Map(
				[1, 2].map((n) => [
					n,
					{
						id: idAt(path, n),
						flags: [],
						...(nameless(path, n) ? { envelopeId: null, header: '\r\n' } : {}),
					},
				]),
			);
		server.commands.length = 0;
		await run('markRead', params, [input]).catch(() => undefined);
		const expected = chosen ? [`add ${chosen.mailbox} ${chosen.uid}`] : [];
		expect({ params, input, commands: server.commands }).toEqual({
			params,
			input,
			commands: expected,
		});
	};

	it('changes the email of the input or nothing', async () => {
		for (const input of emails)
			await expectChange({}, input, complete(input) && exists(input) ? input : null);
	});
	it('changes the email of the fields, unless the input knows better', async () => {
		for (const fields of emails.filter(complete))
			for (const input of emails) {
				// Another Message-ID means another email, but empty brackets do not name any.
				const another =
					input.messageId &&
					input.messageId !== fields.messageId &&
					!['', '<>'].includes(fields.messageId);
				const same =
					complete(input) &&
					input.uid === fields.uid &&
					input.uidValidity === fields.uidValidity &&
					!another;
				const fits = !same || (input.mailbox === fields.mailbox && exists(input));
				const chosen = exists(fields) && fits ? fields : null;
				await expectChange({ emailSource: 'manual', ...fields }, input, chosen);
			}
	});
});

describe('the result of a change', () => {
	it('names the email for the next step', async () => {
		let [item] = await run('flag', { flag: '\\Flagged' }, [bill]);
		expect(item.json).toEqual({
			...bill,
			flags: ['\\Answered', '\\Flagged'],
			flag: '\\Flagged',
			added: true,
		});
		const steps: Array<[string, string, number]> = [
			['copy', 'Bills', 1],
			['move', 'Done', 2],
			['markRead', 'Done', 2],
			['archive', 'Archive', 1],
			['bulkMove', 'Done', 3],
			['trash', 'Trash', 1],
			['restore', 'Done', 4],
		];
		for (const [operation, mailbox, uid] of steps) {
			[item] = await run(operation, settings[operation], [item.json]);
			expect([operation, item.json.mailbox, item.json.uid]).toEqual([operation, mailbox, uid]);
			expect(item.json.messageId).toBe('<bill1>');
		}
		expect(item.json).toMatchObject({ moved: true, source: { mailbox: 'Trash', uid: 1 } });
		[item] = await run('delete', settings.delete, [item.json]);
		expect(item.json).toEqual({
			deleted: true,
			status: 'removedFromMailbox',
			messageId: '<bill1>',
			source: { mailbox: 'Done', uid: 4, uidValidity: '9' },
		});
		const { message } = await failure(run('flag', {}, [item.json]));
		expect(message).toMatch(/Missing: mailbox, uid, uidValidity/);
	});
	it.each(changeOps)('has the Message-ID after %s by hand if the input has none', async (op) => {
		const { messageId, ...input } = bill;
		for (const known of [
			{},
			{ messageId: undefined },
			{ messageId: '' },
			{ messageId: { a: 1 } },
		]) {
			const [item] = await run(op, byHand(op), [{ ...input, ...known }]);
			expect(item.json.messageId).toBe(messageId);
			server.folders.Bills.mails.set(1, { id: 'bill1', flags: [] });
		}
		// Without one, the field is missing instead of being empty.
		Object.assign(server.folders.Bills.mails.get(1), { envelopeId: null, header: '\r\n' });
		const [item] = await run(op, byHand(op), [input]);
		expect(item.json).not.toHaveProperty('messageId');
	});
	it('has the Message-ID even if nobody entered it', async () => {
		const [copy] = await run('copy', byHand('copy'));
		expect(copy.json).toMatchObject(bill);
		const items = await run('bulkMove', byHand('bulkMove', { uids: '3,1' }));
		expect(items.map(({ json }) => json.messageId)).toEqual(['<bill3>', '<bill1>']);
	});
	it('names a new draft', async () => {
		for (const operation of ['replyDraft', 'saveDraft']) {
			const [draft] = await run(operation, { draftBody: 'Hi' }, [bill]);
			expect(draft.json).toMatchObject({ mailbox: 'Drafts', uidValidity: '9' });
			const [item] = await run('flag', {}, [draft.json]);
			expect(item.json).toMatchObject({ mailbox: 'Drafts', uid: draft.json.uid });
		}
	});
	it('leaves out a UID that the server does not tell', async () => {
		server.silent = true;
		const [item] = await run('move', target, [bill]);
		expect(item.json).toMatchObject({ mailbox: 'Done', moved: true, status: 'confirmed' });
		expect(item.json).not.toHaveProperty('uid');
		expect((await failure(run('flag', {}, [item.json]))).message).toMatch(/uid, uidValidity/);
		const [copy] = await run('copy', target, [{ ...bill, uid: 2, messageId: '<bill2>' }]);
		expect(copy.json).toMatchObject({ copied: null, status: 'unconfirmed', uid: 2 });
	});
});

describe('bulk operations', () => {
	const mails = [
		{ ...other, uid: 3, messageId: '<private3>' },
		bill,
		{ mailbox: 'INBOX', uid: 2, uidValidity: '1' },
		{ ...bill, uid: 3, messageId: undefined },
		bill,
	];
	it('change the emails of all input items with one request per folder', async () => {
		const items = await run('bulkMove', target, mails);
		expect(server.logins).toBe(1);
		expect(server.commands).toEqual(['move Private 3', 'move Bills 1,3', 'move INBOX 2']);
		expect(items.map(({ pairedItem }) => pairedItem)).toEqual(mails.map((_, item) => ({ item })));
		expect(items.map(({ json }: any) => [json.source.mailbox, json.source.uid, json.uid])).toEqual([
			['Private', 3, 1],
			['Bills', 1, 2],
			['INBOX', 2, 4],
			['Bills', 3, 3],
			['Bills', 1, 2],
		]);
		await run(
			'bulkMarkRead',
			{},
			items.map(({ json }) => json),
		);
		expect(server.commands.at(-1)).toBe('add Done 1,2,4,3');
	});
	it('can use another target for each item', async () => {
		const inputs = mails.slice(1, 4).map((mail, i) => ({ ...mail, to: i ? 'Trash' : 'Done' }));
		const items = await run('bulkMove', { targetFolder: '={{ $json.to }}' }, inputs);
		expect(items.map(({ json }) => json.mailbox)).toEqual(['Done', 'Trash', 'Trash']);
	});
	it.each([
		['is another email', { messageId: '<x>' }, /another email/],
		['is gone', { uid: 8, messageId: undefined }, /No message with UID 8/],
		['is in a renumbered folder', { uidValidity: '2' }, /UIDVALIDITY changed/],
	])('check all folders first and stop if one email %s', async (_name, change, pattern) => {
		const inputs = [bill, { ...mails[2], ...change }];
		expect((await failure(run('bulkMove', target, inputs))).message).toMatch(pattern);
		expect(server.commands).toEqual([]);
		const items = await run('bulkMove', target, inputs, { proceed: true });
		expect(items[0].json.moved).toBe(true);
		expect(items[1].json.error).toMatch(pattern);
		expect(items[1].pairedItem).toEqual({ item: 1 });
	});
	const second = { ...bill, uid: 2, messageId: '<bill2>' };
	const byItem = { targetFolder: '={{ $json.to }}', createFolder: '={{ $json.create }}' };
	const errors = (items: Awaited<ReturnType<typeof run>>) =>
		items.map(({ json }) => String(json.error ?? 'ok'));
	it('never move an email to two folders', async () => {
		const before = snapshot();
		const inputs = [
			{ ...second, to: 'Done' },
			{ ...bill, to: 'Done' },
			{ ...bill, to: 'Done' },
			{ ...bill, to: 'Trash' },
		];
		const { message, description, error } = await failure(run('bulkMove', byItem, inputs));
		expect(message).toBe(
			'The input has two targets for UID 1 in "Bills": "Done" and "Trash". Nothing was changed.',
		);
		expect(description).toMatch(/remove duplicates/);
		expect(error.context.itemIndex).toBe(3);
		expect(snapshot()).toEqual(before);
		// All items of this email fail, because nobody knows which one is right.
		const items = await run('bulkMove', byItem, inputs, { proceed: true });
		expect(errors(items)).toEqual(['ok', message, message, message]);
		expect(server.commands).toEqual(['move Bills 2']);
	});
	it('accept the same target in any spelling, but no contradictory creation of it', async () => {
		const inputs = ['INBOX', 'Inbox', 'inbox'].map((to) => ({ ...bill, to }));
		const items = await run('bulkMove', byItem, inputs);
		expect(items.map(({ json, pairedItem }) => [json.mailbox, json.uid, pairedItem])).toEqual(
			[0, 1, 2].map((item) => ['INBOX', 3, { item }]),
		);
		expect(server.commands).toEqual(['move Bills 1']);
		const create = [true, false].map((x) => ({ ...second, to: 'Done', create: x }));
		expect((await failure(run('bulkMove', byItem, create))).message).toContain(
			'"Done" (created if missing) and "Done". Nothing was changed.',
		);
	});
	it.each([
		['is missing', 'Gone', {}, 'full', /^Folder not found: "Gone"\. Use the exact path/],
		['only holds others', 'Parent', {}, 'full', /^Folder not found: "Parent"/],
		['may not be created', 'Gone', { create: true }, 'assistant', /requires Full Access\.$/],
		['is the source', 'Private', {}, 'full', /different target/],
	])('check all targets first and stop if one %s', async (_name, to, more, profile, pattern) => {
		server.folders.Parent = { validity: 1, next: 1, mails: new Map() };
		const before = snapshot();
		const inputs = [
			{ ...bill, to: 'Done' },
			{ ...other, to, ...more },
		];
		const credentials = { profile };
		const { message, error } = await failure(run('bulkMove', byItem, inputs, { credentials }));
		expect(message).toMatch(pattern);
		expect(error.context.itemIndex).toBe(1);
		expect(snapshot()).toEqual(before);
		const items = await run('bulkMove', byItem, inputs, { credentials, proceed: true });
		expect(errors(items)).toEqual(['ok', expect.stringMatching(pattern)]);
	});
	it('use a target that exists, will be created or is only missing in the list', async () => {
		server.hidden = ['Trash'];
		const inputs = [
			{ ...bill, to: 'Trash' },
			{ ...second, to: 'New', create: true },
			{ ...other, to: 'Done' },
		];
		const items = await run('bulkMove', byItem, inputs);
		expect(items.map(({ json }) => [json.mailbox, json.folderCreated])).toEqual([
			['Trash', undefined],
			['New', true],
			['Done', undefined],
		]);
	});
	it.each([
		['another', { messageId: '<x>' }, 'UID 2 in "Bills" is another email than the chosen one.'],
		['a missing', { uid: 9 }, 'No message with UID 9 in "Bills". Search again.'],
	])('name the item with %s email and can continue with the rest', async (_name, change, text) => {
		const inputs = [bill, { ...second, ...change }, { ...bill, uid: 3, messageId: '<bill3>' }];
		const { message, error } = await failure(run('bulkMarkRead', {}, inputs));
		expect([message, error.context.itemIndex]).toEqual([text, 1]);
		expect(server.commands).toEqual([]);
		const items = await run('bulkMarkRead', {}, inputs, { proceed: true });
		expect(errors(items)).toEqual(['ok', text, 'ok']);
		expect(items.map(({ pairedItem }) => pairedItem)).toEqual([0, 1, 2].map((item) => ({ item })));
		expect(server.commands).toEqual(['add Bills 1,3']);
	});
	it('check the emails of a folder again if others were changed before', async () => {
		// To the server, both paths are the same folder.
		server.folders.Alias = server.folders.Bills;
		const inputs = [
			{ ...bill, to: 'Done' },
			{ ...bill, mailbox: 'Alias', to: 'Trash' },
		];
		expect((await failure(run('bulkMove', byItem, inputs))).message).toBe(
			'No message with UID 1 in "Alias". Search again. 1 of 2 emails were already changed.',
		);
		expect(snapshot().Trash).toEqual([]);
	});
	it('tell how far they got if the server fails in between', async () => {
		server.refuses = 'INBOX';
		const { message } = await failure(run('bulkMove', target, mails.slice(0, 3)));
		expect(message).toBe('The server refused the request. 2 of 3 emails were already changed.');
		const items = await run('bulkMarkRead', {}, [mails[2], { ...bill, uid: 2, messageId: '' }], {
			proceed: true,
		});
		expect(items.map(({ json }) => json.error ?? json.added)).toEqual([
			'The server refused the request.',
			true,
		]);
	});
	it('respect the maximum of the credential', async () => {
		const credentials = { maxResults: 2 };
		// The same email twice counts once.
		await run('bulkMarkRead', {}, [bill, bill, mails[2]], { credentials });
		const { message, description } = await failure(
			run('bulkMarkRead', {}, mails.slice(0, 3), { credentials }),
		);
		expect(message).toMatch(/has 3 emails, but this credential allows 2/);
		expect(description).toMatch(/Loop Over Items/);
		const params = byHand('bulkMarkRead', { uids: '1,2,3' });
		expect((await failure(run('bulkMarkRead', params, [{}], { credentials }))).message).toMatch(
			/Too many UIDs/,
		);
	});
	describe('with UIDs by hand', () => {
		const lists = (...uids: string[]) =>
			uids.map((list, i) => ({ list, to: i ? 'Trash' : 'Done' }));
		const byList = byHand('bulkMove', { uids: '={{ $json.list }}', targetFolder: 'Done' });
		it('check the lists of all items before the first change', async () => {
			const before = snapshot();
			for (const [inputs, credentials, pattern] of [
				[lists('1', '2,3'), { maxResults: 1 }, /^Too many UIDs for this credential$/],
				[lists('1', '2,9'), {}, /^No message with UID 9 in "Bills"\. Search again\.$/],
				[lists('1', '2,x'), {}, /^UID must be an integer/],
				[lists('1', ''), {}, /^Missing: UID\. Nothing was changed\.$/],
			] as const) {
				const attempt = () => run('bulkMove', byList, [...inputs], { credentials });
				const { message, error } = await failure(attempt());
				expect(message).toMatch(pattern);
				expect(error.context.itemIndex).toBe(1);
				expect(snapshot()).toEqual(before);
			}
		});
		it('can continue without the items that name a wrong email', async () => {
			const inputs = lists('1', '2,9', '3');
			const items = await run('bulkMove', byList, inputs, { proceed: true });
			expect(errors(items)).toEqual(['ok', expect.stringMatching(/UID 9/), 'ok']);
			expect(server.commands).toEqual(['move Bills 1,3']);
		});
		it('move an email once, even if several lists contain it', async () => {
			const items = await run('bulkMove', byList, lists('3,1', '2,1'));
			expect(items.map(({ json, pairedItem }: any) => [json.source.uid, pairedItem.item])).toEqual([
				[3, 0],
				[1, 0],
				[2, 1],
				[1, 1],
			]);
			expect(server.commands).toEqual(['move Bills 3,1,2']);
			const params = { ...byList, uids: '1', targetFolder: '={{ $json.to }}' };
			server.folders.Bills.mails.set(1, { id: 'bill1', flags: [] });
			expect((await failure(run('bulkMove', params, lists('1', '1')))).message).toMatch(
				/two targets for UID 1 in "Bills": "Done" and "Trash"/,
			);
		});
		it('leave an email alone if an item that fails names another target', async () => {
			const params = { ...byList, targetFolder: '={{ $json.to }}' };
			const inputs = lists('1', '1,2,3', '9,1');
			const items = await run('bulkMove', params, [...inputs, { list: '2', to: 'Done' }], {
				proceed: true,
				credentials: { maxResults: 2 },
			});
			const twice = (uid: number) =>
				expect.stringContaining(`two targets for UID ${uid} in "Bills"`);
			expect(errors(items)).toEqual([
				twice(1),
				'Too many UIDs for this credential',
				twice(1),
				twice(2),
			]);
			expect(server.commands).toEqual([]);
		});
		it('never send more at once than the credential allows', async () => {
			const credentials = { maxResults: 2 };
			const items = await run('bulkMove', byList, lists('1,2', '3,1'), { credentials });
			expect(server.commands).toEqual(['move Bills 1,2', 'move Bills 3']);
			// The results keep the order of the lists.
			expect(items.map(({ json, pairedItem }: any) => [pairedItem.item, json.messageId])).toEqual([
				[0, '<bill1>'],
				[0, '<bill2>'],
				[1, '<bill3>'],
				[1, '<bill1>'],
			]);
			for (const uid of [1, 2, 3])
				server.folders.Bills.mails.set(uid, { id: 'bill' + uid, flags: [] });
			server.refuses = 'Bills';
			expect(
				(await failure(run('bulkMove', byList, lists('1,2', '3'), { credentials }))).message,
			).toBe('The server refused the request.');
		});
		it('change exactly the emails that were checked', async () => {
			let calls = 0;
			const input = {
				get list() {
					return String(++calls);
				},
			};
			const items = await run('bulkMove', byList, [input]);
			expect(items.map(({ json }) => json.messageId)).toEqual(['<bill1>']);
			expect(calls).toBe(1);
		});
	});
	it('return one item per email for UIDs entered by hand', async () => {
		const items = await run('bulkMove', byHand('bulkMove', { uids: '1, 3' }));
		expect(items.map(({ json, pairedItem }: any) => [json.source.uid, pairedItem])).toEqual([
			[1, { item: 0 }],
			[3, { item: 0 }],
		]);
	});
	it('report a failed connection for every item without repeating it', async () => {
		const [first, ...others] = await run('bulkMarkRead', {}, [bill, mails[2], bill], {
			proceed: true,
			credentials: { host: '' },
		});
		expect(first.json.error).toMatch(/account settings/);
		expect(others.map(({ json }) => json)).toEqual([first.json, first.json]);
	});
});

describe('every combination of input items', () => {
	const sources = ['Bills', 'Private', 'Done', 'Trash'];
	const place = () =>
		Object.fromEntries(
			sources.map((path) => [path, [...server.folders[path].mails.values()].map((x) => x.id)]),
		);
	type Input = IDataObject & { mailbox: string; uid: number; to: string };
	/** Move them and compare the mailbox and the output with what the input asks for. */
	const expectMoves = async (inputs: Input[], proceed: boolean) => {
		for (const [path, id] of [
			['Bills', 'bill'],
			['Private', 'private'],
			['Done', ''],
			['Trash', ''],
		]) {
			const ids = id ? [1, 2].map((n) => id + n) : [];
			server.folders[path] = {
				validity: 5,
				next: ids.length + 1,
				mails: new Map(ids.map((x, i) => [i + 1, { id: x, flags: [] }])),
			};
		}
		const before = place();
		const wrong = (x: Input) =>
			x.uid > 2 || x.messageId === '<x>' || ['Gone', x.mailbox].includes(x.to);
		const clashes = (x: Input) =>
			inputs.some((y) => y.mailbox === x.mailbox && y.uid === x.uid && y.to !== x.to);
		const bad = inputs.map((x) => wrong(x) || clashes(x));
		const items = await run('bulkMove', { targetFolder: '={{ $json.to }}' }, inputs, {
			proceed,
		}).catch(() => undefined);
		const moved = bad.includes(true) && !proceed ? [] : inputs.filter((_, i) => !bad[i]);
		const expected = Object.fromEntries(
			sources.map((path) => {
				const name = (x: Input) => (x.mailbox === 'Bills' ? 'bill' : 'private') + x.uid;
				const left = new Set(moved.filter((x) => x.mailbox === path).map(name));
				const came = new Set(moved.filter((x) => x.to === path).map(name));
				return [path, [...before[path].filter((id) => !left.has(id)), ...came].sort()];
			}),
		);
		const after = place();
		for (const list of Object.values(after)) list.sort();
		expect({ inputs, proceed, after }).toEqual({ inputs, proceed, after: expected });
		expect({
			inputs,
			items: items?.map(({ json, pairedItem }) => [
				pairedItem,
				json.error ? 'error' : json.mailbox,
			]),
		}).toEqual({
			inputs,
			items:
				bad.includes(true) && !proceed
					? undefined
					: inputs.map((x, item) => [{ item }, bad[item] ? 'error' : x.to]),
		});
	};
	const email = (mailbox: string, uid: number, messageId?: string) => ({
		...{ mailbox, uid, uidValidity: '5', messageId },
	});
	const combine = (emails: Array<ReturnType<typeof email>>, targets: string[]): Input[] =>
		emails.flatMap((x) => targets.map((to) => ({ ...x, to })));

	it('moves the right emails of two items or nothing', async () => {
		const inputs = combine(
			[
				email('Bills', 1, '<bill1>'),
				email('Bills', 1, '<x>'),
				email('Bills', 2),
				email('Bills', 9),
				email('Private', 1, '<private1>'),
			],
			['Done', 'Trash', 'Private', 'Gone'],
		);
		for (const first of inputs)
			for (const next of inputs)
				for (const proceed of [false, true]) await expectMoves([first, next], proceed);
	});
	it('moves the right emails of three items or nothing', async () => {
		const inputs = combine(
			[email('Bills', 1), email('Bills', 2, '<bill2>'), email('Private', 1, '<private1>')],
			['Done', 'Trash', 'Gone'],
		);
		for (const first of inputs)
			for (const next of inputs)
				for (const last of inputs)
					for (const proceed of [false, true]) await expectMoves([first, next, last], proceed);
	});
});

describe('single operations with several input items', () => {
	it('tell how many emails were already changed when they stop', async () => {
		const inputs = [bill, { ...bill, uid: 2, messageId: '<x>' }, { ...bill, uid: 3 }];
		for (const operation of changeOps.filter((x) => !bulkOps.includes(x))) {
			const { message, error } = await failure(run(operation, settings[operation], inputs));
			expect(message).toBe(
				'UID 2 in "Bills" is another email than the chosen one. 1 of 3 emails were already changed.',
			);
			expect(error.context.itemIndex).toBe(1);
			server.folders.Bills.mails.set(1, { id: 'bill1', flags: [] });
		}
		const [first, wrong] = await run('move', target, inputs, { proceed: true });
		expect(first.json.moved).toBe(true);
		expect(wrong.json.error).toBe('UID 2 in "Bills" is another email than the chosen one.');
		// Reading and drafts change none of these emails.
		for (const operation of ['get', 'replyDraft']) {
			server.folders.Bills.mails.set(1, { id: 'bill1', flags: [] });
			const { message } = await failure(run(operation, settings[operation], inputs));
			expect(message).toBe('UID 2 in "Bills" is another email than the chosen one.');
		}
	});
	it('continue after an incomplete item if the node may', async () => {
		const inputs = [bill, { uid: 2 }, { ...bill, uid: 3, messageId: '' }];
		const items = await run('move', target, inputs, { proceed: true });
		expect(items.map(({ json }) => json.moved ?? json.error)).toEqual([
			true,
			expect.stringMatching(/Missing: mailbox, uidValidity/),
			true,
		]);
	});
	it('do nothing without input', async () => {
		expect(await run('bulkMove', target, [])).toEqual([]);
		expect(server.logins).toBe(0);
	});
});

describe('reading an email', () => {
	const reading: Array<[string, string]> = emailOps
		.filter((x) => !changing.includes(x) || x === 'get')
		.map((x) => [
			x,
			x === 'get' || x === 'getThread'
				? 'email'
				: /download|list/.test(x)
					? 'download'
					: 'calendar',
		]);
	it.each(reading)('%s follows the previous step as well', async (operation, resource) => {
		for (const [change, pattern] of [
			[{ uidValidity: '' }, /Missing: uidValidity\.$/],
			[{ messageId: '<x>' }, /another email/],
			[{ uidValidity: '3' }, /UIDVALIDITY changed/],
		] as const)
			expect(
				(await failure(run(operation, {}, [{ ...bill, ...change }], { resource }))).message,
			).toMatch(pattern);
	});
	it('needs UIDVALIDITY by hand only to mark the email as read', async () => {
		const params = byHand('get', { uidValidity: '', options: {} });
		expect((await run('get', params))[0].json).toMatchObject({
			mailbox: 'Bills',
			textPlain: 'Text bill1',
		});
		const marking = { ...params, options: { markAsRead: true } };
		expect((await failure(run('get', marking))).message).toMatch(/Missing: UIDVALIDITY/);
		expect((await failure(run('get', { ...params, uid: '' }))).message).toBe('Missing: UID.');
		expect(server.commands).toEqual([]);
	});

	type Case = [operation: string, resource: string, output: string];
	const outputs = ['preview', 'details', 'text', 'full', 'raw'];
	it.each([
		...['search', 'getLatest', 'getThread', 'get'].flatMap((x) =>
			outputs.map((output): Case => [x, 'email', output]),
		),
		...reading.filter(([, resource]) => resource !== 'email').map((x): Case => [...x, '']),
	])('%s %s %s lets the next step notice another account', async (operation, resource, output) => {
		const params: INodeParameters = output ? { output, mailbox: 'Bills' } : {};
		const items = await run(operation, params, [bill], { resource });
		expect(items.length).toBeGreaterThan(0);
		// It can have the same folder with the same numbers.
		server.folders.Bills = server.folders.Private;
		for (const { json } of items)
			expect((await failure(run('move', target, [json]))).message).toBe(
				`UID ${json.uid} in "Bills" is another email than the chosen one.`,
			);
		expect(server.commands).toEqual([]);
	});
	it('returns the same preview as before up to version 3', async () => {
		const params = { mailbox: 'Bills', options: { format: 'compact' } };
		for (const version of [2, 3]) {
			const [{ json }] = await run('search', params, [{}], { version });
			expect(json).toMatchObject({ mailbox: 'Bills', preview: 'Text bill3' });
			expect(json).not.toHaveProperty('messageId');
		}
	});
});

describe('the tool of an AI agent', () => {
	it('has no previous step and needs all three details for a change', async () => {
		const params = { mailbox: 'Bills', uid: '1', ...target };
		expect((await failure(run('move', params, [bill], { tool: true }))).message).toMatch(
			/^Missing: UIDVALIDITY/,
		);
		const [item] = await run('move', { ...params, uidValidity: '5' }, [{}], { tool: true });
		expect(item.json.moved).toBe(true);
	});
});

describe('the lists of the form', () => {
	const { loadOptions } = node.methods;
	const load = (name: keyof typeof loadOptions, allowedFolders: string, mailbox?: string) =>
		loadOptions[name].call({
			getNode: () => ({ parameters: {} }),
			getCredentials: async () => ({ user: 'u', password: 'p', host: 'h', allowedFolders }),
			getCurrentNodeParameter: () => mailbox,
		} as any);
	const flags = async (allowedFolders: string, mailbox?: string) =>
		(await load('flags', allowedFolders, mailbox)).map(({ value }) => value).slice(2);

	it('contain every value that is allowed without a choice', async () => {
		// n8n marks a field as wrong if its value is not in the list.
		const optional = node.description.properties.filter(
			({ typeOptions, required }) => typeOptions?.loadOptionsMethod && !required,
		);
		expect(optional.flatMap((x) => x.displayOptions!.show!.operation).sort()).toEqual(
			['archive', 'replyDraft', 'saveDraft', 'trash'].sort(),
		);
		const folders = await load('foldersOrAutomatic', 'Bills');
		expect(folders).toEqual([
			{ name: 'Automatic', value: '' },
			{ name: 'Bills', value: 'Bills' },
		]);
		for (const { typeOptions, default: value, placeholder } of optional) {
			expect(typeOptions!.loadOptionsMethod).toBe('foldersOrAutomatic');
			expect(folders[0]).toEqual({ name: placeholder, value });
		}
	});
	it('of flags comes from a permitted folder if the previous step decides', async () => {
		expect(await flags('')).toEqual(['INBOX']);
		expect(await flags('Bills\nINBOX')).toEqual(['INBOX']);
		expect(await flags('Bills\nPrivate')).toEqual(['Bills']);
	});
	it('of flags comes from the mailbox that was chosen', async () => {
		expect(await flags('Bills\nPrivate', 'Private')).toEqual(['Private']);
		expect((await failure(flags('Bills', 'Private'))).message).toMatch(/permitted/);
	});
});
