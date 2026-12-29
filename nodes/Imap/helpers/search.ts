import type { SearchObject } from 'imapflow';
import { integer } from './policy';
export interface Filters {
	from?: string;
	to?: string;
	cc?: string;
	subject?: string;
	text?: string;
	body?: string;
	seen?: boolean;
	unseen?: boolean;
	answered?: boolean;
	flagged?: boolean;
	since?: string;
	before?: string;
	lastDays?: number;
	uid?: string;
	larger?: number;
	smaller?: number;
	messageId?: string;
	headerName?: string;
	headerValue?: string;
	hasAttachment?: boolean;
	filename?: string;
	mimeType?: string;
	ignoreEmbedded?: boolean;
	or?: string;
	not?: string;
}
function date(value: string): Date {
	const d = new Date(value + 'T00:00:00Z');
	if (
		!/^\d{4}-\d\d-\d\d$/.test(value) ||
		!Number.isFinite(d.getTime()) ||
		d.toISOString().slice(0, 10) !== value
	)
		throw new Error('Expected a valid date (YYYY-MM-DD)');
	return d;
}
function nested(value: unknown): SearchObject {
	if (
		!value ||
		typeof value !== 'object' ||
		Array.isArray(value) ||
		!Object.keys(value).length ||
		Object.keys(value).some(
			(k) =>
				![
					'from',
					'to',
					'cc',
					'subject',
					'text',
					'body',
					'seen',
					'unseen',
					'answered',
					'flagged',
					'since',
					'before',
					'larger',
					'smaller',
					'messageId',
					'uid',
					'headerName',
					'headerValue',
				].includes(k),
		)
	)
		throw new Error('Invalid nested search filter. Use IMAP criteria only.');
	const q = buildSearchQuery(value);
	if (q.all) throw new Error('Empty nested condition');
	return q;
}
export function buildSearchQuery(f: Filters = {}, now = new Date()): SearchObject {
	const q: SearchObject = {};
	for (const k of ['from', 'to', 'cc', 'subject', 'body', 'text'] as const) {
		if (f[k] !== undefined && typeof f[k] !== 'string') throw new Error('Invalid ' + k);
		if (f[k]) q[k] = f[k];
	}
	for (const k of ['seen', 'unseen', 'answered', 'flagged'] as const)
		if (f[k] !== undefined && typeof f[k] !== 'boolean') throw new Error('Invalid ' + k);
	if (f.unseen && f.seen) throw new Error('Choose either Seen or Unseen');
	if (f.unseen || f.seen) q.seen = !!f.seen;
	if (f.answered) q.answered = true;
	if (f.flagged) q.flagged = true;
	if (f.since) q.since = date(f.since);
	if (f.lastDays !== undefined) {
		if (q.since) throw new Error('Use either Since or Last Days');
		const start = date(now.toISOString().slice(0, 10));
		start.setUTCDate(start.getUTCDate() + 1 - integer(f.lastDays, 'Last Days', 1, 36500));
		q.since = start;
	}
	if (f.before) q.before = date(f.before);
	if (q.since && q.before && q.since >= q.before)
		throw new Error('Before must be later than Since');
	if (f.larger !== undefined) q.larger = integer(f.larger, 'Larger', 0);
	if (f.smaller !== undefined) q.smaller = integer(f.smaller, 'Smaller');
	if (q.larger !== undefined && q.smaller !== undefined && q.larger >= q.smaller)
		throw new Error('Invalid size range');
	if (f.uid) {
		if (
			!/^(?:[1-9]\d*|\*)(?::(?:[1-9]\d*|\*))?(?:,(?:[1-9]\d*|\*)(?::(?:[1-9]\d*|\*))?)*$/.test(
				f.uid,
			)
		)
			throw new Error('Invalid UID range');
		for (const part of f.uid.split(/[:,]/)) if (part !== '*') integer(part, 'UID');
		q.uid = f.uid;
	}
	if (f.messageId) q.header = { 'Message-ID': f.messageId };
	if (f.headerName || f.headerValue) {
		if (!f.headerName || !/^[a-z0-9-]+$/i.test(f.headerName))
			throw new Error('Invalid header name');
		if (f.messageId && f.headerName.toLowerCase() === 'message-id')
			throw new Error('Duplicate Message-ID condition');
		q.header = { ...q.header, [f.headerName]: f.headerValue || true };
	}
	if (f.or) {
		const a = typeof f.or === 'string' ? JSON.parse(f.or) : f.or;
		if (!Array.isArray(a) || a.length < 2 || a.length > 20)
			throw new Error('OR expects 2–20 filter objects');
		q.or = a.map(nested);
	}
	if (f.not) q.not = nested(typeof f.not === 'string' ? JSON.parse(f.not) : f.not);
	return Object.keys(q).length ? q : { all: true };
}
