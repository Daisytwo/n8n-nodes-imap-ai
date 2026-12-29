import { buffer } from 'node:stream/consumers';
import type { Attachment, AttachmentStream, MessageText } from 'mailparser';
import { MailParser } from '../vendor';
import { headerList } from './headerInfo';

type TextNode = { contentType?: string; textContent?: string; children: TextNode[] };
/** Members of the library that its types leave out. The bundled version does not change. */
type Internals = { tree: TextNode; hasText: boolean; getTextContent(): MessageText };

const hasPlainText = (node: TextNode): boolean =>
	node.contentType === 'text/plain' ? !!node.textContent?.trim() : node.children.some(hasPlainText);

/** Give every HTML part without a plain version one. Returns whether there was any. */
function addPlainVersions(node: TextNode, convert: (html: string) => string): boolean {
	if (node.contentType === 'multipart/alternative') {
		if (hasPlainText(node)) return false;
		// Some senders add a blank plain version.
		node.children = node.children.filter((child) => child.contentType !== 'text/plain');
	}
	if (node.contentType !== 'text/html' || !node.textContent)
		return node.children.map((child) => addPlainVersions(child, convert)).some(Boolean);
	const html = { contentType: node.contentType, textContent: node.textContent, children: [] };
	const plain = { contentType: 'text/plain', textContent: convert(html.textContent), children: [] };
	Object.assign(node, {
		contentType: 'multipart/alternative',
		textContent: undefined,
		children: [plain, html],
	});
	return true;
}

/**
 * Read a whole message. The library alone has no text for HTML that comes with a file or a
 * picture, and it converts HTML without a limit, so `convert` does that for every HTML part.
 */
export async function parseMessage(raw: Buffer, convert: (html: string) => string) {
	const parser = new MailParser({ checksumAlgo: false, skipHtmlToText: true });
	const internals = parser as unknown as Internals;
	const combine = internals.getTextContent.bind(parser);
	internals.getTextContent = () => {
		if (addPlainVersions(internals.tree, convert)) internals.hasText = true;
		return combine();
	};
	const attachments: Attachment[] = [];
	parser.end(raw);
	for await (const data of parser as AsyncIterable<AttachmentStream | MessageText>) {
		if (data.type !== 'attachment') continue;
		const content = await buffer(data.content);
		data.release?.();
		attachments.push({ ...data, content, size: content.length, checksum: '', release: null });
	}
	// The library replaces an unreadable date by the current time.
	const date = headerList(raw).find(({ name }) => name === 'date')?.value ?? '';
	return {
		attachments,
		headers: parser.headers || new Map<string, never>(),
		messageId: parser.messageId,
		subject: parser.subject,
		from: parser.from,
		to: parser.to,
		cc: parser.cc,
		bcc: parser.bcc,
		replyTo: parser.replyTo,
		date: Number.isFinite(Date.parse(date)) ? parser.date : undefined,
		text: parser.text || undefined,
		html: parser.html || undefined,
	};
}
