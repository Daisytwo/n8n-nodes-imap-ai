import type { IDataObject } from 'n8n-workflow';
import { libmime, simpleParser } from '../vendor';

export type HeaderOptions = {
	includeSenderCheck?: boolean;
	senderCheckServer?: string;
	includeUnsubscribe?: boolean;
};
type Header = { name: string; value: string };
export const wantsHeaderInfo = (o: HeaderOptions) =>
	!!(o.includeSenderCheck || o.includeUnsubscribe);

/** Header fields in their original order, unfolded. Accepts a header block or a whole message. */
export function headerList(raw: Buffer): Header[] {
	const ends = ['\r\n\r\n', '\n\n'].map((x) => raw.indexOf(x)).filter((x) => x >= 0);
	const text = raw.subarray(0, ends.length ? Math.min(...ends) : raw.length).toString('utf8');
	return text
		.replace(/\r?\n(?=[ \t])/g, '')
		.split(/\r?\n/)
		.flatMap((line) => {
			const colon = line.indexOf(':');
			return colon > 0
				? [{ name: line.slice(0, colon).trim().toLowerCase(), value: line.slice(colon + 1).trim() }]
				: [];
		});
}

/** Every header as decoded text. Repeated headers, such as Received, become one line each. */
export function plainHeaders(raw: Buffer): Record<string, string> {
	const values = new Map<string, string[]>();
	for (const { name, value } of headerList(raw)) {
		const text = libmime.decodeWords(value);
		const list = values.get(name);
		if (list) list.push(text);
		else values.set(name, [text]);
	}
	return Object.fromEntries([...values].map(([name, list]) => [name, list.join('\n')]));
}

/**
 * Split an Authentication-Results value at semicolons. Comments are dropped and quoted text is
 * masked, because both may hold text chosen by the sender, such as "dmarc=pass".
 */
function clauses(value: string) {
	const list = [''];
	let depth = 0;
	let quoted = false;
	for (let i = 0; i < value.length; i++) {
		const c = value[i];
		if (c === '\\' && (quoted || depth)) i++;
		else if (quoted) quoted = c !== '"';
		else if (c === '(') depth++;
		else if (c === ')') depth = Math.max(0, depth - 1);
		else if (depth) continue;
		else if (c === '"') {
			quoted = true;
			list[list.length - 1] += '_';
		} else if (c === ';') list.push('');
		else list[list.length - 1] += c;
	}
	return list.map((x) => x.trim());
}
type Result = { method: string; result: string; clause: string };
function authenticationResults(value: string): { server: string | null; results: Result[] } {
	const list = clauses(value);
	// Some Microsoft servers leave out their name and start with the first result.
	const name = list[0].includes('=')
		? null
		: (/^\s*"([^"]+)"/.exec(value)?.[1] ?? list[0].split(/\s+/)[0]);
	return {
		server: name || null,
		results: list.flatMap((clause) => {
			const m = /^([a-z][a-z0-9-]*)\s*(?:\/\s*\d+\s*)?=\s*([a-z]+)/i.exec(clause);
			return m ? [{ method: m[1].toLowerCase(), result: m[2].toLowerCase(), clause }] : [];
		}),
	};
}

/**
 * SPF, DKIM and DMARC as reported by the receiving server.
 *
 * Every server adds its headers at the top and a sender can add forged ones below. So only the
 * topmost results count, plus results of the same server up to the next Received header.
 */
export function senderCheck(headers: Header[], trusted = ''): IDataObject {
	const wanted = trusted.trim().toLowerCase();
	let server: string | null | undefined;
	const results: Result[] = [];
	for (const { name, value } of headers) {
		if (name === 'received' && server !== undefined) break;
		if (name !== 'authentication-results') continue;
		const found = authenticationResults(value);
		const id = found.server?.toLowerCase() ?? '';
		if (wanted && id !== wanted) continue;
		if (server === undefined) server = found.server;
		if (id === (server?.toLowerCase() ?? '')) results.push(...found.results);
	}
	const all = (method: string) => results.filter((x) => x.method === method);
	const spf = all('spf');
	const dkim = all('dkim');
	return {
		server: server ?? null,
		// A HELO result says nothing about the sender address.
		spf: (spf.find((x) => /smtp\.mailfrom/i.test(x.clause)) ?? spf[0])?.result ?? null,
		// A message can carry several signatures. One valid signature is enough.
		dkim: (dkim.find((x) => x.result === 'pass') ?? dkim[0])?.result ?? null,
		dmarc: all('dmarc')[0]?.result ?? null,
	};
}

/** Addresses of the List-Unsubscribe header. They are only reported, never opened. */
export async function unsubscribe(headers: Header[]): Promise<IDataObject | null> {
	const values = headers.filter((x) => x.name === 'list-unsubscribe').map((x) => x.value);
	let text = values.join(', ');
	if (text.includes('=?'))
		text = (await simpleParser(Buffer.from('Subject: ' + text + '\r\n\r\n'))).subject ?? '';
	// Some senders leave out the angle brackets.
	const found = text.includes('<')
		? [...text.matchAll(/<([^<>]*)>/g)].map((x) => x[1].replace(/\s+/g, ''))
		: text.split(/[\s,]+/);
	const urls = found.flatMap((x) => {
		try {
			return [new URL(x)];
		} catch {
			return [];
		}
	});
	const first = (protocol: string) => urls.find((x) => x.protocol === protocol)?.href;
	const url = first('https:') ?? first('http:') ?? null;
	const mailto = first('mailto:') ?? null;
	if (!url && !mailto) return null;
	const oneClick = headers.some(
		(x) =>
			x.name === 'list-unsubscribe-post' &&
			x.value.replace(/\s+/g, '').toLowerCase() === 'list-unsubscribe=one-click',
	);
	return { url, mailto, oneClick: oneClick && !!url?.startsWith('https:') };
}

/** The additional output fields chosen in the options. */
export async function headerInfo(raw: Buffer | undefined, o: HeaderOptions): Promise<IDataObject> {
	if (!wantsHeaderInfo(o)) return {};
	const headers = headerList(raw ?? Buffer.alloc(0));
	return {
		...(o.includeSenderCheck
			? { senderCheck: senderCheck(headers, String(o.senderCheckServer ?? '')) }
			: {}),
		...(o.includeUnsubscribe ? { unsubscribe: await unsubscribe(headers) } : {}),
	};
}
