import type { FetchMessageObject, ImapFlow, MessageStructureObject } from 'imapflow';
import { simpleParser } from '../vendor';
import { htmlText, type TextLinks } from './htmlText';
import type { Budget } from './parts';

type Node = MessageStructureObject;
/** One text, versions of the same text in order of preference, or texts that follow each other. */
type Letter = { node: Node } | { versions: Letter[] } | { sequence: Letter[] };

const maxTexts = 20;
const number = (node: Node) => node.part || '1';
const isPlain = (letter: Letter): boolean =>
	'node' in letter
		? letter.node.type.toLowerCase() === 'text/plain'
		: 'sequence' in letter && letter.sequence.every(isPlain);

/** The covering letter. A forwarded message or a named text attachment is not part of it. */
export function letter(node?: Node, count = { texts: 0 }): Letter | undefined {
	if (
		!node ||
		count.texts >= maxTexts ||
		node.disposition?.toLowerCase() === 'attachment' ||
		node.parameters?.name ||
		node.dispositionParameters?.filename ||
		node.type.toLowerCase() === 'message/rfc822'
	)
		return;
	const type = node.type.toLowerCase();
	if (type === 'text/plain' || type === 'text/html') {
		count.texts++;
		return { node };
	}
	const texts = (node.childNodes ?? []).flatMap((child) => letter(child, count) ?? []);
	if (texts.length < 2) return texts[0];
	return type === 'multipart/alternative'
		? { versions: [...texts.filter(isPlain), ...texts.filter((x) => !isPlain(x))] }
		: { sequence: texts };
}

/** Put the letter together from the loaded texts and note those that are still missing. */
function read(part: Letter, loaded: Map<string, string>, missing: Node[]): string {
	if ('node' in part) {
		const text = loaded.get(number(part.node));
		if (text === undefined) missing.push(part.node);
		return text ?? '';
	}
	if ('sequence' in part)
		return part.sequence
			.map((x) => read(x, loaded, missing))
			.filter((x) => x.trim())
			.join('\n');
	for (const version of part.versions) {
		const known = missing.length;
		const text = read(version, loaded, missing);
		// Some senders leave the plain version blank.
		if (text.trim() || missing.length > known) return text;
	}
	return '';
}

/** Decode a text part like the parser of whole messages, including format=flowed. */
async function decode(node: Node, bytes: Buffer, links: TextLinks): Promise<string> {
	const { charset = '', format = '', delsp = '' } = node.parameters ?? {};
	const type = node.type.toLowerCase();
	// Servers such as Dovecot report us-ascii for a text part that declares no charset.
	const known = /^[\w.:()+-]{1,60}$/.test(charset) && !/^(?:us-)?ascii$/i.test(charset);
	const { html, text } = await simpleParser(
		Buffer.concat([
			Buffer.from(
				`Content-Type: ${type}; charset="${known ? charset : 'utf-8'}"` +
					(format.toLowerCase() === 'flowed' ? '; format=flowed' : '') +
					(delsp.toLowerCase() === 'yes' ? '; delsp=yes' : '') +
					'\r\nContent-Transfer-Encoding: ' +
					(/^(?:base64|quoted-printable)$/i.test(node.encoding ?? '') ? node.encoding : '8bit') +
					'\r\n\r\n',
			),
			bytes,
		]),
		{ keepCidLinks: true, skipHtmlToText: true, skipTextToHtml: true },
	);
	return type === 'text/html' ? htmlText(html || '', links) : (text ?? '');
}

type Message = Pick<FetchMessageObject, 'uid' | 'bodyStructure'>;
type Entry = {
	uid: number;
	letter: Letter;
	loaded: Map<string, string>;
	missing: Node[];
	/** Whether only the beginning of a part was loaded. */
	cut: boolean;
	whole: boolean;
};
const beginning = 128 * 1024;

/**
 * Texts of the covering letters without attachments. Messages with the same structure share one
 * request. With `enough`, only the beginning of a long part is loaded unless it asks for more.
 */
export async function previews(
	client: ImapFlow,
	budget: Budget,
	messages: Message[],
	links: TextLinks,
	enough?: (text: string) => boolean,
): Promise<Map<number, string>> {
	const result = new Map<number, string>();
	let open = messages.flatMap(({ uid, bodyStructure }): Entry[] => {
		const text = letter(bodyStructure);
		if (!text) return [];
		return [{ uid, letter: text, loaded: new Map(), missing: [], cut: false, whole: !enough }];
	});
	while (open.length) {
		const requests = new Map<string, Entry[]>();
		open = open.filter((entry) => {
			entry.missing = [];
			const text = read(entry.letter, entry.loaded, entry.missing);
			if (!entry.missing.length) {
				if (!entry.cut || enough?.(text)) {
					result.set(entry.uid, text);
					return false;
				}
				// The beginning was not enough, for example because of a long style sheet.
				Object.assign(entry, { cut: false, whole: true, loaded: new Map() });
				read(entry.letter, entry.loaded, entry.missing);
			}
			const key = JSON.stringify([entry.whole, entry.missing.map(number)]);
			requests.set(key, [...(requests.get(key) ?? []), entry]);
			return true;
		});
		for (const entries of requests.values()) await load(client, budget, entries, links);
	}
	return result;
}

/** Load the missing parts of messages with the same structure. */
async function load(client: ImapFlow, budget: Budget, entries: Entry[], links: TextLinks) {
	const [{ missing, whole }] = entries;
	const maxLength = whole ? budget.remaining + 1 : beginning;
	const sizes = entries.flatMap((entry) => entry.missing.map((node) => node.size ?? 0));
	budget.check(sizes.reduce((sum, size) => sum + Math.min(size, maxLength), 0));
	const byUid = new Map(entries.map((entry) => [entry.uid, entry]));
	for await (const message of client.fetch(
		[...byUid.keys()],
		{ uid: true, bodyParts: missing.map((node) => ({ key: number(node), maxLength })) },
		{ uid: true },
	)) {
		const entry = byUid.get(message.uid);
		for (const node of entry?.missing ?? []) {
			const bytes = message.bodyParts?.get(number(node)) ?? Buffer.alloc(0);
			// Some servers report wrong sizes.
			budget.take(bytes.length);
			entry!.cut ||= !whole && bytes.length >= maxLength;
			entry!.loaded.set(number(node), await decode(node, bytes, links));
		}
	}
	// A message that was removed meanwhile has no text.
	for (const { loaded, missing: nodes } of entries)
		for (const node of nodes) if (!loaded.has(number(node))) loaded.set(number(node), '');
}
