import type { MessageStructureObject, ImapFlow } from 'imapflow';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { simpleParser } from '../vendor';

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

/**
 * Files of a message. Those without a name come last, so that they never renumber the others. With
 * `every`, also all other parts that Get lists, such as a file inside of a forwarded message.
 */
export function parts(root?: MessageStructureObject, every = false): Part[] {
	const named: Part[] = [];
	const unnamed: Part[] = [];
	const visit = (node: MessageStructureObject, parent = '') => {
		const inside = node.childNodes ?? [];
		const filename = node.dispositionParameters?.filename || node.parameters?.name || '';
		const contentType = node.type.toLowerCase();
		const disposition = node.disposition?.toLowerCase();
		const known =
			disposition === 'attachment' ||
			!!filename ||
			contentType === 'text/calendar' ||
			contentType === 'application/ics' ||
			contentType === 'application/icalendar' ||
			contentType === 'message/rfc822';
		const other = every
			? !isContent(contentType, disposition)
			: isUnnamedFile(contentType, node.id, parent);
		if (known || (other && !inside.length))
			(known ? named : unnamed).push({
				part: node.part || '1',
				...(node.parameters?.charset ? { charset: node.parameters.charset } : {}),
				filename,
				contentType,
				size: node.size,
				inline: disposition === 'inline',
				...(isEmbedded(contentType, disposition, node.id, parent) ? { embedded: true } : {}),
			});
		if (!known || every) for (const child of inside) visit(child, contentType);
	};
	if (root) visit(root);
	return [...named, ...unnamed];
}

/**
 * For Get, everything is a file but the text of a message and what holds its parts together. An
 * unknown disposition means the same as "attachment".
 */
function isContent(type: string, disposition: string | undefined) {
	if (type.startsWith('multipart/')) return true;
	const isText = ['text/plain', 'text/html', 'message/delivery-status'].includes(type);
	return isText && (!disposition || disposition === 'inline');
}
/**
 * Mail programs show files without a name as well. Other parts without one belong to the text or to
 * the message itself, such as another version of the text, an embedded picture or a signature.
 */
function isUnnamedFile(type: string, id: string | undefined, parent: string) {
	if (type === 'application/pdf') return true;
	if (/^(?:text|message|multipart)\/|\/(?:pgp-|(?:x-)?pkcs7-)signature$/.test(type)) return false;
	if (type.startsWith('image/') && id) return false;
	return !/^multipart\/(?:alternative|related|encrypted|report)$/.test(parent);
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

/** How a part is encoded. A forwarded message can have the same number as its only part. */
function encodingOf(node: MessageStructureObject | undefined, part: string): string | undefined {
	if (!node) return undefined;
	if (!node.type.startsWith('multipart/') && (node.part || '1') === part) return node.encoding;
	for (const child of node.childNodes ?? []) {
		const encoding = encodingOf(child, part);
		if (encoding) return encoding;
	}
	return undefined;
}
const isEncoded = (encoding?: string) => /^(?:base64|quoted-printable)$/i.test(encoding ?? '');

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
	/** With the structure of the message, a part is decoded even if the server has no header for it. */
	async stream(
		client: ImapFlow,
		uid: number,
		part?: string,
		structure?: MessageStructureObject,
	): Promise<Readable> {
		const file = await client.download(String(uid), part, {
			uid: true,
			maxBytes: this.remaining + 1,
		});
		if (!file?.content) throw new Error('Message part unavailable');
		const budget = this;
		const content = Readable.from(
			(async function* () {
				for await (const chunk of file.content) {
					budget.take(chunk.length);
					yield chunk;
				}
			})(),
			{ objectMode: false },
		);
		// The library decodes by the header of the part, but some servers return that of its container.
		const encoding = part && encodingOf(structure, part);
		if (!encoding || !isEncoded(encoding) || isEncoded(file.meta?.encoding)) return content;
		const header = `Content-Type: application/octet-stream\r\nContent-Transfer-Encoding: ${encoding}`;
		const { attachments } = await simpleParser(
			Buffer.concat([Buffer.from(header + '\r\n\r\n'), await buffer(content)]),
		);
		return Readable.from([attachments[0].content], { objectMode: false });
	}
}
