import { afterEach, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import { ImapTrigger } from '../nodes/Imap/ImapTrigger.node';

type Part = 'envelope' | 'headers' | 'body' | 'flags';
type Mail = {
	/** Parts that nobody can read until then. Some servers also close the connection. */
	damage?: { parts: Part[]; until: number; closes: boolean };
	/** The evaluation in n8n fails until then. */
	unparsable?: number;
	seen?: boolean;
};
type Outage = { kind: 'offline' | 'refused' | 'error' | 'closes'; from: number; to: number };

/** A mail server whose connections and messages fail for a while or forever. */
const server = vi.hoisted(() => ({
	mails: new Map<number, any>(),
	outages: [] as any[],
	clients: new Set<any>(),
}));
const raw = (uid: number) =>
	Buffer.from(`From: a@example.org\r\nSubject: Mail ${uid}\r\n\r\nText ${uid}`);
const flags = (uid: number) => new Set<string>(server.mails.get(uid)?.seen ? ['\\Seen'] : []);
const during = (kind: Outage['kind']) =>
	(server.outages as Outage[]).some(
		(x) => x.kind === kind && x.from <= Date.now() && Date.now() < x.to,
	);
const failure = (extra = {}) => Object.assign(new Error('Command failed'), extra);
vi.mock('../nodes/Imap/helpers/message', async (original) => {
	const real = await original<typeof import('../nodes/Imap/helpers/message')>();
	return {
		...real,
		parseMessage: async (...args: Parameters<typeof real.parseMessage>) => {
			const uid = Number(/Subject: Mail (\d+)/.exec(String(args[0]))![1]);
			if (server.mails.get(uid)?.unparsable > Date.now()) throw new RangeError();
			return real.parseMessage(...args);
		},
	};
});
vi.mock('imapflow', async () => {
	const { EventEmitter } = await import('node:events');
	return {
		ImapFlow: class extends EventEmitter {
			usable = false;
			get mailbox() {
				const uidNext = Math.max(0, ...server.mails.keys()) + 1;
				return { uidValidity: 7n, uidNext, exists: server.mails.size, path: 'INBOX' };
			}
			async connect() {
				if (during('offline')) throw failure({ code: 'ECONNREFUSED' });
				if (during('refused')) throw failure({ authenticationFailed: true });
				this.usable = true;
				server.clients.add(this);
			}
			/** Find a message, or fail like the server if one of these parts cannot be read now. */
			read(uid: number, parts: Part[]): Mail | undefined {
				if (!this.usable) throw failure({ code: 'NoConnection' });
				const mail: Mail | undefined = server.mails.get(uid);
				if (!mail || !parts.length) return mail;
				const damaged =
					mail.damage &&
					mail.damage.until > Date.now() &&
					mail.damage.parts.some((part) => parts.includes(part));
				if (during('closes') || (damaged && mail.damage!.closes)) this.close();
				if (during('closes') || during('error') || damaged) throw failure();
				return mail;
			}
			async mailboxOpen() {
				this.read(0, []);
				return this.mailbox;
			}
			async noop() {
				this.read(0, []);
			}
			async search({ uid }: any = {}) {
				this.read(0, []);
				const all = [...server.mails.keys()];
				return uid && !uid.includes(':') ? all.filter((x) => String(x) === uid) : all;
			}
			async *fetch(uids: number[], { headers }: any) {
				for (const uid of uids)
					if (this.read(uid, headers ? ['headers'] : ['envelope', 'flags']))
						yield {
							uid,
							flags: flags(uid),
							size: raw(uid).length,
							envelope: { subject: 'Mail ' + uid },
							headers: headers && raw(uid),
						};
			}
			async fetchOne(range: string, query: any, options: any = {}) {
				const all = [...server.mails.keys()];
				const uid = options.uid ? Number(range) : all[Number(range) - 1];
				const parts: Part[] = query.source ? ['envelope', 'headers', 'body'] : [];
				if (!this.read(uid, query.flags ? [...parts, 'flags'] : parts)) return false;
				const source = query.source && raw(uid);
				return { uid, seq: all.indexOf(uid) + 1, source, flags: query.flags && flags(uid) };
			}
			async download(id: string) {
				const mail = this.read(Number(id), ['headers', 'body']);
				return mail ? { content: Readable.from([raw(Number(id))]) } : {};
			}
			async logout() {
				this.close();
			}
			close() {
				if (!this.usable) return;
				this.usable = false;
				server.clients.delete(this);
				this.emit('close');
			}
		},
	};
});

const minute = 60 * 1000;
const everything: Part[] = ['envelope', 'headers', 'body'];
const body = { includeBody: true };
/** Settings with their node version and the parts of a message that they need. */
const modes: Array<[Record<string, any>, number, Part[]]> = [
	[{}, 3, ['envelope']],
	[{ filters: { subject: 'mail' } }, 3, ['envelope']],
	[{ event: 'unread' }, 3, ['envelope']],
	[{ options: { includeHeaders: true } }, 3, ['envelope', 'headers']],
	[{ options: body }, 3, everything],
	[{ options: { ...body, separateExecutions: true } }, 2, everything],
	[{ fetchOptions: body }, 1, everything],
];

/** The same sequence of numbers for the same seed. */
function numbers(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Watch the inbox for messages after this UID. */
function start(params: Record<string, any>, typeVersion: number, last: number) {
	const rows: Array<{ uid: number; contentSkipped?: boolean; textPlain?: string }> = [];
	const state =
		typeVersion === 1
			? { uidValidity: '7', lastUidNext: last + 1 }
			: { [`[null,"INBOX","${params.event ?? 'new'}"]`]: { validity: '7', last } };
	const ctx = {
		getNode: () => ({ name: 'Trigger', parameters: {}, typeVersion }),
		getCredentials: async () => ({ user: 'u', password: 'p', host: 'h' }),
		getMode: () => 'trigger',
		getNodeParameter: (name: string, def: unknown) => params[name] ?? def,
		getWorkflowStaticData: () => state,
		logger: { warn: vi.fn(), error: vi.fn() },
		emit: ([list]: any[]) => rows.push(...list.map((x: any) => x.json)),
		emitError: vi.fn(),
	};
	let close: (() => Promise<void>) | undefined;
	const activate = async (): Promise<void> => {
		try {
			close = (await new ImapTrigger().trigger.call(ctx as any)).closeFunction;
		} catch {
			// n8n repeats an activation that failed because nobody could log in.
			setTimeout(() => void activate(), minute);
		}
	};
	void activate();
	return { rows, stop: async () => close?.() };
}
const wait = async (minutes: number) => {
	for (let i = 0; i < minutes * 4; i++) await vi.advanceTimersByTimeAsync(minute / 4);
};

/** Let mail arrive during random failures and return what the trigger did wrong. */
async function simulate(seed: number): Promise<string[]> {
	const next = numbers(seed);
	const chance = (p: number) => next() < p;
	const upTo = (n: number) => Math.floor(next() * n);
	const pick = <T>(list: readonly T[]) => list[upTo(list.length)];
	const damage = (from: number, forever: boolean) => ({
		parts: pick<Part[]>([['body'], ['headers', 'body'], everything, [...everything, 'flags']]),
		until: forever ? Infinity : from + upTo(5 * minute),
		closes: chance(0.5),
	});
	const [params, typeVersion, needed] = pick(modes);
	const evaluated = needed.length > 1;
	const filtered = !!params.filters;
	const unread = params.event === 'unread';

	vi.useFakeTimers({ now: 0 });
	const old = upTo(4);
	for (let uid = 1; uid <= old; uid++)
		server.mails.set(uid, chance(0.5) ? { damage: damage(0, true) } : {});
	const times = Array.from({ length: 1 + upTo(4) }, () => (chance(0.4) ? 0 : upTo(20 * minute)));
	const arrivals = times
		.sort((a, b) => a - b)
		.map((at, i) => {
			const mail: Mail = chance(0.3) ? { damage: damage(at, chance(0.5)) } : {};
			if (evaluated && chance(0.15))
				mail.unparsable = chance(0.5) ? Infinity : at + upTo(2 * minute);
			if (unread) mail.seen = chance(0.5);
			return { uid: old + 1 + i, at, mail };
		});
	for (let i = upTo(4); i > 0; i--) {
		const from = upTo(20 * minute) - minute;
		const kind = pick(['offline', 'refused', 'error', 'closes'] as const);
		server.outages.push({ kind, from, to: from + upTo(12 * minute) });
	}
	const deleted = new Set<number>();
	for (const { uid, at, mail } of arrivals) {
		const arrive = () => {
			server.mails.set(uid, mail);
			for (const client of [...server.clients]) client.emit('exists');
		};
		if (at) setTimeout(arrive, at);
		else arrive();
		if (!chance(0.1)) continue;
		deleted.add(uid);
		setTimeout(() => server.mails.delete(uid), at + upTo(5 * minute));
	}

	const { rows, stop } = start(params, typeVersion, old);
	// Every failure that ends is over after 32 minutes.
	await wait(120);
	await stop();

	const damaged = ({ damage: found }: Mail, parts = everything) =>
		found?.until === Infinity && found.parts.some((part) => parts.includes(part));
	const anyReadable = [...server.mails.values()].some((mail) => !damaged(mail));
	return arrivals.flatMap(({ uid, at, mail }) => {
		const found = rows.filter((row) => row.uid === uid);
		const wrong = (text: string) => [`Seed ${seed}, UID ${uid}: ${text}`];
		if (found.length > 1) return wrong('repeated');
		if (mail.seen) return found.length ? wrong('read but reported') : [];
		// While no message can be read completely, a damaged one may hold back others.
		if (deleted.has(uid) || !anyReadable) return [];
		const lost = damaged(mail, needed) || mail.unparsable === Infinity;
		const own = lost || !!mail.damage || !!mail.unparsable;
		// Nobody knows whether a message is unread if its flags are missing for 90 seconds.
		const unknown =
			unread && mail.damage?.parts.includes('flags') && mail.damage.until - at > 1.5 * minute;
		if (!found.length) return (filtered && own) || unknown ? [] : wrong('missing');
		if (lost && !found[0].contentSkipped) return wrong('unreadable but complete');
		return !own && found[0].contentSkipped ? wrong('readable but skipped') : [];
	});
}

const reset = () => {
	vi.useRealTimers();
	server.mails.clear();
	server.outages.length = 0;
	server.clients.clear();
};
afterEach(reset);

it.each([true, false])(
	'loads a message again although the only other one is damaged (closes connection: %s)',
	async (closes) => {
		vi.useFakeTimers({ now: 0 });
		server.mails.set(1, { damage: { parts: everything, until: Infinity, closes } });
		server.mails.set(2, { damage: { parts: everything, until: 3 * minute, closes } });
		const { rows, stop } = start({ options: body }, 3, 1);
		await wait(3);
		expect(rows).toEqual([]);
		await wait(3);
		expect(rows).toMatchObject([{ uid: 2, textPlain: 'Text 2' }]);
		await stop();
	},
);
it('random failures neither lose nor repeat a message', async () => {
	const [first, count] = (process.env.RETRY_SEEDS ?? '1,1000').split(',').map(Number);
	const wrong: string[] = [];
	for (let seed = first; seed < first + count; seed++) {
		wrong.push(...(await simulate(seed)));
		reset();
	}
	expect(wrong).toEqual([]);
}, 600000);
