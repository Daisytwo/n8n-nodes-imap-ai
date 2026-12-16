import { buffer } from 'node:stream/consumers';
import type { ImapFlow, MessageStructureObject } from 'imapflow';
import { simpleParser } from '../vendor';
import { htmlText, type TextLinks } from './htmlText';
import { previewPart, type Budget } from './parts';

/** Text of the covering letter without downloading attachments. */
export async function previewText(
	client: ImapFlow,
	budget: Budget,
	uid: number,
	structure: MessageStructureObject | undefined,
	links: TextLinks,
): Promise<string> {
	const part = previewPart(structure);
	if (!part) return '';
	const bytes = await buffer(await budget.stream(client, uid, part.part || '1'));
	if (part.type.toLowerCase() !== 'text/html') return bytes.toString('utf8');
	if (links !== 'all') return htmlText(bytes.toString('utf8'), links);
	const parsed = await simpleParser(
		Buffer.concat([Buffer.from('Content-Type: text/html; charset=utf-8\r\n\r\n'), bytes]),
	);
	return parsed.text || '';
}
