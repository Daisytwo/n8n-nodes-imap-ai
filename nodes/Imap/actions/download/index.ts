import type { ImapFlow } from 'imapflow';
import type { IExecuteFunctions, INodeExecutionData, IBinaryKeyData } from 'n8n-workflow';
import { confirmMessageId, namesEmails, type EmailRef } from '../../helpers/email';
import { missingMessage } from '../../helpers/errors';
import { parts, matching, Budget } from '../../helpers/parts';
import { buffer } from 'node:stream/consumers';
import { parseRawEmail, type AttachmentFilter } from '../../helpers/parser';
import { jsonSafe } from '../../helpers/policy';

export async function download(
	ctx: IExecuteFunctions,
	client: ImapFlow,
	email: EmailRef,
	op: string,
	index: number,
	budget: Budget,
): Promise<INodeExecutionData> {
	const { mailbox, uid } = email;
	const message = await client.fetchOne(
		String(uid),
		{ uid: true, envelope: true, bodyStructure: true, size: true },
		{ uid: true },
	);
	if (!message) throw missingMessage(uid, mailbox);
	await confirmMessageId(client, email, message.envelope?.messageId);
	const subject = message.envelope?.subject;
	const base = {
		mailbox,
		uid,
		uidValidity: client.mailbox && String(client.mailbox.uidValidity),
		...(namesEmails(ctx) ? { messageId: message.envelope?.messageId } : {}),
		subject,
		from: message.envelope?.from,
	};
	if (op === 'downloadEml') {
		if ((message.size ?? 0) > budget.remaining) throw new Error('EML exceeds download size limit');
		const filename =
			((subject || '').replace(/[^a-z0-9._-]+/gi, '_').slice(0, 80) || 'message-' + uid) + '.eml';
		const data = await ctx.helpers.prepareBinaryData(
			await budget.stream(client, uid),
			filename,
			'message/rfc822',
		);
		return { json: jsonSafe({ ...base, filename, size: message.size }), binary: { data } };
	}
	const filter = ctx.getNodeParameter('attachmentFilter', index, {}) as AttachmentFilter;
	if (ctx.getNode().typeVersion === 1 && op === 'downloadAttachments') {
		// 0.4.0 reports decoded file sizes and filters by those sizes, not by transfer size.
		if ((message.size ?? 0) > budget.remaining) throw new Error('EML exceeds download size limit');
		const raw = await buffer(await budget.stream(client, uid));
		const { json, binary } = await parseRawEmail(ctx, raw, uid, {
			includeAttachments: true,
			attachmentFilter: filter,
		});
		return {
			json: jsonSafe({
				...base,
				from: json.from,
				subject: json.subject,
				attachments: json.attachments,
				attachmentCount: json.attachments?.length ?? 0,
			}),
			...(binary ? { binary } : {}),
		};
	}
	// Every number that Get lists has to work here, even that of a file in a forwarded message.
	const attachments = matching(parts(message.bodyStructure, !!filter.part), filter);
	const binary: IBinaryKeyData = {};
	const metadata = [];
	for (const a of attachments) {
		if (op === 'listAttachments') {
			metadata.push(a);
			continue;
		}
		if (op !== 'downloadAttachments') throw new Error('Unknown download operation');
		const key: string = 'attachment_' + metadata.length;
		const stream = await budget.stream(client, uid, a.part, message.bodyStructure);
		const name = a.filename.replace(/[/\\\x00-\x1f]/g, '_') || key;
		binary[key] = await ctx.helpers.prepareBinaryData(stream, name, a.contentType);
		metadata.push({ ...a, binaryKey: key });
	}
	return {
		json: jsonSafe({ ...base, attachmentCount: metadata.length, attachments: metadata }),
		...(metadata.some((a) => 'binaryKey' in a) ? { binary } : {}),
	};
}
