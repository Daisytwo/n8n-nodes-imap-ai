import type { ImapFlow } from 'imapflow';
import { LocalFailure } from './errors';
import { chunks } from './policy';

const limit = 5;

/**
 * Whether the server delivers any other message. As long as it does not, a damaged message looks
 * the same as a server that is partly down. The choice is random, because the other message may be
 * damaged as well.
 */
async function delivers(client: ImapFlow, uid: number): Promise<boolean> {
	const own = await client.fetchOne(String(uid), { uid: true }, { uid: true });
	// It was moved or deleted in the meantime.
	if (!own) return true;
	const others = ((client.mailbox && client.mailbox.exists) || 1) - 1;
	if (!others) return false;
	const choice = 1 + Math.floor(Math.random() * others);
	const other = await client.fetchOne(String(choice < own.seq ? choice : choice + 1), {
		uid: true,
		envelope: true,
		source: { start: 0, maxLength: 1024 },
	});
	return !!other && !!other.source?.length;
}

/**
 * Finds a message that nobody can read, so that it does not hold back every later arrival. After a
 * failure of the server, new messages are loaded one by one to find the damaged one.
 */
export class Attempts {
	private readonly loading = new Map<number, number>();
	private readonly evaluating = new Map<number, number>();
	private client?: ImapFlow;
	private validity = '';
	private single = false;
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
		this.single = false;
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
		this.solved ||= this.gaveUp(uid);
	}
	/** Load messages from the server. */
	async load<T>(uids: number[], work: () => Promise<T>): Promise<T> {
		const [uid] = uids;
		const last = uids.length === 1 && this.loading.get(uid) === limit - 1;
		if (last && this.client && !(await delivers(this.client, uid)))
			throw new LocalFailure('The server delivers no message of this folder.');
		try {
			return await work();
		} catch (error) {
			this.single = true;
			if (uids.length === 1) this.failed(this.loading, uid);
			throw error;
		}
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
