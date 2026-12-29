import type { INodeProperties, INodePropertyOptions } from 'n8n-workflow';
import { sequenceOps } from '../helpers/uidSequence';

function field(
	name: string,
	displayName: string,
	extra: Partial<INodeProperties> = {},
): INodeProperties {
	return { displayName, name, type: 'string', default: '', ...extra };
}
function toggle(name: string, label: string, description: string) {
	return field(name, label, {
		type: 'boolean',
		default: false,
		description: 'Whether to ' + description,
	});
}
function num(name: string, label: string, value: number, minValue = 1) {
	return field(name, label, { type: 'number', typeOptions: { minValue }, default: value });
}
function collection(name: string, title: string, options: INodeProperties[]) {
	return field(name, title, {
		type: 'collection',
		placeholder: 'Add ' + title,
		default: {},
		options: options.sort((a, b) => a.displayName.localeCompare(b.displayName)),
	});
}
function show(resource: string[], operation?: string[]) {
	return { show: { resource, ...(operation ? { operation } : {}) } };
}
function operations(resource: string, initial: string, ops: Record<string, [string, string]>) {
	const options: INodePropertyOptions[] = Object.entries(ops)
		.map(([value, [name, description]]) => ({ value, name, description, action: description }))
		.sort((a, b) => a.name.localeCompare(b.name));
	return field('operation', 'Operation', {
		type: 'options',
		noDataExpression: true,
		displayOptions: show([resource]),
		default: initial,
		options,
	});
}
function lookup(
	name: string,
	label: string,
	defaultValue: string,
	resource: string[],
	operation?: string[],
	optional = false,
): INodeProperties {
	return field(name, label + ' Name or ID', {
		type: 'options',
		typeOptions: {
			loadOptionsMethod: name === 'flag' ? 'flags' : 'folders',
			...(name === 'flag' ? { loadOptionsDependsOn: ['mailbox'] } : {}),
		},
		default: defaultValue,
		required: !optional,
		displayOptions: show(resource, operation),
		description:
			(optional ? 'Leave empty to use the server special-use folder. ' : '') +
			'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	});
}
const uidOps = [
	'get',
	'replyDraft',
	'getThread',
	'move',
	'copy',
	'delete',
	'markRead',
	'markUnread',
	'flag',
	'unflag',
	'archive',
	'trash',
	'restore',
	'downloadAttachments',
	'downloadEml',
	'listAttachments',
	'prepareSync',
	'extractInvitation',
	'extractIcs',
	'meetingDetails',
	'detectUpdate',
	'detectCancellation',
];
const messageResources = ['email', 'download', 'calendar'];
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
const readOptions = [
	field('format', 'Output Format', {
		type: 'options',
		default: 'standard',
		options: [
			{ name: 'AI Compact', value: 'compact' },
			{ name: 'Full', value: 'full' },
			{ name: 'Metadata Only', value: 'metadata' },
			{ name: 'Raw EML', value: 'raw' },
			{ name: 'Standard', value: 'standard' },
		],
	}),
	includeHeaders,
	...headerInfo,
	embedImages,
	textLinks,
	toggle('stripHtml', 'Remove HTML', 'omit the HTML version'),
	toggle('stripSignature', 'Remove Signature', 'cut the text at a standard signature separator'),
	toggle('stripQuotes', 'Remove Quotes', 'remove quoted replies from the text'),
	num('maxTextLength', 'Maximum Text Length', 500),
];
const searchFields = [
	field('from', 'From'),
	field('to', 'To'),
	field('cc', 'CC'),
	field('subject', 'Subject'),
	field('body', 'Body'),
	field('text', 'Text (Header and Body)'),
	toggle('unseen', 'Only Unseen', 'match unread messages only'),
	toggle('seen', 'Only Seen', 'match read messages only'),
	toggle('flagged', 'Only Flagged', 'match starred messages only'),
	toggle('answered', 'Only Answered', 'match answered messages only'),
	toggle(
		'hasAttachment',
		'Has Attachment',
		'require a matching MIME part, regardless of message size',
	),
	field('filename', 'Attachment Filename Contains'),
	field('mimeType', 'Attachment MIME Type', { placeholder: 'application/pdf or image/*' }),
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
	'include the message body in standard output',
);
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
		bulkMove: ['Bulk Move', 'Move multiple UIDs to one folder'],
		bulkMarkRead: ['Bulk Mark Read', 'Mark multiple UIDs as read'],
		copy: ['Copy', 'Copy an email to another folder'],
		count: ['Count', 'Count matching messages without downloading bodies'],
		delete: ['Delete Permanently', 'Permanently remove a message from this mailbox'],
		flag: ['Flag', 'Add a flag or keyword'],
		get: ['Get', 'Read one message by UID'],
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
		listAttachments: ['List Attachments', 'List metadata without downloading files'],
		downloadAttachments: ['Download Attachments', 'Download matching parts as binary data'],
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
	{
		...lookup('mailbox', 'Mailbox', 'INBOX', messageResources),
		displayOptions: { ...show(messageResources), hide: { operation: ['saveDraft'] } },
	},
	lookup('mailboxName', 'Mailbox', 'INBOX', ['mailbox'], ['delete', 'rename', 'status', 'quota']),
	field('mailboxName', 'Mailbox Name', {
		required: true,
		displayOptions: show(['mailbox'], ['create']),
	}),
	field('newName', 'New Name', { required: true, displayOptions: show(['mailbox'], ['rename']) }),
	{
		...num('uid', 'UID', 0),
		required: true,
		displayOptions: show(
			messageResources,
			uidOps.filter((op) => !sequenceOps.includes(op)),
		),
		description: 'Message UID from Search in the selected folder',
	},
	{
		...num('uid', 'UID', 0),
		required: true,
		displayOptions: { show: { resource: ['email'], operation: sequenceOps, '@version': [2, 3] } },
	},
	field('uids', 'UIDs', {
		required: true,
		placeholder: '41,42,50:60',
		displayOptions: { show: { resource: ['email'], operation: sequenceOps, '@version': [1] } },
		description: 'One UID, a comma-separated list or an ascending IMAP UID range',
	}),
	field('uidValidity', 'Expected UIDVALIDITY', {
		displayOptions: show(messageResources, [...uidOps, 'bulkMove', 'bulkMarkRead']),
		description: 'Optional folder generation from Search. Reject stale UIDs if it changed.',
	}),
	field('uids', 'UIDs', {
		required: true,
		placeholder: '41,42,43',
		displayOptions: show(['email'], ['bulkMove', 'bulkMarkRead']),
	}),
	lookup('targetFolder', 'Target Folder', '', ['email'], ['move', 'copy', 'bulkMove']),
	{
		...toggle(
			'createFolder',
			'Create Missing Folder',
			'create the target folder if it does not exist. Use an expression to name a new folder. Requires Full Access.',
		),
		displayOptions: show(['email'], ['move', 'copy', 'bulkMove']),
	},
	lookup('targetFolder', 'Restore Folder', 'INBOX', ['email'], ['restore']),
	lookup(
		'targetFolder',
		'Special Folder',
		'',
		['email'],
		['archive', 'trash', 'saveDraft', 'replyDraft'],
		true,
	),
	lookup('flag', 'Flag', '\\Flagged', ['email'], ['flag', 'unflag']),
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
	{
		...collection('options', 'Options', [...readOptions, ...paging, includeBody, extraFolders]),
		displayOptions: show(['email'], ['search']),
	},
	{
		...collection('options', 'Options', [...readOptions, includeBody, extraFolders]),
		displayOptions: show(['email'], ['getLatest']),
	},
	{
		...collection('options', 'Options', [...readOptions, ...paging, includeBody, includeSent]),
		displayOptions: show(['email'], ['getThread']),
	},
	{
		...collection('options', 'Options', [extraFolders]),
		displayOptions: show(['email'], ['count']),
	},
	{
		...collection('options', 'Options', [
			...readOptions,
			toggle('includeAttachments', 'Include Attachments', 'return attachment binaries'),
			toggle('markAsRead', 'Mark as Read', 'mark this message as read after fetching'),
		]),
		displayOptions: show(['email'], ['get']),
	},
	{
		...collection('attachmentFilter', 'Attachment Filter', [
			...searchFields.filter((x) => ['filename', 'mimeType'].includes(x.name)),
			...[
				ignoreEmbedded,
				field('part', 'Part Number', {
					placeholder: '2 or 2,3',
					description:
						'Only these parts, as listed in the attachments of a message. Separate several with commas.',
				}),
			].map((x) => ({ ...x, displayOptions: { show: { '@version': [2, 3] } } })),
			{
				...num('maxSizeMB', 'Max Size (MB)', 25, 0),
				displayOptions: { show: { '@version': [1] } },
				description: 'Skip larger attachments. Zero disables only this per-file filter.',
			},
		]),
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

export const triggerV2Options = forVersion(
	[2, 3],
	[
		collection('options', 'Options', [
			toggle(
				'includeBody',
				'Include Body',
				'return text, HTML, recipients and date of each new message',
			),
			includeHeaders,
			...headerInfo,
			embedImages,
			{ ...ignoreEmbedded, displayOptions: { show: { '/event': ['attachment'] } } },
			textLinks,
			toggle(
				'separateExecutions',
				'One Execution per Item',
				'start a separate execution for every message or change instead of one for all. Executions can run in parallel.',
			),
		]),
	],
);
