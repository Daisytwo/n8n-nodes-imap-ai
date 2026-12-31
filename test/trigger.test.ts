import { afterEach, describe, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import { NodeHelpers } from 'n8n-workflow';
import { ImapTrigger } from '../nodes/Imap/ImapTrigger.node';

type Mail = {
	raw?: string;
	flags?: string[] | null;
	size?: number;
	structure?: object;
	/** What the server cannot deliver. */
	broken?: 'envelope' | 'headers' | 'body';
	/** Moved away as soon as its body is requested. */
	fleeting?: boolean;
	subject?: string;
};
const server = vi.hoisted(() => ({
	mails: new Map<number, any>(),
	connect: undefined as undefined | (() => void),
	opened: [] as string[],
	options: [] as any[],
	requests: [] as string[],
	clients: [] as any[],
	/** Like some servers, only report new mail after another command. */
	lazy: false,
	/** Login and search work, but no message can be read. */
	down: false,
	/** Whether the evaluation of these bytes fails in n8n. */
	unparsable: (_raw: string) => false,
}));
vi.mock('../nodes/Imap/helpers/message', async (original) => {
	const real = await original<typeof import('../nodes/Imap/helpers/message')>();
	return {
		...real,
		parseMessage: async (...args: Parameters<typeof real.parseMessage>) => {
			if (server.unparsable(String(args[0]))) throw new RangeError('private parser message');
			return real.parseMessage(...args);
		},
	};
});
vi.mock('../nodes/Imap/helpers/headerInfo', async (original) => {
	const real = await original<typeof import('../nodes/Imap/helpers/headerInfo')>();
	return {
		...real,
		headerInfo: async (...args: Parameters<typeof real.headerInfo>) => {
			if (args[0] && real.wantsHeaderInfo(args[1]) && server.unparsable(String(args[0])))
				throw new RangeError('private header message');
			return real.headerInfo(...args);
		},
	};
});
vi.mock('imapflow', async () => {
	const { EventEmitter } = await import('node:events');
	const failure = () =>
		Object.assign(new Error('Command failed'), { responseText: 'private server reply' });
	return {
		ImapFlow: class extends EventEmitter {
			usable = true;
			visible: number[] = [];
			constructor(options: unknown) {
				super();
				server.options.push(options);
				server.clients.push(this);
			}
			get mailbox() {
				const uidNext = Math.max(0, ...server.mails.keys()) + 1;
				return { uidValidity: 7n, uidNext, exists: server.mails.size, path: 'INBOX' };
			}
			async connect() {
				server.connect?.();
			}
			async mailboxOpen(path: string) {
				server.opened.push(path);
				if (path === 'Missing') throw Object.assign(failure(), { mailboxMissing: true });
				if (path === 'Denied') throw failure();
				this.visible = [...server.mails.keys()];
				return this.mailbox;
			}
			async noop() {
				this.visible = [...server.mails.keys()];
			}
			async search({ uid }: any = {}) {
				const found = server.lazy ? this.visible : [...server.mails.keys()];
				return uid && !uid.includes(':') ? found.filter((x) => String(x) === uid) : found;
			}
			async *fetch(ids: number[], query: any) {
				const kind = query.headers ? 'headers' : query.envelope ? 'envelope' : 'flags';
				server.requests.push(kind + ' ' + ids.join());
				for (const uid of ids) {
					const mail = server.mails.get(uid);
					if (!mail) continue;
					if (mail.broken === kind || server.down) throw failure();
					yield {
						uid,
						flags: mail.flags === null ? undefined : new Set(mail.flags),
						size: mail.size ?? mail.raw.length,
						envelope: {
							subject: mail.subject ?? 'Mail ' + uid,
							from: [{ address: 'a@example.org' }],
						},
						bodyStructure: query.bodyStructure ? mail.structure : undefined,
						headers: query.headers ? Buffer.from(mail.raw.split('\r\n\r\n')[0]) : undefined,
					};
				}
			}
			async fetchOne(range: string, { source, flags }: any, { uid: byUid }: any = {}) {
				const all = [...server.mails.keys()];
				const uid = byUid ? Number(range) : all[Number(range) - 1];
				const mail = server.mails.get(uid);
				if (!mail) return false;
				server.requests.push((source ? 'start ' : 'number ') + uid);
				if (source && (mail.broken || server.down)) throw failure();
				if (flags) {
					server.requests.push('flags ' + uid);
					if (mail.flags === null) throw failure();
					return { uid, flags: new Set(mail.flags) };
				}
				return { uid, seq: all.indexOf(uid) + 1, source: source && Buffer.from(mail.raw) };
			}
			async download(id: string) {
				const uid = Number(id);
				server.requests.push('body ' + uid);
				const mail = server.mails.get(uid);
				if (mail?.fleeting) server.mails.delete(uid);
				if (!server.mails.has(uid)) return {};
				if (mail.broken === 'body' || server.down) throw failure();
				return { content: Readable.from([Buffer.from(mail.raw)]) };
			}
			async logout() {
				this.close();
			}
			close() {
				this.usable = false;
				this.emit('close');
			}
		},
	};
});
const raw = (n: number) =>
	[
		'Authentication-Results: mx.example; dmarc=pass',
		'From: Alice <a@example.org>',
		'To: Bob <b@example.org>',
		'Subject: Mail ' + n,
		'Date: Tue, 15 Dec 2026 18:00:00 +0000',
		'Content-Type: multipart/mixed; boundary="b"',
		'',
		'--b\r\nContent-Type: text/plain\r\n\r\nText ' + n + '\r\n--b--',
	].join('\r\n');
const arrive = (uid: number, mail: Mail = {}) => server.mails.set(uid, { raw: raw(uid), ...mail });
const key = (event = 'new', folder = 'INBOX') => `[null,"${folder}","${event}"]`;
const after = (last: number, name = key(), more = {}) => ({
	[name]: { validity: '7', last, ...more },
});

async function start(
	params: Record<string, unknown> = {},
	state: any = after(0),
	{ typeVersion = 3, mode = 'trigger', ...extra }: Record<string, any> = {},
) {
	const ctx = {
		getNode: () => ({ name: 'Trigger', parameters: {}, typeVersion }),
		getCredentials: async () => ({ user: 'u', password: 'p', host: 'h', maxMB: 1 }),
		getMode: () => mode,
		getNodeParameter: (name: string, def: unknown) => params[name] ?? def,
		getWorkflowStaticData: () => state,
		logger: { warn: vi.fn(), error: vi.fn() },
		emit: vi.fn(),
		emitError: vi.fn(),
		...extra,
	};
	const { closeFunction } = await new ImapTrigger().trigger.call(ctx as any);
	const json = () => ctx.emit.mock.calls.flatMap(([[rows]]) => rows.map((r: any) => r.json));
	return { ctx, state, json, stop: closeFunction! };
}
const uids = (t: Awaited<ReturnType<typeof start>>) => t.json().map(({ uid }: any) => uid);
const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60000);
const reject = () => {
	throw Object.assign(new Error('private'), { authenticationFailed: true });
};
const offline = () => {
	throw Object.assign(new Error('private'), { code: 'ECONNREFUSED' });
};
afterEach(() => {
	vi.useRealTimers();
	Object.assign(server, { connect: undefined, lazy: false, down: false, unparsable: () => false });
	server.mails.clear();
	for (const list of [server.opened, server.options, server.requests, server.clients])
		list.length = 0;
});

describe('a message that the server cannot deliver', () => {
	const skipped = { contentSkipped: true, skipReason: 'unreadable' };
	it.each([
		['its envelope', 'envelope', {}],
		['its headers', 'headers', { includeSenderCheck: true }],
		['its headers alone', 'headers', { includeHeaders: true }],
		['its body', 'body', { includeBody: true }],
	])('does not hold back others because of %s', async (_name, broken, options) => {
		vi.useFakeTimers();
		arrive(1);
		arrive(2, { broken: broken as Mail['broken'] });
		arrive(3);
		// It is already there when the workflow is activated.
		const activation = start({ options });
		await vi.advanceTimersByTimeAsync(1000);
		const t = await activation;
		expect(uids(t)).toEqual([]);
		await minutes(5);
		expect(t.json().sort((a: any, b: any) => a.uid - b.uid)).toMatchObject([
			{ uid: 1, subject: 'Mail 1' },
			{ uid: 2, mailbox: 'INBOX', uidValidity: '7', event: 'new', ...skipped },
			{ uid: 3, subject: 'Mail 3' },
		]);
		expect(t.json().filter((x: any) => x.contentSkipped)).toHaveLength(1);
		expect(t.state[key()].last).toBe(3);
		expect(JSON.stringify(t.ctx.logger.warn.mock.calls)).not.toContain('private');
		expect(t.ctx.emitError).not.toHaveBeenCalled();
		await t.stop();
	});
	it('delays each of several messages by about a minute', async () => {
		vi.useFakeTimers();
		for (const uid of [1, 2, 3]) arrive(uid, { broken: 'envelope' });
		for (let uid = 4; uid < 40; uid++) arrive(uid);
		const t = await start();
		await minutes(4);
		expect(uids(t)).toHaveLength(39);
		expect(t.json().filter((x: any) => x.contentSkipped)).toMatchObject(
			[1, 2, 3].map(() => skipped),
		);
		await t.stop();
	});
	it.each([
		['envelope', {}],
		['headers', { includeHeaders: true }],
		['body', { includeBody: true }],
	] as const)('retries the only message after a temporary %s failure', async (broken, options) => {
		vi.useFakeTimers();
		arrive(1, { broken });
		const t = await start({ options });
		try {
			await minutes(2);
			expect(uids(t)).toEqual([]);
			expect(t.state[key()].last).toBe(0);
			// Reading this UID works again. No second message arrives to serve as a probe.
			arrive(1);
			await minutes(3);
			expect(uids(t)).toEqual([1]);
			expect(t.json()[0]).not.toHaveProperty('contentSkipped');
			if (broken === 'body') expect(t.json()[0].textPlain).toBe('Text 1');
			if (broken === 'headers') expect(t.json()[0].headers.subject).toBe('Mail 1');
			expect(t.state[key()].last).toBe(1);
		} finally {
			await t.stop();
		}
	});
	it('waits for another message to be told from a server that is down', async () => {
		vi.useFakeTimers();
		arrive(1, { broken: 'body' });
		const saveFailedExecution = vi.fn();
		const t = await start({ options: { includeBody: true } }, after(0), { saveFailedExecution });
		await minutes(60);
		expect(uids(t)).toEqual([]);
		expect(saveFailedExecution).toHaveBeenCalledOnce();
		arrive(2);
		await minutes(3);
		expect(t.json()).toMatchObject([
			{ uid: 1, subject: 'Mail 1', ...skipped },
			{ uid: 2, textPlain: 'Text 2' },
		]);
		await t.stop();
	});
	it.each([
		['read', ['\\Seen']],
		['unread', ['\\Flagged']],
		['unknown', null],
	] as const)(
		'checks the %s status even when the envelope cannot be read',
		async (status, flags) => {
			vi.useFakeTimers();
			arrive(1, { broken: 'envelope', flags: flags && [...flags] });
			arrive(2);
			const t = await start({ event: 'unread' }, after(0, key('unread')));
			try {
				await minutes(5);
				expect(uids(t).sort()).toEqual(status === 'unread' ? [1, 2] : [2]);
				if (status === 'unread')
					expect(t.json()).toContainEqual(expect.objectContaining({ uid: 1, flags, ...skipped }));
				if (status === 'unknown')
					expect(t.ctx.logger.warn).toHaveBeenCalledWith(expect.stringContaining('skipped UID 1'));
				expect(t.state[key('unread')].last).toBe(2);
				const asked = server.requests.filter((r) => r.startsWith('flags '));
				// One answer is enough, and without any the trigger does not ask forever.
				expect(asked).toEqual(Array(flags ? 1 : 5).fill('flags 1'));
			} finally {
				await t.stop();
			}
		},
	);
	it('is not lost if its status can be read again after a short failure', async () => {
		vi.useFakeTimers();
		arrive(1, { broken: 'envelope', flags: null });
		arrive(2);
		const t = await start({ event: 'unread' }, after(0, key('unread')));
		while (!server.requests.includes('flags 1')) await vi.advanceTimersByTimeAsync(1000);
		expect(uids(t)).toEqual([]);
		arrive(1, { broken: 'envelope', flags: [] });
		await minutes(2);
		expect(t.json().find((x: any) => x.uid === 1)).toMatchObject({ flags: [], ...skipped });
		expect(uids(t).sort()).toEqual([1, 2]);
		await t.stop();
	});
	it('is only logged if nobody can check it against a filter', async () => {
		vi.useFakeTimers();
		arrive(1, { broken: 'envelope' });
		arrive(2, { subject: 'Rechnung' });
		const t = await start({ filters: { subject: 'rechnung' } });
		await minutes(5);
		expect(uids(t)).toEqual([2]);
		expect(t.ctx.logger.warn).toHaveBeenCalledWith(expect.stringContaining('skipped UID 1'));
		await t.stop();
	});
	it('does not block a version 1 trigger either', async () => {
		vi.useFakeTimers();
		arrive(1, { broken: 'body' });
		arrive(2);
		const params = { fetchOptions: { includeBody: true } };
		const t = await start(params, after(0), { typeVersion: 1 });
		await minutes(5);
		expect(t.json()).toMatchObject([
			{ uid: 1, event: 'newMessage', ...skipped },
			{ uid: 2, event: 'newMessage', textPlain: 'Text 2' },
		]);
		await t.stop();
	});
	it('is reported at once if it was moved away', async () => {
		arrive(1, { fleeting: true });
		arrive(2);
		const t = await start({ options: { includeBody: true, includeSenderCheck: true } });
		expect(t.json()).toMatchObject([
			{ uid: 1, subject: 'Mail 1', contentSkipped: true, skipReason: 'removed' },
			{ uid: 2, textPlain: 'Text 2', senderCheck: { dmarc: 'pass' } },
		]);
		await t.stop();
	});
});

describe('a message that n8n cannot evaluate', () => {
	const body = { includeBody: true };
	const cases: Array<[string, Record<string, any>, number, string]> = [
		['with its body', { options: body }, 3, 'body 1'],
		['in older nodes', { options: body }, 2, 'body 1'],
		['in version 1', { fetchOptions: body }, 1, 'body 1'],
		['with only its headers', { options: { includeHeaders: true } }, 3, 'headers 1,2'],
		['with a sender check', { options: { includeSenderCheck: true } }, 3, 'headers 1,2'],
		['in its own execution', { options: { ...body, separateExecutions: true } }, 3, 'body 1'],
	];
	const evaluate = async (failures: number, params: Record<string, any>, typeVersion: number) => {
		vi.useFakeTimers();
		for (const uid of [1, 2]) arrive(uid);
		let left = failures;
		server.unparsable = (text) => text.includes('Mail 1') && left-- > 0;
		const activation = start(params, after(0), { typeVersion });
		await vi.advanceTimersByTimeAsync(1000);
		const t = await activation;
		await minutes(10);
		await t.stop();
		return t;
	};
	it.each(cases)('is given up after five attempts %s', async (_name, params, version, request) => {
		const t = await evaluate(Infinity, params, version);
		const [first, second, ...others] = t.json();
		expect(first).toMatchObject({ uid: 1, contentSkipped: true, skipReason: 'unreadable' });
		expect(second).toMatchObject({ uid: 2, subject: 'Mail 2' });
		if (request.startsWith('body')) expect(second.textPlain).toBe('Text 2');
		expect(second).not.toHaveProperty('contentSkipped');
		expect(others).toEqual([]);
		expect(t.state[key()].last).toBe(2);
		expect(server.requests.filter((x) => x === request)).toHaveLength(5);
		const log = JSON.stringify(t.ctx.logger.warn.mock.calls);
		expect(log).toContain('UID 1 could not be read');
		expect(log).not.toContain('private');
	});
	it('is given up if only the headers of a large message are read', async () => {
		vi.useFakeTimers();
		arrive(1, { size: 50 * 1024 * 1024 });
		arrive(2);
		server.unparsable = (text) => text.includes('Mail 1');
		const options = { ...body, includeHeaders: true, separateExecutions: true };
		const activation = start({ options });
		await vi.advanceTimersByTimeAsync(1000);
		const t = await activation;
		await minutes(10);
		expect(t.json()).toMatchObject([
			{ uid: 1, subject: 'Mail 1', skipReason: 'unreadable' },
			{ uid: 2, textPlain: 'Text 2', headers: { subject: 'Mail 2' } },
		]);
		expect(t.ctx.emit).toHaveBeenCalledTimes(2);
		await t.stop();
	});
	it('is given up if the server describes it in a way that nobody understands', async () => {
		vi.useFakeTimers();
		arrive(1, { structure: { type: 'multipart/mixed', childNodes: 5 } });
		arrive(2);
		const t = await start({ options: { includeHeaders: true } });
		await minutes(10);
		expect(t.json().sort((a: any, b: any) => a.uid - b.uid)).toMatchObject([
			{ uid: 1, skipReason: 'unreadable' },
			{ uid: 2, subject: 'Mail 2' },
		]);
		await t.stop();
	});
	it.each(cases)('is complete if a later attempt succeeds %s', async (_name, params, version) => {
		const t = await evaluate(4, params, version);
		expect(uids(t)).toEqual([1, 2]);
		expect(t.json()[0]).toMatchObject({ subject: 'Mail 1' });
		expect(t.json()[0]).not.toHaveProperty('contentSkipped');
	});
});

describe('a failure that does not belong to a message', () => {
	it.each([
		['only the envelope is needed', {}],
		['a filter is set', { filters: { subject: 'mail' } }],
		['the headers are read', { options: { includeHeaders: true } }],
		['the body is read', { options: { includeBody: true } }],
	])('skips nothing while the server delivers no message and %s', async (_name, params) => {
		vi.useFakeTimers();
		arrive(1);
		const saveFailedExecution = vi.fn();
		const t = await start(params, after(1), { saveFailedExecution });
		server.down = true;
		for (const uid of [2, 3, 4]) arrive(uid);
		await minutes(60);
		expect(uids(t)).toEqual([]);
		expect(saveFailedExecution).toHaveBeenCalledOnce();
		server.down = false;
		await minutes(2);
		expect(uids(t)).toEqual([2, 3, 4]);
		expect(JSON.stringify(t.json())).not.toContain('contentSkipped');
		await t.stop();
	});
	it('keeps trying if n8n cannot store the files', async () => {
		vi.useFakeTimers();
		const file = 'Content-Type: application/pdf; name=a.pdf\r\n\r\nPDF\r\n--b--';
		for (const uid of [1, 2]) arrive(uid, { raw: raw(uid).replace(/--b--$/, '--b\r\n' + file) });
		let full = true;
		const prepareBinaryData = vi.fn(async (_data: Buffer, fileName: string) => {
			if (full) throw new Error('private disk path');
			return { fileName };
		});
		const activation = start({ fetchOptions: { includeAttachments: true } }, after(0), {
			typeVersion: 1,
			helpers: { prepareBinaryData },
		});
		await vi.advanceTimersByTimeAsync(1000);
		const t = await activation;
		await minutes(60);
		expect(uids(t)).toEqual([]);
		const [[message]] = t.ctx.logger.error.mock.calls;
		expect(message).toContain('could not store the files of UID 1');
		full = false;
		await minutes(2);
		const rows = t.ctx.emit.mock.calls.flatMap(([[list]]) => list);
		expect(rows).toMatchObject(
			[1, 2].map((uid) => ({ json: { uid }, binary: { attachment_0: { fileName: 'a.pdf' } } })),
		);
		expect(JSON.stringify(rows)).not.toContain('contentSkipped');
		await t.stop();
	});
});

describe('activation', () => {
	it('fails for a missing folder and names it', async () => {
		await expect(start({ mailboxes: 'Missing' })).rejects.toThrow('Folder not found: "Missing"');
		await expect(start({ mailboxes: 'Denied' })).rejects.toThrow(/^Cannot open "Denied"\. IMAP/);
		server.connect = reject;
		await expect(start()).rejects.toThrow('authentication failed');
	});
	it('watches the inbox once and keeps the position saved for its spelling', async () => {
		arrive(5);
		const t = await start({ mailboxes: 'Inbox\nINBOX' }, after(4, key('new', 'Inbox')));
		expect(server.opened).toEqual(['INBOX']);
		expect(t.json()).toMatchObject([{ uid: 5, mailbox: 'INBOX' }]);
		expect(Object.keys(t.state)).toEqual([key('new', 'Inbox')]);
		await t.stop();
	});
	it('goes on at the same position if the inbox is written differently', async () => {
		for (const [event, typeVersion] of [
			['new', 3],
			['unread', 2],
			['attachment', 3],
			['new', 1],
		] as const)
			for (const [before, now] of [
				['Inbox', 'INBOX'],
				['INBOX', 'inbox'],
				['iNbOx', 'Inbox'],
			]) {
				for (const uid of [4, 5]) arrive(uid, { structure: { type: 'application/pdf' } });
				const params = { mailboxes: now, mailbox: now, event };
				const t = await start(params, after(4, key(event, before)), { typeVersion });
				expect(uids(t)).toEqual([5]);
				await t.stop();
				expect(Object.keys(t.state)).toEqual([key(event, now)]);
				expect(t.state[key(event, now)].last).toBe(5);
			}
	});
	it('takes the latest position if older versions saved several for the inbox', async () => {
		for (const uid of [4, 5, 6]) arrive(uid);
		const old = (last: number, validity = '7') => ({ validity, last });
		for (const [state, expected] of [
			[{ INBOX: old(4), Inbox: old(5) }, [6]],
			[{ INBOX: old(5), Inbox: old(4) }, [6]],
			// The numbers of another UIDVALIDITY say nothing about this folder.
			[{ INBOX: old(99, '6'), Inbox: old(4) }, [5, 6]],
			[{ INBOX: old(4), Inbox: old(99, '6') }, [5, 6]],
			[{ INBOX: old(4, '5'), Inbox: old(3, '6') }, []],
		] as const) {
			const saved = Object.entries(state).map(([name, cursor]) => [key('new', name), cursor]);
			const t = await start({}, Object.fromEntries(saved));
			expect(uids(t)).toEqual(expected);
			await t.stop();
			expect(t.state).toEqual({ [key()]: expect.objectContaining({ validity: '7', last: 6 }) });
		}
	});
	it('leaves positions of other folders, events and accounts alone', async () => {
		arrive(5);
		const others = {
			...after(1, key('unread', 'Inbox')),
			...after(1, key('new', 'Inbox/Sub')),
			...after(1, key('new', 'My "inbox",')),
			...after(1, '["other","Inbox","new"]'),
		};
		let t = await start({}, structuredClone(others));
		expect(uids(t)).toEqual([]);
		await t.stop();
		expect(t.state).toEqual({ ...others, [key()]: expect.objectContaining({ last: 5 }) });
		// The spelling of any other folder matters.
		t = await start({ mailboxes: 'archive' }, after(4, key('new', 'Archive')));
		expect(uids(t)).toEqual([]);
		expect(Object.keys(t.state)).toEqual([key('new', 'Archive'), key('new', 'archive')]);
		await t.stop();
	});
	it('does not report what an earlier filter left out if the spelling changes as well', async () => {
		for (const uid of [4, 5]) arrive(uid);
		const filter = { subject: ['mail 4'] };
		const state = after(3, key('new', 'Inbox'), { filter });
		const t = await start({ filters: { from: 'a@example.org' } }, state);
		expect(uids(t)).toEqual([4]);
		await t.stop();
	});
	it('starts to wait for new mail right after a check', async () => {
		await (await start()).stop();
		await (await start({ mode: 'poll' })).stop();
		expect(server.options[0]).toMatchObject({ autoIdleDelay: 500 });
		expect(server.options[1]).toMatchObject({ disableAutoIdle: true });
	});
});

it('finds new mail with the first check on servers that need another command before', async () => {
	vi.useFakeTimers();
	server.lazy = true;
	const t = await start({ mode: 'poll', interval: 10 });
	arrive(1);
	await vi.advanceTimersByTimeAsync(10500);
	expect(uids(t)).toEqual([1]);
	await t.stop();
});

describe('a lasting outage', () => {
	const running = async (extra = {}, params = {}) => {
		vi.useFakeTimers();
		const t = await start(params, {}, extra);
		return { ...t, disconnect: () => server.clients.at(-1).close() };
	};
	const attempts = () => server.options.length;
	it('is saved once as a failed execution, and the next one again', async () => {
		const saveFailedExecution = vi.fn();
		const t = await running({ saveFailedExecution });
		for (const expected of [1, 2]) {
			server.connect = offline;
			t.disconnect();
			await minutes(4);
			expect(saveFailedExecution).toHaveBeenCalledTimes(expected - 1);
			await minutes(60);
			expect(saveFailedExecution).toHaveBeenCalledTimes(expected);
			server.connect = undefined;
			await minutes(2);
		}
		const [[error]] = saveFailedExecution.mock.calls;
		expect(error.message).toContain('IMAP connection refused');
		expect(error.message).not.toContain('private');
		expect(t.ctx.emitError).not.toHaveBeenCalled();
		await t.stop();
	});
	it('is reported once for all folders with the same reason', async () => {
		const saveFailedExecution = vi.fn();
		const t = await running({ saveFailedExecution }, { mailboxes: 'INBOX\nSales\nOld' });
		server.connect = offline;
		for (const client of [...server.clients]) client.close();
		await minutes(30);
		expect(saveFailedExecution).toHaveBeenCalledOnce();
		await t.stop();
	});
	it('slows down refused logins and reports the third one', async () => {
		const t = await running();
		server.connect = reject;
		t.disconnect();
		const before = attempts();
		await minutes(1);
		expect(attempts() - before).toBe(2);
		expect(t.ctx.emitError).not.toHaveBeenCalled();
		await minutes(1);
		expect(attempts() - before).toBe(3);
		// Older versions of n8n have no saveFailedExecution.
		expect(t.ctx.emitError).toHaveBeenCalledOnce();
		await minutes(24 * 60);
		expect(attempts() - before).toBeLessThan(60);
		expect(t.ctx.emitError).toHaveBeenCalledOnce();
		server.connect = undefined;
		arrive(1);
		await minutes(31);
		expect(uids(t)).toEqual([1]);
		await t.stop();
	});
	it('only fills the log of older versions of n8n if the network is down', async () => {
		const t = await running();
		server.connect = offline;
		t.disconnect();
		await minutes(60);
		expect(t.ctx.emitError).not.toHaveBeenCalled();
		expect(t.ctx.logger.error).toHaveBeenCalledOnce();
		await t.stop();
	});
	it('is not reported while the trigger is tested in the editor', async () => {
		const saveFailedExecution = vi.fn();
		const t = await running({ mode: 'manual', saveFailedExecution });
		server.connect = reject;
		t.disconnect();
		await minutes(60);
		expect(saveFailedExecution).not.toHaveBeenCalled();
		expect(t.ctx.emitError).not.toHaveBeenCalled();
		await t.stop();
	});
});

describe('a changed filter', () => {
	const invoices = { from: [], to: [], subject: ['rechnung'] };
	const mails = () => {
		arrive(1, { subject: 'Newsletter' });
		arrive(2, { subject: 'Rechnung' });
		arrive(3, { subject: 'Newsletter und Rechnung' });
	};
	it('does not report messages that the previous one had skipped', async () => {
		mails();
		vi.useFakeTimers();
		const state = after(0, key(), { filter: invoices });
		const t = await start({ mode: 'poll', filters: { subject: 'newsletter' } }, state);
		expect(uids(t)).toEqual([3]);
		// It fully applies to everything that arrives from now on.
		arrive(4, { subject: 'Newsletter' });
		await minutes(2);
		expect(uids(t)).toEqual([3, 4]);
		expect(t.state[key()]).toMatchObject({ last: 4, filter: { subject: ['newsletter'] } });
		await t.stop();
	});
	it('also counts if the filter was removed', async () => {
		mails();
		const t = await start({}, after(0, key(), { filter: invoices }));
		expect(uids(t).sort()).toEqual([2, 3]);
		expect(t.state[key()].filter).toBeNull();
		await t.stop();
	});
	it.each([
		['the same filter', { filter: invoices }],
		['no filter before', { filter: null }],
		['a position of an older version', {}],
	])('changes nothing with %s', async (_name, more) => {
		mails();
		const t = await start({ filters: { subject: 'Rechnung' } }, after(0, key(), more));
		expect(uids(t).sort()).toEqual([2, 3]);
		await t.stop();
	});
});

describe('headers without the body', () => {
	const structure = {
		type: 'multipart/mixed',
		childNodes: [
			{ type: 'text/plain', part: '1' },
			{ type: 'application/pdf', part: '2', size: 90, parameters: { name: 'a.pdf' } },
		],
	};
	it('are read without downloading the message, even above the size limit', async () => {
		arrive(1, { size: 50 * 1024 * 1024, structure });
		const t = await start({ options: { includeHeaders: true, includeSenderCheck: true } });
		expect(server.requests).toEqual(['envelope 1', 'headers 1']);
		const [item] = t.json();
		expect(item).toMatchObject({
			to: [{ name: 'Bob', address: 'b@example.org' }],
			date: '2026-12-15T18:00:00.000Z',
			headers: { from: 'Alice <a@example.org>', date: 'Tue, 15 Dec 2026 18:00:00 +0000' },
			attachments: [{ part: '2', filename: 'a.pdf', size: 90 }],
			senderCheck: { dmarc: 'pass' },
		});
		for (const name of ['textPlain', 'textHtml', 'contentSkipped'])
			expect(item).not.toHaveProperty(name);
		await t.stop();
	});
	it('are added to a message that is too large for its body', async () => {
		arrive(1, { size: 50 * 1024 * 1024, structure });
		arrive(2);
		const t = await start({ options: { includeHeaders: true, includeBody: true } });
		expect(t.json()).toMatchObject([
			{
				skipReason: 'sizeLimitExceeded',
				headers: { subject: 'Mail 1' },
				attachments: [{ part: '2' }],
			},
			{ textPlain: 'Text 2', headers: { subject: 'Mail 2' } },
		]);
		// The headers of the second one are part of its body.
		expect(server.requests).toEqual(['envelope 1,2', 'headers 1', 'body 2']);
		await t.stop();
	});
	it('keep the format of older nodes', async () => {
		arrive(1);
		const t = await start({ options: { includeHeaders: true } }, after(0), { typeVersion: 2 });
		expect(t.json()[0].headers.from).toContain('"address":"a@example.org"');
		await t.stop();
	});
});

describe('new attachments', () => {
	const logo = {
		type: 'image/png',
		part: '2',
		id: '<a>',
		disposition: 'inline',
		parameters: { name: 'logo.png' },
	};
	const pdf = { type: 'application/pdf', part: '3', parameters: { name: 'a.pdf' } };
	const related = (...childNodes: object[]) => ({ type: 'multipart/related', childNodes });
	it.each([
		[3, {}, [2]],
		[3, { ignoreEmbedded: false }, [1, 2]],
		[2, {}, [1, 2]],
		[2, { ignoreEmbedded: true }, [2]],
	])('in version %s with %j', async (typeVersion, options, expected) => {
		arrive(1, { structure: related(logo) });
		arrive(2, { structure: related(logo, pdf) });
		const event = 'attachment';
		const t = await start({ event, options }, after(0, key(event)), { typeVersion });
		expect(uids(t)).toEqual(expected);
		expect(t.json().at(-1).attachments).toMatchObject([
			{ part: '2', embedded: true },
			{ part: '3', filename: 'a.pdf' },
		]);
		await t.stop();
	});
	it('offer the option only for this event', () => {
		const { properties } = new ImapTrigger().description;
		const options = properties.find(({ name, displayOptions }) => {
			return name === 'options' && displayOptions?.show?.['@version']?.includes(3);
		});
		const field: any = options!.options!.find(({ name }) => name === 'ignoreEmbedded');
		const visible = (event: string) =>
			NodeHelpers.displayParameter({}, field, { typeVersion: 3 } as any, null, { event });
		expect(visible('attachment')).toBe(true);
		expect(visible('new')).toBe(false);
	});
});
