import type { IExecuteFunctions, IDataObject, INodeExecutionData } from 'n8n-workflow';
import type { ImapFlow, FetchMessageObject, SearchObject } from 'imapflow';
import { simpleParser } from '../../vendor';
import { confirmMessageId, namesEmails, type Email, type EmailRef } from '../../helpers/email';
import { missingMessage } from '../../helpers/errors';
import { buildSearchQuery, type Filters } from '../../helpers/search';
import { Budget, parts, matching } from '../../helpers/parts';
import {
	allowed,
	integer,
	select,
	jsonSafe,
	checkFolder,
	names,
	chunks,
	type Policy,
} from '../../helpers/policy';
import {
	headerInfo,
	plainHeaders,
	wantsHeaderInfo,
	type HeaderOptions,
} from '../../helpers/headerInfo';
import { parseRawEmail } from '../../helpers/parser';
import type { TextLinks } from '../../helpers/htmlText';
import { previews } from '../../helpers/preview';
import { withoutQuotes } from '../../helpers/quotes';
import { nodeVersion } from '../../helpers/version';
import { setFlags } from './write';

export interface ReadOptions extends HeaderOptions {
	limit?: number;
	offset?: number;
	newestFirst?: boolean;
	includeBody?: boolean;
	includeHeaders?: boolean;
	includeAttachments?: boolean;
	markAsRead?: boolean;
	format?: string;
	stripHtml?: boolean;
	stripQuotes?: boolean;
	stripSignature?: boolean;
	maxTextLength?: number;
	textLinks?: TextLinks;
	otherFolders?: string;
	embedImages?: boolean;
	includeSent?: boolean;
}
/** What the Output field of version 4 returns, in terms of the options of older versions. */
const outputs: Record<string, Pick<ReadOptions, 'format' | 'includeBody'>> = {
	preview: { format: 'compact' },
	details: { format: 'metadata' },
	text: { format: 'standard', includeBody: true },
	full: { format: 'full' },
	raw: { format: 'raw' },
};
function readOptions(ctx: IExecuteFunctions, i: number, op: string): ReadOptions {
	const options = ctx.getNodeParameter('options', i, {}) as ReadOptions;
	if (nodeVersion(ctx) < 4 || op === 'count') return options;
	const chosen = String(ctx.getNodeParameter('output', i, op === 'get' ? 'text' : 'preview'));
	if (!Object.keys(outputs).includes(chosen)) throw new Error(`Unknown output "${chosen}"`);
	return { ...options, ...outputs[chosen] };
}
type Hit = { uid: number; mailbox: string; uidValidity: string; arrival: number };
export function cleanText(text: string, o: ReadOptions) {
	if (
		!o.stripQuotes &&
		!o.stripSignature &&
		o.maxTextLength === undefined &&
		o.format !== 'compact'
	)
		return text;
	let s = text.replace(/\r\n/g, '\n');
	if (o.stripQuotes) s = withoutQuotes(s);
	if (o.stripSignature) s = s.split(/^-- ?$/m)[0];
	s = s.trim();
	const cut = s.slice(0, textLength(o));
	// Half an emoji at the end would not be valid in JSON.
	return cut.length < s.length ? cut.replace(/[\uD800-\uDBFF]$/, '') : cut;
}
function textLength(o: ReadOptions) {
	const all = 10000000;
	return integer(o.maxTextLength ?? (o.format === 'compact' ? 500 : all), 'Text length', 1, all);
}
export async function collect(
	client: ImapFlow,
	folders: string[],
	/** One query for all folders, or one for each. Folders without a query are left out. */
	query: SearchObject | ((folder: string) => SearchObject | undefined),
	f: Filters,
	o: ReadOptions,
	limit: number,
	countOnly = false,
) {
	const hits: Hit[] = [];
	const offset = integer(o.offset ?? 0, 'Offset', 0, 10000000);
	const direction = o.newestFirst === false ? 1 : -1;
	const exact = !!(f.hasAttachment || f.filename || f.mimeType);
	const multi = folders.length > 1;
	let count = 0;
	for (const mailbox of folders) {
		const criteria = typeof query === 'function' ? query(mailbox) : query;
		if (!criteria) continue;
		const box = await select(client, mailbox);
		const uidValidity = String(box.uidValidity);
		const ids = await client.search(criteria, { uid: true });
		if (!ids) throw new Error('The server rejected the IMAP search');
		if (countOnly && !exact) {
			count += ids.length;
			continue;
		}
		ids.sort((a, b) => direction * (a - b));
		if (!exact && !multi) {
			for (const uid of ids.slice(offset, offset + limit))
				hits.push({ uid, mailbox, uidValidity, arrival: uid });
			return { hits, count: ids.length };
		}
		for (const group of chunks(ids)) {
			const byId = new Map<number, number>();
			for await (const m of client.fetch(
				group,
				{ uid: true, bodyStructure: exact, internalDate: multi && !countOnly },
				{ uid: true },
			)) {
				if (exact && !matching(parts(m.bodyStructure), f).length) continue;
				byId.set(m.uid, m.internalDate ? new Date(m.internalDate).getTime() : 0);
			}
			for (const uid of group) {
				if (!byId.has(uid)) continue;
				count++;
				if (countOnly || (!multi && count <= offset)) continue;
				hits.push({ uid, mailbox, uidValidity, arrival: byId.get(uid)! });
				if (!multi && hits.length === limit) return { hits, count };
			}
		}
	}
	if (multi)
		hits.sort(
			(a, b) =>
				direction * (a.arrival - b.arrival || a.mailbox.localeCompare(b.mailbox) || a.uid - b.uid),
		);
	return { hits: multi ? hits.slice(offset, offset + limit) : hits, count };
}
/** Find a message and all others that refer to the same Message-IDs, with one query per folder. */
async function thread(client: ImapFlow, email: EmailRef) {
	const { mailbox, uid } = email;
	const seed = await client.fetchOne(
		String(uid),
		{ headers: ['Message-ID', 'In-Reply-To', 'References'] },
		{ uid: true },
	);
	if (!seed) throw missingMessage(uid, mailbox);
	if (!seed.headers) throw new Error('Cannot read thread headers');
	const m = await simpleParser(seed.headers);
	await confirmMessageId(client, email, m.messageId);
	const ids = [
		...new Set(
			[m.messageId, m.inReplyTo, ...[m.references || []].flat()].filter((v): v is string => !!v),
		),
	].slice(0, 20);
	return (folder: string): SearchObject | undefined => {
		const any: SearchObject[] = ids.flatMap((id) =>
			['Message-ID', 'In-Reply-To', 'References'].map((key) => ({ header: { [key]: id } })),
		);
		// The UID stands for another message in every other folder.
		if (folder === mailbox) any.unshift({ uid: String(uid) });
		return any.length > 1 ? { or: any } : any[0];
	};
}
async function sentFolder(client: ImapFlow, p: Policy) {
	const sent = (await client.list()).find((box) => box.specialUse === '\\Sent');
	return sent && allowed(p, sent.path) ? [sent.path] : [];
}
function iso(v?: Date | string) {
	if (v && Number.isFinite(+new Date(v))) return new Date(v).toISOString();
	return undefined;
}
async function render(
	ctx: IExecuteFunctions,
	m: FetchMessageObject,
	h: Hit,
	o: ReadOptions,
	f: Filters,
	body: boolean,
	preview = '',
): Promise<INodeExecutionData> {
	const current = nodeVersion(ctx) >= 3;
	const env = m.envelope;
	const meta = {
		uid: h.uid,
		mailbox: h.mailbox,
		uidValidity: h.uidValidity,
		messageId: env?.messageId,
		from: env?.from,
		to: env?.to,
		cc: env?.cc,
		subject: env?.subject,
		date: iso(env?.date),
		internalDate: iso(m.internalDate),
		size: m.size,
		flags: Array.from(m.flags || []),
		attachments: parts(m.bodyStructure),
	};
	const info = await headerInfo(m.source ?? m.headers, o);
	if (o.format === 'raw') {
		if (!m.source) throw new Error('Raw message unavailable');
		return {
			json: jsonSafe({ ...meta, ...info }),
			binary: {
				data: await ctx.helpers.prepareBinaryData(m.source, h.uid + '.eml', 'message/rfc822'),
			},
		};
	}
	let json: IDataObject = jsonSafe(meta);
	let binary: INodeExecutionData['binary'];
	if (body) {
		if (!m.source) throw new Error('Message source unavailable');
		const parsed = await parseRawEmail(ctx, m.source, h.uid, {
			includeHeaders: o.includeHeaders || o.format === 'full',
			plainHeaders: current,
			includeAttachments: o.format !== 'compact' && (o.includeAttachments || o.format === 'full'),
			embedImages: o.embedImages ?? !current,
			flags: meta.flags,
			textLinks: o.textLinks,
		});
		json = jsonSafe({
			...meta,
			...parsed.json,
			attachments: parsed.json.attachments ?? meta.attachments,
		});
		binary = parsed.binary;
		// The HTML would still contain what these options remove from the text.
		const shortened = o.stripQuotes || o.stripSignature || o.maxTextLength;
		if (o.stripHtml || (shortened && json.textPlain)) delete json.textHtml;
		if (json.textPlain) json.textPlain = cleanText(String(json.textPlain), o);
	} else if (o.includeHeaders && m.headers) {
		json.headers = current
			? plainHeaders(m.headers)
			: Object.fromEntries((await simpleParser(m.headers)).headers.entries());
	}
	if (o.format === 'compact') {
		json = jsonSafe({
			uid: h.uid,
			mailbox: h.mailbox,
			uidValidity: h.uidValidity,
			...(namesEmails(ctx) ? { messageId: env?.messageId } : {}),
			from: env?.from?.[0]?.address,
			subject: json.subject,
			date: json.date,
			unread: !meta.flags.includes('\\Seen'),
			hasAttachments: matching(meta.attachments, { ignoreEmbedded: f.ignoreEmbedded }).length > 0,
			attachments: meta.attachments,
			preview: cleanText(preview, o),
		});
	}
	return { json: jsonSafe({ ...json, ...info }), ...(binary ? { binary } : {}) };
}
export async function read(
	ctx: IExecuteFunctions,
	client: ImapFlow,
	email: Email,
	op: string,
	i: number,
	p: Policy,
	budget: Budget,
): Promise<INodeExecutionData[]> {
	const { mailbox, uidValidity: validity } = email;
	const current = nodeVersion(ctx) >= 3;
	const o = readOptions(ctx, i, op);
	const f: Filters = {
		ignoreEmbedded: current,
		...(ctx.getNodeParameter('searchFilters', i, {}) as Filters),
	};
	const limit = op === 'getLatest' ? 1 : Math.min(p.maxResults, integer(o.limit ?? 50, 'Limit'));
	let hits: Hit[];
	if (op === 'get') {
		const box = await select(client, mailbox, validity);
		hits = [
			{
				uid: email.uid(),
				uidValidity: String(box.uidValidity),
				mailbox,
				arrival: 0,
			},
		];
	} else {
		const others = names(o.otherFolders || '').map((x) => checkFolder(p, x));
		if (op === 'getThread') {
			await select(client, mailbox, validity);
			// Your own replies are part of the conversation.
			if (o.includeSent ?? current) others.push(...(await sentFolder(client, p)));
		}
		const folders = [...new Set([mailbox, ...others])];
		const result = await collect(
			client,
			folders,
			op === 'getThread'
				? await thread(client, { ...email, uid: email.uid() })
				: buildSearchQuery(f),
			f,
			op === 'getLatest' ? { ...o, newestFirst: true, offset: 0 } : o,
			limit,
			op === 'count',
		);
		if (op === 'count') return [{ json: { count: result.count, folders } }];
		hits = result.hits;
	}
	const body =
		o.format !== 'metadata' &&
		o.format !== 'compact' &&
		(op === 'get' || !!o.includeBody || ['raw', 'full'].includes(o.format || ''));
	const out = new Map<Hit, INodeExecutionData>();
	for (const folder of new Set(hits.map((h) => h.mailbox))) {
		const local = hits.filter((h) => h.mailbox === folder);
		await select(client, folder, local[0].uidValidity);
		for (const batch of chunks(local, body ? 10 : 100)) {
			let ids = batch.map((h) => h.uid);
			if (body) {
				const measured = new Set<number>();
				for await (const m of client.fetch(ids, { size: true, uid: true }, { uid: true })) {
					if (m.size === undefined) throw new Error('Missing message size');
					measured.add(m.uid);
					budget.take(m.size);
				}
				ids = ids.filter((id) => measured.has(id));
			}
			const messages = new Map<number, FetchMessageObject>();
			if (ids.length)
				for await (const m of client.fetch(
					ids,
					{
						uid: true,
						envelope: true,
						internalDate: true,
						flags: true,
						size: true,
						bodyStructure: true,
						source: body,
						headers:
							!body && ((o.format !== 'compact' && !!o.includeHeaders) || wantsHeaderInfo(o)),
					},
					{ uid: true },
				))
					messages.set(m.uid, m);
			// A preview only needs the beginning of a long message.
			const texts =
				o.format === 'compact'
					? await previews(
							client,
							budget,
							[...messages.values()],
							o.textLinks ?? 'all',
							(text) => cleanText(text, o).length >= textLength(o) - 1,
						)
					: undefined;
			for (const hit of batch) {
				const msg = messages.get(hit.uid);
				if (!msg) {
					if (op === 'get') throw missingMessage(hit.uid, folder);
					// It was moved or deleted after the search.
					continue;
				}
				if (op === 'get')
					await confirmMessageId(client, { ...email, uid: hit.uid }, msg.envelope?.messageId);
				const item = await render(ctx, msg, hit, o, f, body, texts?.get(hit.uid));
				if (op === 'get' && o.markAsRead) {
					item.json.flags = (await setFlags(client, [hit.uid], '\\Seen', true)).get(hit.uid)!;
					if (o.format === 'compact') item.json.unread = false;
				}
				out.set(hit, item);
			}
		}
	}
	return hits.flatMap((h) => out.get(h) ?? []);
}
