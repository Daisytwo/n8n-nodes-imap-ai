import type { INodeProperties } from 'n8n-workflow';
import { bulkOps, emailOps } from '../helpers/email';
import { sequenceOps } from '../helpers/uidSequence';
import { messageResources, separate, together, whichEmail } from './email';
import { collection, field, lookup, num, operations, show, toggle } from './fields';

const textLinks = field('textLinks', 'Links in HTML Text', {
	type: 'options',
	default: 'all',
	options: [
		{ name: 'Keep Links and Image Addresses', value: 'all' },
		{ name: 'Keep Links Only', value: 'links' },
		{ name: 'Remove All Links', value: 'none' },
	],
	description:
		'How to turn HTML into text when the sender included no plain text. Image and tracking addresses can fill a short preview before the actual content.',
});
const includeHeaders = toggle(
	'includeHeaders',
	'Include Headers',
	'return message headers, even without the body',
);
// The next three are only needed to deviate from what the version of the node does by default.
const embedImages = toggle(
	'embedImages',
	'Embed Images in HTML',
	'put embedded images into the HTML as data instead of keeping their cid: references. Older nodes do this unless you turn it off here.',
);
const ignoreEmbedded = {
	...toggle(
		'ignoreEmbedded',
		'Ignore Embedded Images',
		'leave out images inside the HTML text, such as a logo in a signature. New nodes do this when they look for attachments unless you turn it off here.',
	),
	default: true,
};
const includeSent = {
	...toggle(
		'includeSent',
		'Include Sent Folder',
		'also search the sent folder, so that your own replies are part of the thread. New nodes do this unless you turn it off here.',
	),
	default: true,
};
const headerInfo = [
	toggle(
		'includeSenderCheck',
		'Include Sender Check',
		'return the SPF, DKIM and DMARC results of the receiving mail server',
	),
	field('senderCheckServer', 'Sender Check Server', {
		placeholder: 'mx.example.org',
		description:
			'Only use results of this mail server. Leave empty to use the topmost results, whose server is returned in senderCheck.server.',
	}),
	toggle(
		'includeUnsubscribe',
		'Include Unsubscribe Link',
		'return the unsubscribe link and address of a newsletter. They are never opened.',
	),
];
const results = {
	preview:
		'Sender, subject, file list and the beginning of the text. Created locally, no AI service required.',
	details: 'Sender, recipients, subject, date, flags and file list, without the text',
	full: 'Details, text, headers and all attached files as binary data',
	raw: 'The unchanged original as one EML file, with its details',
};
/** Up to version 3, one of the options. Together with Include Body, it decides about the text. */
const format = field('format', 'Output Format', {
	type: 'options',
	default: 'standard',
	options: [
		{ name: 'Full', value: 'full', description: results.full },
		{ name: 'Metadata Only', value: 'metadata', description: results.details },
		{ name: 'Raw EML', value: 'raw', description: results.raw },
		{ name: 'Short Preview (AI Compact)', value: 'compact', description: results.preview },
		{
			name: 'Standard',
			value: 'standard',
			description:
				'Details. Get also returns the text, the other operations only with Include Body.',
		},
	],
});
/** From version 4 on, a single visible choice. */
const output = (operation: string[], initial: string) =>
	field('output', 'Output', {
		type: 'options',
		default: initial,
		options: [
			{ name: 'Short Preview', value: 'preview', description: results.preview },
			{ name: 'Details Only', value: 'details', description: results.details },
			{
				name: 'Details and Text',
				value: 'text',
				description: 'Details with the complete text and HTML. Files are only listed.',
			},
			{ name: 'Everything with Files', value: 'full', description: results.full },
			{ name: 'Original Message (EML)', value: 'raw', description: results.raw },
		],
		description: 'What to return for each email',
		displayOptions: show(['email'], operation, together),
	});
/** The outputs that an option changes. With any other output, it would have no effect. */
const effects: Record<string, string[]> = {
	includeHeaders: ['details', 'text'],
	embedImages: ['text', 'full'],
	textLinks: ['preview', 'text', 'full'],
	stripHtml: ['text', 'full'],
	stripSignature: ['preview', 'text', 'full'],
	stripQuotes: ['preview', 'text', 'full'],
	maxTextLength: ['preview', 'text', 'full'],
	includeBody: ['text'],
	includeAttachments: ['text'],
};
const otherFormats = { preview: 'compact', details: 'metadata', full: 'full', raw: 'raw' };
/** Offer options only where they do something. */
function effective(options: INodeProperties[], version: number[]) {
	return options.map((option): INodeProperties => {
		const outputs = effects[option.name];
		if (!outputs) return option;
		const useless = Object.entries(otherFormats).filter(([name]) => !outputs.includes(name));
		return {
			...option,
			displayOptions:
				version === together
					? { show: { '/output': outputs } }
					: { hide: { format: useless.map(([, name]) => name) } },
		};
	});
}
const readOptions = [
	includeHeaders,
	...headerInfo,
	embedImages,
	textLinks,
	toggle('stripHtml', 'Remove HTML', 'omit the HTML version'),
	toggle('stripSignature', 'Remove Signature', 'cut the text at a standard signature separator'),
	toggle('stripQuotes', 'Remove Quotes', 'remove quoted replies from the text'),
	{
		...num('maxTextLength', 'Maximum Text Length', 500),
		description: 'Number of characters after which the text is cut',
	},
];
const allFiles =
	'The result still lists all of their files. To get only some, use Download Attachments.';
const searchFields = [
	field('from', 'From'),
	field('to', 'To'),
	field('cc', 'CC'),
	field('subject', 'Subject'),
	field('body', 'Body'),
	field('text', 'Text (Header and Body)'),
	toggle('unseen', 'Only Unread', 'only find emails that nobody has read yet'),
	toggle('seen', 'Only Read', 'only find emails that were already read'),
	toggle('flagged', 'Only Flagged', 'match starred messages only'),
	toggle('answered', 'Only Answered', 'match answered messages only'),
	toggle(
		'hasAttachment',
		'Has Attachment',
		'only find emails with an attached file, regardless of their size',
	),
	field('filename', 'Attachment Filename Contains', {
		description: 'Find emails that contain such a file. ' + allFiles,
	}),
	field('mimeType', 'Attachment MIME Type', {
		placeholder: 'application/pdf or image/*',
		description: 'Find emails that contain a file of this type. ' + allFiles,
	}),
	ignoreEmbedded,
	field('since', 'Since (Inclusive)', { placeholder: 'YYYY-MM-DD' }),
	field('before', 'Before (Exclusive)', { placeholder: 'YYYY-MM-DD' }),
	num('lastDays', 'Last Days Including Today (UTC)', 7),
	num('larger', 'Larger Than (Bytes)', 0, 0),
	num('smaller', 'Smaller Than (Bytes)', 100000),
	field('uid', 'UID Range', { placeholder: '42:100' }),
	field('messageId', 'Message ID'),
	field('headerName', 'Header Name'),
	field('headerValue', 'Header Value'),
	field('or', 'OR Criteria (JSON)', {
		type: 'json',
		default: '[{"from":"alice"},{"subject":"invoice"}]',
		description: 'Array of two or more IMAP filters. Other fields must also match.',
	}),
	field('not', 'NOT Criteria (JSON)', {
		type: 'json',
		default: '{"from":"newsletter"}',
		description: 'Exclude messages matching this IMAP filter',
	}),
];
const extraFolders = field('otherFolders', 'Additional Folders', {
	typeOptions: { rows: 3 },
	description: 'Additional paths, one per line. Multiple folders are ordered by internal date.',
});
const paging = [
	num('limit', 'Limit', 50),
	num('offset', 'Offset', 0, 0),
	{
		...toggle(
			'newestFirst',
			'Newest First',
			'show highest UIDs first within one folder, or newest internal dates across folders',
		),
		default: true,
	},
];
const includeBody = toggle(
	'includeBody',
	'Include Body',
	'return the text of each email. Without it, the standard output only has details.',
);
const includeAttachments = toggle(
	'includeAttachments',
	'Include Attachments',
	'return the attached files as binary data',
);
const markAsRead = toggle('markAsRead', 'Mark as Read', 'mark this email as read after fetching');
const uidDescription = 'Use uid from Search or the trigger, together with its mailbox';
export const properties: INodeProperties[] = [
	field('resource', 'Resource', {
		type: 'options',
		noDataExpression: true,
		default: 'email',
		options: [
			{ name: 'Calendar Invitation', value: 'calendar' },
			{ name: 'Download', value: 'download' },
			{ name: 'Email', value: 'email' },
			{ name: 'Mailbox', value: 'mailbox' },
		],
	}),
	operations('email', 'search', {
		append: ['Append', 'Append a raw RFC822 message'],
		archive: ['Archive', 'Move a message to the archive'],
		bulkMove: ['Bulk Move', 'Move several emails at once'],
		bulkMarkRead: ['Bulk Mark Read', 'Mark several emails as read at once'],
		copy: ['Copy', 'Copy an email to another folder'],
		count: ['Count', 'Count matching messages without downloading bodies'],
		delete: ['Delete Permanently', 'Permanently remove a message from this mailbox'],
		flag: ['Flag', 'Add a flag or keyword'],
		get: ['Get', 'Read one email'],
		getLatest: ['Get Latest', 'Get the newest matching message'],
		getThread: ['Get Thread', 'Find related messages using reply headers'],
		markRead: ['Mark Read', 'Mark an email as read'],
		markUnread: ['Mark Unread', 'Mark an email as unread'],
		move: ['Move', 'Move an email to another folder'],
		restore: ['Restore', 'Move an email back to a chosen folder'],
		saveDraft: ['Save Draft', 'Save a draft without sending'],
		replyDraft: ['Save Reply Draft', 'Save a reply to a message as a draft without sending'],
		search: ['Search', 'Find messages by sender, content, dates or attachments'],
		trash: ['Move to Trash', 'Move a message to the trash folder'],
		unflag: ['Unflag', 'Remove a flag or keyword'],
	}),
	operations('mailbox', 'list', {
		create: ['Create', 'Create a mailbox'],
		delete: ['Delete', 'Delete a mailbox'],
		list: ['List', 'List available folder paths'],
		quota: ['Quota', 'Get storage quota'],
		rename: ['Rename', 'Rename a mailbox'],
		status: ['Status', 'Get message counts and UID validity'],
		testConnection: ['Test Connection', 'Check IMAP connectivity'],
	}),
	operations('download', 'downloadAttachments', {
		listAttachments: ['List Attachments', 'List files without downloading them'],
		downloadAttachments: ['Download Attachments', 'Download all or only matching files'],
		downloadEml: ['Download EML', 'Download the original message as an EML file'],
	}),
	operations('calendar', 'meetingDetails', {
		prepareSync: [
			'Prepare CalDAV Sync',
			'Group an invitation and its exceptions by calendar UID for CalDAV Pro',
		],
		extractInvitation: [
			'Extract Calendar Invitation',
			'Read calendar events with their original ICS text',
		],
		extractIcs: ['Extract ICS', 'Download calendar parts as ICS files'],
		meetingDetails: ['Get Meeting Details', 'Read event details for CalDAV'],
		detectUpdate: ['Detect Meeting Update', 'Check for a newer meeting sequence'],
		detectCancellation: ['Detect Meeting Cancellation', 'Check cancellation method and status'],
	}),
	...whichEmail,
	{
		...lookup('mailbox', 'Mailbox', 'INBOX', show(messageResources, undefined, separate)),
		displayOptions: {
			...show(messageResources, undefined, separate),
			hide: { operation: ['saveDraft'] },
		},
	},
	lookup(
		'mailbox',
		'Mailbox',
		'INBOX',
		show(['email'], ['search', 'getLatest', 'count', 'append'], together),
	),
	lookup(
		'mailboxName',
		'Mailbox',
		'INBOX',
		show(['mailbox'], ['delete', 'rename', 'status', 'quota']),
	),
	field('mailboxName', 'Mailbox Name', {
		required: true,
		displayOptions: show(['mailbox'], ['create']),
	}),
	field('newName', 'New Name', { required: true, displayOptions: show(['mailbox'], ['rename']) }),
	{
		...num('uid', 'Email UID', 0),
		required: true,
		displayOptions: show(
			messageResources,
			emailOps.filter((op) => !sequenceOps.includes(op)),
			separate,
		),
		description: uidDescription,
	},
	{
		...num('uid', 'Email UID', 0),
		required: true,
		displayOptions: show(['email'], sequenceOps, [2, 3]),
		description: uidDescription,
	},
	field('uids', 'Email UIDs', {
		required: true,
		placeholder: '41,42,50:60',
		displayOptions: show(['email'], sequenceOps, [1]),
		description: 'One UID, a comma-separated list or an ascending IMAP UID range',
	}),
	field('uidValidity', 'Expected UIDVALIDITY', {
		displayOptions: show(messageResources, [...emailOps, ...bulkOps], separate),
		description:
			'Use uidValidity of the same email to avoid acting on a different one. Leave empty to skip this check.',
	}),
	field('uids', 'Email UIDs', {
		required: true,
		placeholder: '41,42,43',
		displayOptions: show(['email'], bulkOps, separate),
		description: 'Several uid values of the same mailbox, separated by commas',
	}),
	lookup('targetFolder', 'Target Folder', '', show(['email'], ['move', 'copy', 'bulkMove'])),
	{
		...toggle(
			'createFolder',
			'Create Missing Folder',
			'create the target folder if it does not exist. Use an expression to name a new folder. Requires Full Access.',
		),
		displayOptions: show(['email'], ['move', 'copy', 'bulkMove']),
	},
	lookup('targetFolder', 'Restore Folder', 'INBOX', show(['email'], ['restore'])),
	...Object.entries({
		archive: 'Archive Folder',
		trash: 'Trash Folder',
		saveDraft: 'Drafts Folder',
		replyDraft: 'Drafts Folder',
	}).map(([op, label]) =>
		lookup(
			'targetFolder',
			label,
			'',
			show(['email'], [op]),
			'Automatic uses the folder that the server provides for this.',
		),
	),
	lookup('flag', 'Flag', '\\Flagged', show(['email'], ['flag', 'unflag'])),
	{
		...toggle(
			'confirmDelete',
			'Confirm Permanent Deletion',
			'permanently delete this item. Prefer Move to Trash.',
		),
		noDataExpression: true,
		displayOptions: show(['email', 'mailbox'], ['delete']),
	},
	{
		...collection('searchFilters', 'Search Filters', searchFields),
		displayOptions: show(['email'], ['search', 'count', 'getLatest']),
	},
	output(['search', 'getLatest', 'getThread'], 'preview'),
	output(['get'], 'text'),
	...[separate, together].flatMap((version) =>
		Object.entries({
			search: [...paging, includeBody, extraFolders],
			getLatest: [includeBody, extraFolders],
			getThread: [...paging, includeBody, includeSent],
			get: [includeAttachments, markAsRead],
		}).map(([operation, more]) => {
			// From version 4 on, Output includes these three.
			const replaced = version === together ? ['includeBody', 'includeAttachments'] : [];
			const options = [...readOptions, ...more].filter(({ name }) => !replaced.includes(name));
			return {
				...collection('options', 'Options', [
					...(version === separate ? [format] : []),
					...effective(options, version),
				]),
				displayOptions: show(['email'], [operation], version),
			};
		}),
	),
	{
		...collection('options', 'Options', [extraFolders]),
		displayOptions: show(['email'], ['count']),
	},
	{
		...collection('attachmentFilter', 'Attachment Filter', [
			field('filename', 'Attachment Filename Contains'),
			field('mimeType', 'Attachment MIME Type', { placeholder: 'application/pdf or image/*' }),
			...[
				ignoreEmbedded,
				field('part', 'Part Number', {
					placeholder: '2 or 2,3',
					description:
						'Only these parts, as listed in the attachments of a message. Separate several with commas.',
				}),
			].map((x) => ({ ...x, displayOptions: { show: { '@version': [2, 3, 4] } } })),
			{
				...num('maxSizeMB', 'Max Size (MB)', 25, 0),
				displayOptions: { show: { '@version': [1] } },
				description: 'Skip larger attachments. Zero disables only this per-file filter.',
			},
		]),
		description: 'Only use files that match everything you add. Leave empty for all files.',
		displayOptions: show(['download'], ['downloadAttachments', 'listAttachments']),
	},
	{
		...num('knownSequence', 'Known Sequence', -1, -1),
		description: 'Current SEQUENCE for the same event UID. Leave at -1 when unknown.',
		displayOptions: show(['calendar'], ['detectUpdate', 'detectCancellation', 'meetingDetails']),
	},
	field('appendSource', 'Source', {
		type: 'options',
		options: [
			{ name: 'Text Field', value: 'text' },
			{ name: 'Binary Data', value: 'binary' },
		],
		default: 'text',
		displayOptions: show(['email'], ['append']),
	}),
	field('rawMessage', 'Raw RFC822', {
		typeOptions: { rows: 6 },
		displayOptions: {
			show: { resource: ['email'], operation: ['append'], appendSource: ['text'] },
		},
	}),
	field('binaryProperty', 'Input Binary Field', {
		default: 'data',
		displayOptions: {
			show: { resource: ['email'], operation: ['append'], appendSource: ['binary'] },
		},
	}),
	field('draftTo', 'To', { displayOptions: show(['email'], ['saveDraft']) }),
	field('draftSubject', 'Subject', { displayOptions: show(['email'], ['saveDraft']) }),
	field('draftBody', 'Body', {
		typeOptions: { rows: 5 },
		displayOptions: show(['email'], ['saveDraft', 'replyDraft']),
	}),
	{
		...toggle(
			'replyAll',
			'Reply to All',
			'add the other recipients of the message as Cc. Your own address is left out if it is the user of the credential or set as From.',
		),
		displayOptions: show(['email'], ['replyDraft']),
	},
	{
		...toggle('quoteOriginal', 'Quote Original Message', 'add the text of the message below yours'),
		default: true,
		displayOptions: show(['email'], ['replyDraft']),
	},
	{
		...collection('draftOptions', 'Options', [
			field('attachments', 'Attachment Binary Fields', {
				placeholder: 'data, attachment_0',
				description: 'Input binary fields to attach, separated by commas',
			}),
			field('bcc', 'Bcc', { description: 'Addresses separated by commas' }),
			toggle('html', 'Body Is HTML', 'save the body as HTML with a plain text version'),
			field('cc', 'Cc', { description: 'Addresses separated by commas' }),
			field('from', 'From', {
				placeholder: 'Name <name@example.org>',
				description: 'Sender address. Leave empty to let your mail program fill it in.',
			}),
		]),
		displayOptions: show(['email'], ['saveDraft', 'replyDraft']),
	},
];

export function forVersion(versions: number[], fields: INodeProperties[]): INodeProperties[] {
	return fields.map((field) => ({
		...field,
		displayOptions: { show: { '@version': versions } },
	}));
}

export const triggerV1 = forVersion(
	[1],
	[
		field('mailbox', 'Mailbox', { default: 'INBOX', required: true }),
		field('events', 'Events', {
			type: 'multiOptions',
			default: ['newMessage'],
			options: [
				{ name: 'Flags Changed', value: 'flagsChanged' },
				{ name: 'Message Expunged', value: 'expunged' },
				{ name: 'New Message', value: 'newMessage' },
			],
		}),
		field('mode', 'Mode', {
			type: 'options',
			default: 'auto',
			options: [
				{ name: 'Auto', value: 'auto' },
				{ name: 'IDLE', value: 'idle' },
				{ name: 'Poll', value: 'poll' },
			],
		}),
		num('pollInterval', 'Poll Interval (Seconds)', 60, 5),
		collection('triggerFilters', 'Filters', [
			field('from', 'From Contains'),
			field('subject', 'Subject Contains'),
			field('to', 'To Contains'),
		]),
		collection('fetchOptions', 'Fetch Options', [
			includeBody,
			toggle('includeHeaders', 'Include Headers', 'return headers'),
			toggle('includeAttachments', 'Include Attachments', 'return attachment binaries'),
			num('maxAttachmentSizeMB', 'Max Attachment Size (MB)', 25, 0),
		]),
		{
			...num('manualSample', 'Manual Trigger Sample Size', 5),
			typeOptions: { minValue: 1, maxValue: 50 },
		},
	],
);

const anyLine = 'One value per line. Any of them is enough. Upper and lower case do not matter.';
export const triggerV2Filters: INodeProperties = {
	...collection('filters', 'Filters', [
		field('from', 'From Contains', {
			typeOptions: { rows: 2 },
			placeholder: 'shop.example',
			description: 'Part of the sender name or address. ' + anyLine,
		}),
		field('to', 'Recipient Contains', {
			typeOptions: { rows: 2 },
			placeholder: 'invoices@example.org',
			description: 'Part of a name or address in To or Cc. ' + anyLine,
		}),
		field('subject', 'Subject Contains', {
			typeOptions: { rows: 2 },
			placeholder: 'invoice',
			description: 'Part of the subject. ' + anyLine,
		}),
	]),
	placeholder: 'Add Filter',
	description: 'Only start for messages that match every field you add. Others are skipped.',
	displayOptions: { show: { '@version': [2, 3], event: ['attachment', 'new', 'unread'] } },
};

/** Events that report new emails. The others only have flags and UIDs. */
const arrivals = ['attachment', 'changed', 'new', 'unread'];
export const triggerV2Options = forVersion(
	[2, 3],
	[
		collection('options', 'Options', [
			...[
				toggle(
					'includeBody',
					'Include Body',
					'return text, HTML, recipients and date of each new email',
				),
				includeHeaders,
				...headerInfo,
			].map((option) => ({ ...option, displayOptions: { show: { '/event': arrivals } } })),
			...[embedImages, textLinks].map((option) => ({
				...option,
				displayOptions: { show: { '/event': arrivals, includeBody: [true] } },
			})),
			{ ...ignoreEmbedded, displayOptions: { show: { '/event': ['attachment'] } } },
			toggle(
				'separateExecutions',
				'One Execution per Item',
				'start a separate execution for every message or change instead of one for all. Executions can run in parallel.',
			),
		]),
	],
);
