import type { IExecuteFunctions, IDataObject, INodeExecutionData } from 'n8n-workflow';
import type { ImapFlow, FetchMessageObject, SearchObject } from 'imapflow';
import { simpleParser } from '../../vendor';
import { buildSearchQuery, type Filters } from '../../helpers/search';
import { buffer } from 'node:stream/consumers';
import { Budget, parts, matching, previewPart } from '../../helpers/parts';
import {
	integer,
	select,
	jsonSafe,
	checkFolder,
	names,
	chunks,
	type Policy,
} from '../../helpers/policy';
import { parseRawEmail } from '../../helpers/parser';
import { htmlText, type TextLinks } from '../../helpers/htmlText';
import { setFlags } from './write';

export interface ReadOptions {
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
	if (o.stripQuotes) {
		const keep: string[] = [];
		for (const line of s.split('\n')) {
			const header = line.trimEnd().toLowerCase();
			const marker = ' schrieb ';
			const author = header.startsWith('am ') ? header.indexOf(marker, 'am '.length + 1) : -1;
			if (
				header === '-----original message-----' ||
				(header.startsWith('on ') &&
					header.endsWith(' wrote:') &&
					header.length > 'on  wrote:'.length) ||
				(author !== -1 && header.endsWith(':') && author + marker.length < header.length - 1)
			)
				break;
			if (!line.trimStart().startsWith('>')) keep.push(line);
		}
		s = keep.join('\n');
	}
	if (o.stripSignature) s = s.split(/^-- ?$/m)[0];
	return s
		.trim()
		.slice(
			0,
			integer(
				o.maxTextLength ?? (o.format === 'compact' ? 500 : 10000000),
				'Text length',
				1,
				10000000,
			),
		);
}
export async function collect(
	client: ImapFlow,
	folders: string[],
	query: SearchObject,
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
		const box = await select(client, mailbox);
		const uidValidity = String(box.uidValidity);
		const ids = await client.search(query, { uid: true });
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
async function thread(client: ImapFlow, uid: number): Promise<SearchObject> {
	const seed = await client.fetchOne(
		String(uid),
		{ headers: ['Message-ID', 'In-Reply-To', 'References'] },
		{ uid: true },
	);
	if (!seed || !seed.headers) throw new Error('Cannot read thread headers');
	const m = await simpleParser(seed.headers);
	const ids = [
		...new Set(
			[m.messageId, m.inReplyTo, ...[m.references || []].flat()].filter((v): v is string => !!v),
		),
	].slice(0, 20);
	if (!ids.length) return { uid: String(uid) };
	return {
		or: [
			{ uid: String(uid) },
			...ids.flatMap((id) =>
				['Message-ID', 'In-Reply-To', 'References'].map((key) => ({ header: { [key]: id } })),
			),
		],
	};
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
	body: boolean,
	client: ImapFlow,
	budget: Budget,
): Promise<INodeExecutionData> {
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
	if (o.format === 'raw') {
		if (!m.source) throw new Error('Raw message unavailable');
		return {
			json: jsonSafe(meta),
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
			includeAttachments: o.format !== 'compact' && (o.includeAttachments || o.format === 'full'),
			flags: meta.flags,
			textLinks: o.textLinks,
		});
		json = jsonSafe({
			...meta,
			...parsed.json,
			attachments: parsed.json.attachments ?? meta.attachments,
		});
		binary = parsed.binary;
		if (o.stripHtml || o.stripQuotes || o.stripSignature || o.maxTextLength) delete json.textHtml;
		if (json.textPlain) json.textPlain = cleanText(String(json.textPlain), o);
	} else if (o.includeHeaders && m.headers) {
		json.headers = Object.fromEntries((await simpleParser(m.headers)).headers.entries());
	}
	if (o.format === 'compact') {
		const part = previewPart(m.bodyStructure);
		let preview = '';
		if (part) {
			const bytes = await buffer(await budget.stream(client, h.uid, part.part || '1'));
			preview = bytes.toString('utf8');
			const links = o.textLinks ?? 'all';
			if (part.type.toLowerCase() === 'text/html' && links !== 'all') {
				preview = await htmlText(preview, links);
			} else if (part.type.toLowerCase() === 'text/html') {
				const parsed = await simpleParser(
					Buffer.concat([Buffer.from('Content-Type: text/html; charset=utf-8\r\n\r\n'), bytes]),
				);
				preview = parsed.text || '';
			}
		}
		json = jsonSafe({
			uid: h.uid,
			mailbox: h.mailbox,
			uidValidity: h.uidValidity,
			from: env?.from?.[0]?.address,
			subject: json.subject,
			date: json.date,
			unread: !meta.flags.includes('\\Seen'),
			hasAttachments: meta.attachments.length > 0,
			attachments: meta.attachments,
			preview: cleanText(preview, o),
		});
	}
	return { json: jsonSafe(json), ...(binary ? { binary } : {}) };
}
export async function read(
	ctx: IExecuteFunctions,
	client: ImapFlow,
	mailbox: string,
	op: string,
	i: number,
	p: Policy,
	budget: Budget,
): Promise<INodeExecutionData[]> {
	const o = ctx.getNodeParameter('options', i, {}) as ReadOptions;
	const f = ctx.getNodeParameter('searchFilters', i, {}) as Filters;
	const limit = op === 'getLatest' ? 1 : Math.min(p.maxResults, integer(o.limit ?? 50, 'Limit'));
	const validity = String(ctx.getNodeParameter('uidValidity', i, ''));
	let hits: Hit[];
	if (op === 'get') {
		const box = await select(client, mailbox, validity);
		hits = [
			{
				uid: integer(ctx.getNodeParameter('uid', i), 'UID'),
				uidValidity: String(box.uidValidity),
				mailbox,
				arrival: 0,
			},
		];
	} else {
		const folders = [...new Set([mailbox, ...names(o.otherFolders || '')])].map((x) =>
			checkFolder(p, x),
		);
		if (op === 'getThread') await select(client, mailbox, validity);
		const query =
			op === 'getThread'
				? await thread(client, integer(ctx.getNodeParameter('uid', i), 'UID'))
				: buildSearchQuery(f);
		const result = await collect(
			client,
			folders,
			query,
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
			const ids = batch.map((h) => h.uid);
			if (body) {
				const measured = new Set<number>();
				for await (const m of client.fetch(ids, { size: true, uid: true }, { uid: true })) {
					if (m.size === undefined) throw new Error('Missing message size');
					measured.add(m.uid);
					budget.take(m.size);
				}
				if (ids.some((id) => !measured.has(id))) throw new Error('Cannot verify all message sizes');
			}
			const messages = new Map<number, FetchMessageObject>();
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
					headers: !body && o.format !== 'compact' && !!o.includeHeaders,
				},
				{ uid: true },
			))
				messages.set(m.uid, m);
			for (const hit of batch) {
				const msg = messages.get(hit.uid);
				if (!msg) throw new Error('Message unavailable. Search again.');
				const item = await render(ctx, msg, hit, o, body, client, budget);
				if (op === 'get' && o.markAsRead) {
					item.json.flags = (await setFlags(client, [hit.uid], '\\Seen', true)).get(hit.uid)!;
					if (o.format === 'compact') item.json.unread = false;
				}
				out.set(hit, item);
			}
		}
	}
	return hits.map((h) => out.get(h)!);
}
