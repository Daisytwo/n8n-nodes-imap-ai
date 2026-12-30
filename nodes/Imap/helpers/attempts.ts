import type { ImapFlow } from 'imapflow';
import { LocalFailure } from './errors';
import { chunks } from './policy';

const limit = 5;

/**
 * Finds a message that nobody can read, so that it does not hold back every later arrival. After a
 * failure of the server, new messages are loaded one by one to find the damaged one.
 */
export class Attempts {
	private readonly loading = new Map<number, number>();
	private readonly evaluating = new Map<number, number>();
	private readonly asking = new Map<number, number>();
	private client?: ImapFlow;
	private validity = '';
	private single = false;
	private unchecked = false;
	private turn = 0;
	private solved = false;

	/** Call this for every new connection. UIDs of another folder generation name other messages. */
	start(client: ImapFlow) {
		this.client = client;
		const validity = client.mailbox ? String(client.mailbox.uidValidity) : '';
		if (validity !== this.validity) this.reset();
		this.validity = validity;
	}
	reset() {
		this.loading.clear();
		this.evaluating.clear();
		this.asking.clear();
		this.single = false;
		this.unchecked = false;
		this.turn = 0;
	}
	gaveUp(uid: number) {
		return [this.loading, this.evaluating].some((failed) => (failed.get(uid) ?? 0) >= limit);
	}
	/** Whether a message was given up since the last call, so the next attempt can succeed. */
	progress() {
		const { solved } = this;
		this.solved = false;
		return solved;
	}
	groups(uids: number[]) {
		return chunks(
			uids.filter((uid) => !this.gaveUp(uid)),
			this.single ? 1 : 100,
		);
	}
	private failed(count: Map<number, number>, uid: number) {
		count.set(uid, (count.get(uid) ?? 0) + 1);
		this.solved ||= count.get(uid) === limit;
	}
	/**
	 * Whether the server delivers any other message. As long as it does not, a damaged message looks
	 * the same as a server that is partly down. This starts with the newest message and continues
	 * with older ones, because others may be damaged as well.
	 */
	private async delivers(client: ImapFlow, uid: number): Promise<boolean> {
		const own = await client.fetchOne(String(uid), { uid: true }, { uid: true });
		// It was moved or deleted in the meantime.
		if (!own) return true;
		const others = ((client.mailbox && client.mailbox.exists) || 1) - 1;
		for (let i = 0; i < Math.min(others, 3) && client.usable; i++) {
			const choice = others - (this.turn % others);
			const query = { uid: true, envelope: true, source: { start: 0, maxLength: 1024 } };
			const other = await client
				.fetchOne(String(choice < own.seq ? choice : choice + 1), query)
				.catch(() => false as const);
			if (other && other.source?.length) return true;
			this.turn++;
		}
		return false;
	}
	/** Load messages from the server. */
	async load<T>(uids: number[], work: () => Promise<T>, count = this.loading): Promise<T> {
		const { client } = this;
		const [uid] = uids;
		const last = uids.length === 1 && count.get(uid) === limit - 1;
		// A message is only given up while others can be read. This is checked first, because a
		// failed attempt can close the connection. The attempt itself never depends on the result.
		let works = true;
		if (last && client) {
			works = !this.unchecked && (await this.delivers(client, uid).catch(() => false));
			// The check can also close the connection. Then the next attempt goes without it.
			this.unchecked = !works && !client.usable;
		}
		try {
			const result = await work();
			count.delete(uid);
			return result;
		} catch (error) {
			this.single = true;
			if (!works) throw new LocalFailure('A message could not be loaded, and no other one either.');
			if (uids.length === 1) this.failed(count, uid);
			throw error;
		}
	}
	/** Load something else about a message that was given up, or undefined if that fails as often. */
	async ask<T>(uid: number, work: () => Promise<T>): Promise<T | undefined> {
		if ((this.asking.get(uid) ?? 0) >= limit) return undefined;
		return await this.load([uid], work, this.asking);
	}
	/** Evaluate a message that the server delivered. */
	async evaluate<T>(uid: number, work: () => Promise<T>): Promise<T> {
		try {
			return await work();
		} catch {
			this.failed(this.evaluating, uid);
			throw new LocalFailure(`UID ${uid} could not be read.`);
		}
	}
}
