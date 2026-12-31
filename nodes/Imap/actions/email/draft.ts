import type { ImapFlow, MessageAddressObject } from 'imapflow';
import type { IExecuteFunctions } from 'n8n-workflow';
import { MailComposer, simpleParser } from '../../vendor';
import { confirmMessageId, type Email } from '../../helpers/email';
import { missingMessage } from '../../helpers/errors';
import { htmlText } from '../../helpers/htmlText';
import { DownloadLimitError, type Budget } from '../../helpers/parts';
import { select, type Policy } from '../../helpers/policy';
import { previews } from '../../helpers/preview';

type DraftOptions = {
	from?: string;
	cc?: string;
	bcc?: string;
	html?: boolean;
	attachments?: string;
};
type Address = { name: string; address: string };
export type DraftSource = Email & { budget: Budget; user?: string };

function addresses(list?: MessageAddressObject[]): Address[] {
	return (list ?? []).flatMap(({ name, address }) =>
		address ? [{ name: name ?? '', address }] : [],
	);
}
const key = (address: string) => address.trim().toLowerCase();
function unique(list: Address[], skip: Iterable<string> = []) {
	const seen = new Set(skip);
	return list.filter(({ address }) => !seen.has(key(address)) && !!seen.add(key(address)));
}
/** The addresses in a text field, including the members of a group. */
function typed(text = ''): Address[] {
	return addresses(text.trim() ? new MailComposer({ cc: text }).compile().getAddresses().cc : []);
}
function escapeHtml(text: string) {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
/** Local time without words, because the language of the conversation is unknown. */
function localTime(date: Date | string | undefined, timeZone: string) {
	// An unreadable date stays the text that the sender wrote.
	if (!(date instanceof Date) || !Number.isFinite(+date)) return '';
	return new Intl.DateTimeFormat('sv-SE', {
		timeZone,
		dateStyle: 'short',
		timeStyle: 'short',
	}).format(date);
}

async function reply(
	ctx: IExecuteFunctions,
	client: ImapFlow,
	i: number,
	{ budget, user = '', ...email }: DraftSource,
	from: string,
) {
	const { mailbox } = email;
	const uid = email.uid();
	const box = await select(client, mailbox, email.uidValidity);
	const message = await client.fetchOne(
		String(uid),
		{ uid: true, envelope: true, bodyStructure: true, headers: ['References'] },
		{ uid: true },
	);
	if (!message || !message.envelope) throw missingMessage(uid, mailbox);
	const { envelope } = message;
	await confirmMessageId(client, { ...email, uid }, envelope.messageId);

	const sender = addresses(envelope.from);
	const own = new Set(
		[user, ...((from.match(/[^\s<>,;"]+@[^\s<>,;"]+/g) as string[]) ?? [])]
			.map(key)
			.filter(Boolean),
	);
	// A reply to a message of your own continues the conversation with its recipients.
	const mine = sender.length > 0 && sender.every(({ address }) => own.has(key(address)));
	const replyTo = addresses(envelope.replyTo);
	const to = unique(mine ? addresses(envelope.to) : replyTo.length ? replyTo : sender);
	if (!to.length) throw new Error('The message has no address to reply to');
	const others = mine
		? addresses(envelope.cc)
		: [...addresses(envelope.to), ...addresses(envelope.cc)];
	const cc =
		ctx.getNodeParameter('replyAll', i, false) === true
			? unique(others, [...own, ...to.map(({ address }) => key(address))])
			: [];

	const { references } = message.headers ? await simpleParser(message.headers) : {};
	const earlier = [references ?? []].flat();
	const ids = [...(earlier.length ? earlier : [envelope.inReplyTo]), envelope.messageId].filter(
		(id): id is string => !!id,
	);

	let quote = '';
	if (ctx.getNodeParameter('quoteOriginal', i, true) !== false) {
		const texts = await previews(client, budget, [{ ...message, uid }], 'links');
		quote = (texts.get(uid) ?? '').replace(/\r\n?/g, '\n').trim();
	}
	const author = sender[0] ?? to[0];
	const intro = [
		localTime(envelope.date, ctx.getTimezone()),
		author.name ? `${author.name} <${author.address}>` : author.address,
	]
		.filter(Boolean)
		.join(', ');
	const subject = (envelope.subject ?? '').trim();
	return {
		to,
		cc,
		subject: /^(?:re|aw|antw|sv|vs)\s*(?:\[\d+\])?\s*:/i.test(subject)
			? subject
			: ('Re: ' + subject).trim(),
		inReplyTo: envelope.messageId,
		references: [...new Set(ids)],
		quote: quote && { intro: intro + ':', text: quote },
		source: { mailbox, uid, uidValidity: String(box.uidValidity) },
	};
}

/** Build a draft. With a source message it becomes a reply in the same conversation. */
export async function compose(
	ctx: IExecuteFunctions,
	client: ImapFlow,
	i: number,
	p: Policy,
	source?: DraftSource,
) {
	const param = (name: string) => String(ctx.getNodeParameter(name, i, '') ?? '');
	const options = ctx.getNodeParameter('draftOptions', i, {}) as DraftOptions;
	const from = String(options.from ?? '').trim();
	const answer = source && (await reply(ctx, client, i, source, from));
	const body = param('draftBody');

	const attachments = [];
	let size = 0;
	for (const name of new Set((options.attachments ?? '').split(/[,\n]/).map((x) => x.trim()))) {
		if (!name) continue;
		const { fileName, mimeType } = ctx.helpers.assertBinaryData(i, name);
		const content = await ctx.helpers.getBinaryDataBuffer(i, name);
		size += content.length;
		if (size > p.maxBytes)
			throw new DownloadLimitError('Attachments exceed the size limit of this credential');
		attachments.push({ filename: fileName || name, contentType: mimeType, content });
	}

	let text = body;
	let html: string | undefined;
	if (options.html) {
		html = body;
		text = htmlText(body, 'links');
	}
	const quote = answer?.quote;
	if (quote) {
		const quoted = quote.text
			.split('\n')
			.map((line) => (line.startsWith('>') || !line ? '>' : '> ') + line)
			.join('\n');
		text = `${text.trimEnd()}\n\n${quote.intro}\n${quoted}\n`;
		if (html !== undefined) {
			// Quote the text only. The original HTML may hold tracking pictures and broken markup.
			const block =
				`<br><div>${escapeHtml(quote.intro)}</div>` +
				'<blockquote type="cite" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">' +
				escapeHtml(quote.text).replace(/\n/g, '<br>\n') +
				'</blockquote>';
			const end = html.search(/<\/body\s*>/i);
			html = end < 0 ? html + block : html.slice(0, end) + block + html.slice(end);
		}
	}

	// The output of a reply names all recipients, so the draft gets exactly the same ones.
	const extraCc = unique(typed(options.cc));
	const replyCc = unique(
		answer?.cc ?? [],
		extraCc.map(({ address }) => key(address)),
	);
	const cc = [...replyCc, ...extraCc];
	const bcc = unique(typed(options.bcc));
	const copies = answer ? { cc, bcc } : { cc: options.cc?.trim(), bcc: options.bcc?.trim() };
	const message = new MailComposer({
		...(from ? { from } : {}),
		to: answer?.to ?? param('draftTo'),
		...(copies.cc?.length ? { cc: copies.cc } : {}),
		...(copies.bcc?.length ? { bcc: copies.bcc } : {}),
		subject: answer?.subject ?? param('draftSubject'),
		text,
		...(html === undefined ? {} : { html }),
		...(attachments.length ? { attachments } : {}),
		...(answer ? { inReplyTo: answer.inReplyTo, references: answer.references } : {}),
		disableFileAccess: true,
		disableUrlAccess: true,
	}).compile();
	// Bcc is left out by default, but a draft has to keep it until it is sent.
	message.keepBcc = true;
	return {
		raw: await message.build(),
		details: answer && {
			inReplyTo: answer.inReplyTo,
			to: answer.to,
			cc,
			...(bcc.length ? { bcc } : {}),
			subject: answer.subject,
			source: answer.source,
		},
	};
}
