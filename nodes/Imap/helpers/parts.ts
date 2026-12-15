import type { MessageStructureObject, ImapFlow } from 'imapflow';
import { Readable } from 'node:stream';
export interface Part {
	part: string;
	filename: string;
	contentType: string;
	size?: number;
	inline: boolean;
	charset?: string;
}
export function parts(node?: MessageStructureObject): Part[] {
	if (!node) return [];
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
			},
		];
	return (node.childNodes || []).flatMap(parts);
}
export function matching(list: Part[], filter: { filename?: string; mimeType?: string }) {
	const mime = filter.mimeType?.toLowerCase();
	return list.filter(
		(a) =>
			(!filter.filename || a.filename.toLowerCase().includes(filter.filename.toLowerCase())) &&
			(!mime ||
				(mime.endsWith('/*')
					? a.contentType.startsWith(mime.slice(0, -1))
					: a.contentType === mime)),
	);
}
export class DownloadLimitError extends Error {}

export class Budget {
	constructor(public remaining: number) {}
	take(bytes: number) {
		if (bytes > this.remaining)
			throw new DownloadLimitError('Download size limit exceeded. Select fewer messages or parts.');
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

// A forwarded message or a named text attachment is not the covering letter.
export function previewPart(node?: MessageStructureObject): MessageStructureObject | undefined {
	if (
		!node ||
		node.disposition?.toLowerCase() === 'attachment' ||
		node.parameters?.name ||
		node.dispositionParameters?.filename ||
		node.type === 'message/rfc822'
	)
		return;
	if (['text/plain', 'text/html'].includes(node.type.toLowerCase())) return node;
	const candidates = (node.childNodes || []).map(previewPart);
	return (
		candidates.find((child) => child?.type.toLowerCase() === 'text/plain') ??
		candidates.find(Boolean)
	);
}
