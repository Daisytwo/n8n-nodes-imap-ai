import type { AddressObject, Attachment as MailAttachment, EmailAddress } from 'mailparser';
import type { IBinaryKeyData, IExecuteFunctions, ITriggerFunctions } from 'n8n-workflow';
import { plainHeaders } from './headerInfo';
import { htmlText, type TextLinks } from './htmlText';
import { parseMessage } from './message';
import { isEmbedded, matching, type PartFilter } from './parts';

/**
 * Ergebnis-Shape einer geparsten Email — optimiert darauf, dass ein
 * LLM damit arbeiten kann: flache, sprechende Feldnamen, ISO-Dates,
 * getrennte Blöcke für Meta / Text / HTML / Attachments.
 */
export interface ParsedEmailJson {
	uid: number;
	messageId?: string;
	subject?: string;
	from?: { address: string; name?: string }[];
	to?: { address: string; name?: string }[];
	cc?: { address: string; name?: string }[];
	bcc?: { address: string; name?: string }[];
	replyTo?: { address: string; name?: string }[];
	date?: string;
	textPlain?: string;
	textHtml?: string;
	headers?: Record<string, string>;
	attachments?: Array<{
		/** Number of the IMAP part, for example to download it later */
		part: string;
		filename: string | undefined;
		contentType: string;
		size: number;
		/** A picture that belongs to the HTML text, such as a logo in a signature */
		embedded?: boolean;
		/** Index in der Binary-Data — Key lautet `attachment_<index>` */
		binaryKey?: string;
	}>;
	flags?: string[];
}

/**
 * Convert `AddressObject | AddressObject[]` aus mailparser in flaches Array.
 */
function flattenAddresses(
	input?: AddressObject | AddressObject[],
): { address: string; name?: string }[] | undefined {
	const out: { address: string; name?: string }[] = [];
	const add = (list: EmailAddress[]) => {
		for (const { address, name, group } of list) {
			if (out.length === 1000) return;
			// A group such as "Team: a@example.org, b@example.org;" only has members.
			if (group) add(group);
			else if (address) out.push({ address, name: name || undefined });
		}
	};
	for (const { value } of [input ?? []].flat()) add(value);
	return out.length ? out : undefined;
}

/**
 * Filter für Dateiname, MIME-Typ und dekodierte Dateigröße.
 */
export interface AttachmentFilter extends PartFilter {
	maxSizeMB?: number;
}

function describe(a: MailAttachment) {
	const contentType = a.contentType || 'application/octet-stream';
	const parent = a.related ? 'multipart/related' : undefined;
	return {
		part: a.partId ?? '1',
		filename: a.filename,
		contentType,
		size: a.size,
		...(isEmbedded(contentType, a.contentDisposition, a.cid, parent) ? { embedded: true } : {}),
	};
}

/** Replace references to embedded pictures by their content, as in all versions before 3. */
function withImages(html: string, attachments: MailAttachment[]) {
	const images = new Map<string, MailAttachment>();
	for (const image of attachments)
		if (image.cid && !images.has(image.cid) && /^image\/\w+$/i.test(image.contentType))
			images.set(image.cid, image);
	let remaining = 20 * 1024 * 1024;
	return html.replace(/\bcid:([^'"\s]{1,256})/g, (reference, cid: string) => {
		const image = images.get(cid);
		const length = image ? Math.ceil(image.size / 3) * 4 : 0;
		if (!image || length > remaining) return reference;
		remaining -= length;
		return `data:${image.contentType};base64,${image.content.toString('base64')}`;
	});
}

type ParseOptions = {
	includeAttachments?: boolean;
	attachmentFilter?: AttachmentFilter;
	includeHeaders?: boolean;
	/** All header values as decoded text instead of partly structured ones. */
	plainHeaders?: boolean;
	/** Pictures as data in the HTML instead of references to their Content-ID. */
	embedImages?: boolean;
	flags?: string[];
	textLinks?: TextLinks;
};
type EmailFile = { key: string; name: string; contentType: string; content: Buffer };

/** Parse a raw message. Its files are not stored in n8n yet. */
export async function readEmail(
	raw: Buffer,
	uid: number,
	options: ParseOptions = {},
): Promise<{ json: ParsedEmailJson; files: EmailFile[] }> {
	const parsed = await parseMessage(raw, (html) => htmlText(html, options.textLinks ?? 'all'));

	const json: ParsedEmailJson = {
		uid,
		messageId: parsed.messageId,
		subject: parsed.subject,
		from: flattenAddresses(parsed.from),
		to: flattenAddresses(parsed.to),
		cc: flattenAddresses(parsed.cc),
		bcc: flattenAddresses(parsed.bcc),
		replyTo: flattenAddresses(parsed.replyTo),
		date: parsed.date ? parsed.date.toISOString() : undefined,
		textPlain: parsed.text,
		textHtml:
			parsed.html && options.embedImages
				? withImages(parsed.html, parsed.attachments)
				: parsed.html,
		flags: options.flags,
	};

	if (options.includeHeaders) {
		if (options.plainHeaders) json.headers = plainHeaders(raw);
		else {
			const headers: Record<string, string> = {};
			for (const [k, v] of parsed.headers) {
				headers[k] = typeof v === 'string' ? v : JSON.stringify(v);
			}
			json.headers = headers;
		}
	}

	const files: EmailFile[] = [];
	if (options.includeAttachments && parsed.attachments.length) {
		const { maxSizeMB, ...filter } = options.attachmentFilter ?? {};
		json.attachments = [];
		for (const att of parsed.attachments) {
			if (maxSizeMB && att.size > maxSizeMB * 1024 * 1024) continue;
			const meta = describe(att);
			if (!matching([{ ...meta, filename: meta.filename ?? '' }], filter).length) continue;
			const key = `attachment_${files.length}`;
			files.push({
				key,
				name: att.filename || key,
				contentType: meta.contentType,
				content: att.content,
			});
			json.attachments.push({ ...meta, binaryKey: key });
		}
	} else if (parsed.attachments.length) {
		// Meta nur, kein Binary
		json.attachments = parsed.attachments.map(describe);
	}
	return { json, files };
}

/** Store the files of a message in n8n. */
export async function storeFiles(
	{ helpers }: IExecuteFunctions | ITriggerFunctions,
	files: EmailFile[],
): Promise<IBinaryKeyData | undefined> {
	const binary: IBinaryKeyData = {};
	for (const { key, name, contentType, content } of files)
		binary[key] = await helpers.prepareBinaryData(content, name, contentType);
	return files.length ? binary : undefined;
}

/**
 * Parst einen Raw-Email-Buffer (RFC822) und packt das Ergebnis plus
 * optional die Attachments in n8n-Binary-Data.
 */
export async function parseRawEmail(
	context: IExecuteFunctions | ITriggerFunctions,
	raw: Buffer,
	uid: number,
	options: ParseOptions = {},
): Promise<{ json: ParsedEmailJson; binary?: IBinaryKeyData }> {
	const { json, files } = await readEmail(raw, uid, options);
	return { json, binary: await storeFiles(context, files) };
}
