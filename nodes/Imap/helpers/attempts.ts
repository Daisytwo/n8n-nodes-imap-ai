import { chunks } from './policy';

const limit = 5;

/**
 * Finds a message that the server cannot deliver. After a failure, new messages are read one by
 * one, so that the damaged one is known and does not hold back every later arrival.
 */
export class Attempts {
	private readonly failed = new Map<number, number>();
	private validity = '';
	private single = false;
	private solved = false;

	/** UIDs of another folder generation belong to other messages. */
	start(validity: string) {
		if (validity !== this.validity) this.reset();
		this.validity = validity;
	}
	reset() {
		this.failed.clear();
		this.single = false;
	}
	gaveUp(uid: number) {
		return (this.failed.get(uid) ?? 0) >= limit;
	}
	giveUp(uid: number) {
		this.failed.set(uid, limit);
		this.solved = true;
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
	async read<T>(uids: number[], load: () => Promise<T>): Promise<T> {
		try {
			return await load();
		} catch (error) {
			this.single = true;
			if (uids.length === 1) {
				const [uid] = uids;
				const count = (this.failed.get(uid) ?? 0) + 1;
				if (count >= limit) this.giveUp(uid);
				else this.failed.set(uid, count);
			}
			throw error;
		}
	}
}
