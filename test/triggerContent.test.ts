import { it, expect, vi, afterEach, describe } from 'vitest';
import { Readable } from 'node:stream';
import { NodeHelpers } from 'n8n-workflow';
import { ImapTrigger } from '../nodes/Imap/ImapTrigger.node';
import { Imap } from '../nodes/Imap/Imap.node';
import { parseRawEmail } from '../nodes/Imap/helpers/parser';

type Mail = {
	raw?: string;
	seen?: boolean;
	size?: number;
	broken?: boolean;
	structure?: object;
	envelope?: object;
};
const server = vi.hoisted(() => ({
	mails: new Map<number, any>(),
	downloads: [] as number[],
	connections: 0,
}));
vi.mock('imapflow', async () => {
	const { EventEmitter } = await import('node:events');
	return {
		ImapFlow: class extends EventEmitter {
			usable = true;
			get mailbox() {
				return {
					uidValidity: 7n,
					uidNext: Math.max(0, ...server.mails.keys()) + 1,
					exists: server.mails.size,
					path: 'INBOX',
				};
			}
			async connect() {
				server.connections++;
			}
			async mailboxOpen() {
				return this.mailbox;
			}
			async noop() {}
			async search() {
				return [...server.mails.keys()];
			}
			async fetchOne(range: string, _query: object, options: { uid?: boolean } = {}) {
				const all = [...server.mails.keys()];
				const uid = options.uid ? Number(range) : all[Number(range) - 1];
				const mail = server.mails.get(uid);
				if (!mail) return false;
				if (!options.uid && mail.broken) throw new Error('private server reply');
				return { uid, seq: all.indexOf(uid) + 1, source: Buffer.from(mail.raw) };
			}
			async *fetch(ids: number[], query: any) {
				// Servers may answer in any order.
				for (const uid of [...ids].reverse()) {
					const mail = server.mails.get(uid);
					yield {
						uid,
						flags: new Set(mail.seen ? ['\\Seen'] : []),
						size: query.size ? (mail.size ?? mail.raw.length) : undefined,
						envelope: query.envelope
							? {
									subject: 'Mail ' + uid,
									from: [{ name: 'A', address: 'a@example.org' }],
									...mail.envelope,
								}
							: undefined,
						bodyStructure: query.bodyStructure ? mail.structure : undefined,
						headers: query.headers
							? Buffer.from(mail.raw.split('\r\n\r\n')[0] + '\r\n\r\n')
							: undefined,
						bodyParts: new Map(
							(query.bodyParts ?? []).map(({ key }: { key: string }) => [
								key,
								Buffer.from(mail.raw),
							]),
						),
					};
				}
			}
			async download(uid: string) {
				server.downloads.push(Number(uid));
				const mail = server.mails.get(Number(uid));
				if (mail.broken) throw new Error('private server reply');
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
		'',
		'Text ' + n,
	].join('\r\n');
const arrive = (uid: number, mail: Mail = {}) => server.mails.set(uid, { raw: raw(uid), ...mail });
const key = '[null,"INBOX","new"]';

async function start(params: Record<string, unknown>, state: any = {}, typeVersion = 2) {
	const ctx = {
		getNode: () => ({ name: 'Trigger', parameters: {}, typeVersion }),
		getCredentials: async () => ({ user: 'u', password: 'p', host: 'h', maxMB: 1 }),
		getMode: () => 'trigger',
		getNodeParameter: (name: string, def: unknown) => params[name] ?? def,
		getWorkflowStaticData: () => state,
		logger: { warn: vi.fn() },
		emit: vi.fn(),
	};
	const { closeFunction } = await new ImapTrigger().trigger.call(ctx as any);
	// The mail identity of each started execution
	const executions = () => ctx.emit.mock.calls.map(([[rows]]) => rows.map((r: any) => r.json.uid));
	const json = () => ctx.emit.mock.calls.flatMap(([[rows]]) => rows.map((r: any) => r.json));
	return { ctx, state, executions, json, stop: closeFunction! };
}
const after = (last: number, name = key) => ({ [name]: { validity: '7', last } });
afterEach(() => {
	vi.useRealTimers();
	server.mails.clear();
	server.downloads.length = 0;
	server.connections = 0;
});

describe('version 2 trigger content', () => {
	it('keeps the previous output and downloads nothing by default', async () => {
		arrive(2);
		const t = await start({}, after(1));
		expect(t.json()).toEqual([
			{
				event: 'new',
				flags: [],
				from: [{ name: 'A', address: 'a@example.org' }],
				mailbox: 'INBOX',
				subject: 'Mail 2',
				uid: 2,
				uidValidity: '7',
			},
		]);
		expect(server.downloads).toEqual([]);
		await t.stop();
	});
	it('returns text, recipients and headers with the folder identity', async () => {
		arrive(2);
		const t = await start({ options: { includeBody: true, includeHeaders: true } }, after(1));
		expect(t.json()[0]).toMatchObject({
			event: 'new',
			mailbox: 'INBOX',
			uid: 2,
			uidValidity: '7',
			textPlain: 'Text 2',
			to: [{ name: 'Bob', address: 'b@example.org' }],
			date: '2026-12-15T18:00:00.000Z',
			headers: { 'authentication-results': 'mx.example; dmarc=pass' },
		});
		await t.stop();
	});
	it('returns headers without the body', async () => {
		arrive(2);
		const t = await start({ options: { includeHeaders: true } }, after(1));
		expect(t.json()[0].headers).toHaveProperty('authentication-results');
		expect(t.json()[0]).not.toHaveProperty('textPlain');
		await t.stop();
	});
	it('does not read messages that do not match the event', async () => {
		arrive(2, { seen: true });
		arrive(3);
		const name = '[null,"INBOX","unread"]';
		const t = await start({ event: 'unread', options: { includeBody: true } }, after(1, name));
		expect(t.executions()).toEqual([[3]]);
		expect(server.downloads).toEqual([3]);
		await t.stop();
	});
	it('keeps IMAP part numbers for new attachments', async () => {
		const structure = {
			type: 'application/pdf',
			part: '2',
			disposition: 'attachment',
			dispositionParameters: { filename: 'a.pdf' },
		};
		arrive(2, { structure });
		const t = await start(
			{ event: 'attachment', options: { includeBody: true } },
			after(1, '[null,"INBOX","attachment"]'),
		);
		expect(t.json()[0]).toMatchObject({
			textPlain: 'Text 2',
			attachments: [{ part: '2', filename: 'a.pdf' }],
		});
		await t.stop();
	});
	it('reports oversized messages and continues', async () => {
		arrive(2, { size: 2 * 1024 * 1024 });
		arrive(3);
		const t = await start({ options: { includeBody: true } }, after(1));
		expect(t.json()).toMatchObject([
			{ uid: 2, subject: 'Mail 2', contentSkipped: true, skipReason: 'sizeLimitExceeded' },
			{ uid: 3, textPlain: 'Text 3' },
		]);
		expect(server.downloads).toEqual([3]);
		await t.stop();
	});
	it('adds content only to new messages when watching every change', async () => {
		const name = '[null,"INBOX","changed"]';
		arrive(1, { seen: true });
		arrive(3);
		const t = await start(
			{ event: 'changed', options: { includeBody: true } },
			{ [name]: { validity: '7', last: 2, flags: { 1: [], 2: [] } } },
		);
		const items = t.json();
		expect(items.map((i: any) => [i.event, i.uid])).toEqual([
			['flags', 1],
			['new', 3],
			['deleted', 2],
		]);
		expect(items[1].textPlain).toBe('Text 3');
		expect(t.state[name].flags).toEqual({ 1: ['\\Seen'], 3: [] });
		await t.stop();
	});
});

describe('one execution per item', () => {
	it('combines simultaneous arrivals unless separate executions are requested', async () => {
		arrive(2);
		arrive(3);
		const combined = await start({ options: { includeBody: true } }, after(1));
		expect(combined.executions()).toEqual([[2, 3]]);
		await combined.stop();
		const separate = await start(
			{ options: { includeBody: true, separateExecutions: true } },
			after(1),
		);
		expect(separate.executions()).toEqual([[2], [3]]);
		expect(separate.json().map((i: any) => i.textPlain)).toEqual(['Text 2', 'Text 3']);
		await separate.stop();
	});
	it('also separates items without content', async () => {
		arrive(2);
		arrive(3);
		const t = await start({ options: { separateExecutions: true } }, after(1));
		expect(t.executions().flat().sort()).toEqual([2, 3]);
		expect(t.executions()).toHaveLength(2);
		expect(server.downloads).toEqual([]);
		await t.stop();
	});
	it('resumes after a failed download without repeating or losing messages', async () => {
		vi.useFakeTimers();
		const t = await start({ options: { includeBody: true, separateExecutions: true } }, after(0));
		arrive(1);
		arrive(2, { broken: true });
		arrive(3);
		await vi.advanceTimersByTimeAsync(60500);
		expect(t.executions()).toEqual([[1]]);
		expect(t.state[key].last).toBe(1);
		arrive(2);
		await vi.advanceTimersByTimeAsync(3000);
		expect(t.executions()).toEqual([[1], [2], [3]]);
		expect(t.state[key].last).toBe(3);
		expect(JSON.stringify(t.ctx.logger.warn.mock.calls)).not.toContain('private');
		await t.stop();
	});
	it.each([true, false])(
		'gives up on one unreadable message after five attempts (separate: %s)',
		async (separateExecutions) => {
			vi.useFakeTimers();
			const t = await start({ options: { includeBody: true, separateExecutions } }, after(0));
			arrive(1, { broken: true });
			arrive(2);
			await vi.advanceTimersByTimeAsync(5 * 60000);
			expect(t.json()).toMatchObject([
				{ uid: 1, subject: 'Mail 1', contentSkipped: true, skipReason: 'unreadable' },
				{ uid: 2, textPlain: 'Text 2' },
			]);
			expect(server.downloads.filter((uid) => uid === 1)).toHaveLength(5);
			await t.stop();
		},
	);
});

describe('sender check and unsubscribe link', () => {
	const check = { server: 'mx.example', spf: null, dkim: null, dmarc: 'pass' };
	const news = (n: number) =>
		'List-Unsubscribe: <https://news.example/u>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n' +
		raw(n);
	it('adds the fields from the headers without downloading the message', async () => {
		arrive(2);
		arrive(3, { raw: news(3) });
		const t = await start(
			{ options: { includeSenderCheck: true, includeUnsubscribe: true } },
			after(1),
		);
		const [a, b] = t.json().sort((x: any, y: any) => x.uid - y.uid);
		expect(a).toMatchObject({ subject: 'Mail 2', senderCheck: check, unsubscribe: null });
		expect(b.unsubscribe).toEqual({
			url: 'https://news.example/u',
			mailto: null,
			oneClick: true,
		});
		expect(a).not.toHaveProperty('headers');
		expect(server.downloads).toEqual([]);
		await t.stop();
	});
	it('also covers messages above the size limit and works with the body', async () => {
		arrive(2, { size: 2 * 1024 * 1024 });
		arrive(3);
		const t = await start(
			{ options: { includeBody: true, includeSenderCheck: true, separateExecutions: true } },
			after(1),
		);
		expect(t.executions()).toEqual([[2], [3]]);
		expect(t.json()[0]).toMatchObject({ contentSkipped: true, senderCheck: check });
		expect(t.json()[1]).toMatchObject({ textPlain: 'Text 3', senderCheck: check });
		expect(t.json()[1]).not.toHaveProperty('unsubscribe');
		await t.stop();
	});
	it('leaves flag changes and removals alone', async () => {
		arrive(2, { seen: true });
		arrive(3);
		const t = await start(
			{ event: 'changed', options: { includeSenderCheck: true } },
			{ '[null,"INBOX","changed"]': { validity: '7', last: 2, flags: { 1: [], 2: [] } } },
		);
		expect(t.json().map((j: any) => [j.uid, j.event, 'senderCheck' in j])).toEqual([
			[2, 'flags', false],
			[3, 'new', true],
			[1, 'deleted', false],
		]);
		await t.stop();
	});
});

describe('filters for new messages', () => {
	const shop = { from: [{ name: 'Shop Grün', address: 'info@shop.example' }] };
	const mails = () => {
		arrive(2, { envelope: { ...shop, subject: 'Deine RECHNUNG' } });
		arrive(3, { envelope: { subject: 'Rechnung', to: [{ address: 'me@example.org' }] } });
		arrive(4, { envelope: { ...shop, subject: 'Newsletter' } });
		arrive(5, { envelope: { subject: undefined, from: undefined } });
		arrive(6, { envelope: { subject: 'Quittung', cc: [{ address: 'Me@Example.org' }] } });
	};
	const uids = (t: Awaited<ReturnType<typeof start>>) =>
		t
			.json()
			.map((j: any) => j.uid)
			.sort();
	it.each([
		[{ from: 'shop.example' }, [2, 4]],
		[{ from: 'shop gru\u0308n' }, [2, 4]],
		[{ subject: 'rechnung\n\n quittung ' }, [2, 3, 6]],
		[{ to: 'me@example.org' }, [3, 6]],
		[{ from: 'SHOP', subject: 'rechnung' }, [2]],
		[{ from: 'nobody' }, []],
		[{ from: ' \n', subject: '' }, [2, 3, 4, 5, 6]],
	])('applies %j', async (filters, expected) => {
		mails();
		const t = await start({ filters }, after(1));
		expect(uids(t)).toEqual(expected);
		// Skipped messages are done and do not come back later.
		expect(t.state[key].last).toBe(6);
		await t.stop();
	});
	it('does not download skipped messages', async () => {
		mails();
		const t = await start(
			{
				filters: { subject: 'Newsletter' },
				options: { includeBody: true, separateExecutions: true },
			},
			after(1),
		);
		expect(t.executions()).toEqual([[4]]);
		expect(server.downloads).toEqual([4]);
		expect(t.state[key].last).toBe(6);
		await t.stop();
	});
	it('combines with the event and ignores a hidden filter of other events', async () => {
		arrive(2, { seen: true, envelope: shop });
		arrive(3, { envelope: shop });
		const unread = await start(
			{ event: 'unread', filters: { from: 'shop' } },
			after(1, '[null,"INBOX","unread"]'),
		);
		expect(uids(unread)).toEqual([3]);
		await unread.stop();
		const name = '[null,"INBOX","changed"]';
		const all = await start(
			{ event: 'changed', filters: { from: 'nobody' } },
			{ [name]: { validity: '7', last: 2, flags: { 1: [], 2: [] } } },
		);
		expect(all.json().map((j: any) => [j.uid, j.event])).toEqual([
			[2, 'flags'],
			[3, 'new'],
			[1, 'deleted'],
		]);
		await all.stop();
	});
	it('is offered for new messages on version 2 only', () => {
		const { properties } = new ImapTrigger().description;
		const visible = (typeVersion: number, event: string) =>
			properties.some(
				(p) =>
					p.name === 'filters' &&
					NodeHelpers.displayParameter({ event }, p, { typeVersion } as any, null),
			);
		expect(visible(2, 'new')).toBe(true);
		expect(visible(2, 'unread')).toBe(true);
		expect(visible(2, 'changed')).toBe(false);
		expect(visible(1, 'new')).toBe(false);
	});
});

it('offers the new options on version 2 only and leaves them off', () => {
	const { description } = new ImapTrigger();
	const load = (typeVersion: number) =>
		NodeHelpers.getNodeParameters(
			description.properties,
			{},
			true,
			false,
			{ typeVersion } as any,
			description as any,
		);
	expect(load(2)).toMatchObject({ options: {} });
	expect(load(1)).not.toHaveProperty('options');
});

const mime = (type: string, body: string) =>
	Buffer.from('Subject: x\r\nMIME-Version: 1.0\r\nContent-Type: ' + type + '\r\n\r\n' + body);
const html =
	'<h1>Code aB3x9</h1><img src="https://i.example/p.gif?id=1"><table><tr><td>PIN</td><td>1234</td></tr></table>' +
	'<a href="https://t.example/?a[]=1"><img src="https://i.example/b.png" alt="Open"></a> <a href="https://t.example/x">Help</a>';
const text = async (raw: Buffer, textLinks?: any) =>
	(await parseRawEmail({} as any, raw, 1, { textLinks })).json.textPlain;
describe('links in HTML text', () => {
	it('keeps the previous conversion by default', async () => {
		const before = await text(mime('text/html', html));
		expect(before).toContain('[https://i.example/p.gif?id=1]');
		expect(await text(mime('text/html', html), 'all')).toBe(before);
	});
	it('drops image addresses, keeps links and separates table cells', async () => {
		const result = await text(mime('text/html', html), 'links');
		expect(result).not.toContain('i.example');
		expect(result).toContain('Code aB3x9');
		expect(result).toContain('PIN 1234');
		expect(result).toContain('Open [https://t.example/?a[]=1]');
		expect(result).toContain('Help [https://t.example/x]');
	});
	it('drops every address but not the link text', async () => {
		const result = await text(mime('text/html', html), 'none');
		expect(result).not.toMatch(/https?:/);
		expect(result).toMatch(/Open Help$/);
	});
	it('leaves a plain text alternative untouched', async () => {
		const body = [
			'--b',
			'Content-Type: text/plain',
			'',
			'Plain https://t.example/x [https://i.example/p.gif]',
			'--b',
			'Content-Type: text/html',
			'',
			html,
			'--b--',
		].join('\r\n');
		expect(await text(mime('multipart/alternative; boundary=b', body), 'none')).toBe(
			'Plain https://t.example/x [https://i.example/p.gif]',
		);
	});
	it('keeps an HTML body next to a separate text footer', async () => {
		const body = [
			'--b',
			'Content-Type: text/html',
			'',
			html,
			'--b',
			'Content-Type: text/plain',
			'',
			'List footer',
			'--b--',
		].join('\r\n');
		const result = await text(mime('multipart/mixed; boundary=b', body), 'none');
		expect(result).toContain('PIN 1234');
		expect(result).toContain('List footer');
	});
	it('returns text for HTML next to inline images', async () => {
		const body = ['--b', 'Content-Type: text/html', '', html, '--b--'].join('\r\n');
		expect(await text(mime('multipart/related; boundary=b', body), 'none')).toContain('PIN 1234');
	});
	it('applies to the compact preview', async () => {
		const compact = async (textLinks?: string) => {
			server.mails.set(1, { raw: html, structure: { type: 'text/html', part: '1' } });
			const ctx = {
				getNode: () => ({ name: 'IMAP', parameters: {}, typeVersion: 2 }),
				getCredentials: async () => ({ user: 'u', password: 'p', host: 'h' }),
				getInputData: () => [{}],
				continueOnFail: () => false,
				getNodeParameter: (name: string, _i: number, def: unknown) =>
					({
						resource: 'email',
						operation: 'get',
						uid: 1,
						options: { format: 'compact', textLinks },
					})[name] ?? def,
			};
			const [[row]] = await new Imap().execute.call(ctx as any);
			return row.json.preview as string;
		};
		expect(await compact()).toContain('[https://i.example/p.gif?id=1]');
		expect(await compact('none')).not.toMatch(/https?:/);
		expect(await compact('none')).toContain('PIN 1234');
	});
});
