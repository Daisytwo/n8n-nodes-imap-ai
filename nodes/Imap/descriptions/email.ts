import type { IDisplayOptions, INodeProperties } from 'n8n-workflow';
import { bulkOps, changeOps, emailOps } from '../helpers/email';
import { field, lookup, show } from './fields';

/** Resources whose operations act on given emails. */
export const messageResources = ['email', 'download', 'calendar'];
/** Up to this version, mailbox, UID and UIDVALIDITY are separate fields that need not fit together. */
export const separate = [1, 2, 3];
/** From this version on, an email comes from the previous step unless someone chooses otherwise. */
export const together = [4];

const all = [...emailOps, ...bulkOps];
const single = all.filter((op) => !bulkOps.includes(op));
const reading = all.filter((op) => !changeOps.includes(op) && op !== 'replyDraft');
const changing = all.filter((op) => !reading.includes(op));

function source(several: boolean): INodeProperties {
	const email = several ? 'Emails' : 'Email';
	const { show: when } = show(messageResources, several ? bulkOps : single, together);
	return field('emailSource', 'Which ' + email, {
		type: 'options',
		noDataExpression: true,
		default: 'previous',
		options: [
			{
				name: `Use ${email} from Previous Step`,
				value: 'previous',
				description: 'Take mailbox, UID and UIDVALIDITY together from each input item',
			},
			{
				name: 'Enter Manually',
				value: 'manual',
				description: 'Enter all three yourself, also with expressions',
			},
		],
		// The tools of an AI agent have no previous step. There, the agent fills in the fields.
		displayOptions: { show: { ...when, '@tool': [false] } },
	});
}
/** Shows which email the node is going to use. The node itself reads the input item. */
function fromInput(several: boolean): INodeProperties {
	const { show: when } = show(messageResources, several ? bulkOps : single, together);
	return field('inputEmail', several ? 'Emails from Input' : 'Email from Input', {
		default: several
			? '={{ $input.all().length }}'
			: '={{ $json.mailbox }}, UID {{ $json.uid }},\nUIDVALIDITY {{ $json.uidValidity }}',
		description:
			'Mailbox, UID and UIDVALIDITY always come from the same input item. If one of them is missing, the node stops before it changes anything.',
		displayOptions: { show: { ...when, '@tool': [false], emailSource: ['previous'] } },
		disabledOptions: { show: { emailSource: ['previous'] } },
	});
}

/** A field for entering an email by hand. An AI agent always sees it. */
function manual(operation: string[], create: (when: IDisplayOptions) => INodeProperties) {
	const { show: when } = show(messageResources, operation, together);
	return [
		create({ show: { ...when, '@tool': [false], emailSource: ['manual'] } }),
		create({ show: { ...when, '@tool': [true] } }),
	];
}
const uidValidity = (required: boolean) =>
	manual(required ? changing : reading, (displayOptions) =>
		field('uidValidity', 'UIDVALIDITY', {
			required,
			displayOptions,
			description:
				'Use uidValidity of the same email to avoid acting on a different one. The numbers of a folder can start over.' +
				(required ? '' : ' Optional for reading, but required to mark the email as read.'),
		}),
	);

export const whichEmail: INodeProperties[] = [
	source(false),
	source(true),
	fromInput(false),
	fromInput(true),
	// Without a default, nobody can overlook that the folder has to fit the UID.
	...manual(all, (displayOptions) => lookup('mailbox', 'Mailbox', '', displayOptions)),
	...manual(single, (displayOptions) =>
		field('uid', 'Email UID', {
			required: true,
			placeholder: '42',
			displayOptions,
			description: 'Use uid from Search or the trigger, together with its mailbox',
		}),
	),
	...manual(bulkOps, (displayOptions) =>
		field('uids', 'Email UIDs', {
			required: true,
			placeholder: '41,42,43',
			displayOptions,
			description: 'Several uid values of the same mailbox, separated by commas',
		}),
	),
	...uidValidity(true),
	...uidValidity(false),
	...manual(single, (displayOptions) =>
		field('messageId', 'Message ID', {
			displayOptions,
			description:
				'Optional, but recommended. The node stops if the email has a different Message-ID. This reveals a wrong mailbox or account even if both numbers fit.',
		}),
	),
];
