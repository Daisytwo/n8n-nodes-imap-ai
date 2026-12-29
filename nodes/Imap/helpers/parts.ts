import type { MessageStructureObject, ImapFlow } from 'imapflow';
import { Readable } from 'node:stream';

export interface Part {
	part: string;
	filename: string;
	contentType: string;
	size?: number;
	inline: boolean;
	/** A picture that belongs to the HTML text, such as a logo in a signature. */
	embedded?: boolean;
	charset?: string;
}
export interface PartFilter {
	filename?: string;
	mimeType?: string;
	part?: string;
	ignoreEmbedded?: boolean;
}

/** Files of a message. With `nested`, also those inside of forwarded messages. */
export function parts(
	node?: MessageStructureObject,
	nested = false,
	parent?: MessageStructureObject,
): Part[] {
	if (!node) return [];
	const inside = () => (node.childNodes || []).flatMap((child) => parts(child, nested, node));
	const filename = node.dispositionParameters?.filename || node.parameters?.name || '';
	const contentType = node.type.toLowerCase();
	const disposition = node.disposition?.toLowerCase();
	if (
		disposition === 'attachment' ||
		filename ||
		contentType === 'text/calendar' ||
		contentType === 'application/ics' ||
		contentType === 'application/icalendar' ||
		contentType === 'message/rfc822'
	)
		return [
			{
				part: node.part || '1',
				...(node.parameters?.charset ? { charset: node.parameters.charset } : {}),
				filename,
				contentType,
				size: node.size,
				inline: disposition === 'inline',
				...(isEmbedded(contentType, disposition, node.id, parent?.type) ? { embedded: true } : {}),
			},
			...(nested ? inside() : []),
		];
	return inside();
}

/** Only a multipart/related message refers to its pictures by their Content-ID. */
export function isEmbedded(type: string, disposition?: string, id?: string, parent?: string) {
	return (
		!!id &&
		type.toLowerCase().startsWith('image/') &&
		disposition?.toLowerCase() !== 'attachment' &&
		parent?.toLowerCase() === 'multipart/related'
	);
}

function matchesMime(actual: string, pattern: string) {
	const wanted = pattern.trim().toLowerCase();
	const type = actual.toLowerCase();
	if (['', '*', '*/*'].includes(wanted)) return true;
	return wanted.endsWith('/*') ? type.startsWith(wanted.slice(0, -1)) : type === wanted;
}
// Some senders compose umlauts from a letter and a separate accent.
const plain = (text: string) => text.normalize('NFC').toLowerCase();

export function matching<T extends Omit<Part, 'inline'>>(list: T[], filter: PartFilter): T[] {
	// An expression can deliver the part as a number.
	const numbers = String(filter.part ?? '')
		.split(',')
		.map((x) => x.trim())
		.filter(Boolean);
	return list.filter(
		(a) =>
			(!filter.filename || plain(a.filename).includes(plain(filter.filename))) &&
			matchesMime(a.contentType, filter.mimeType ?? '') &&
			(!numbers.length || numbers.includes(a.part)) &&
			!(filter.ignoreEmbedded && a.embedded),
	);
}

export class DownloadLimitError extends Error {}

export class Budget {
	constructor(public remaining: number) {}
	check(bytes: number) {
		if (bytes > this.remaining)
			throw new DownloadLimitError('Download size limit exceeded. Select fewer messages or parts.');
	}
	take(bytes: number) {
		this.check(bytes);
		this.remaining -= bytes;
	}
	async stream(client: ImapFlow, uid: number, part?: string) {
		const file = await client.download(String(uid), part, {
			uid: true,
			maxBytes: this.remaining + 1,
		});
		if (!file?.content) throw new Error('Message part unavailable');
		const budget = this;
		return Readable.from(
			(async function* () {
				for await (const chunk of file.content) {
					budget.take(chunk.length);
					yield chunk;
				}
			})(),
			{ objectMode: false },
		);
	}
}
