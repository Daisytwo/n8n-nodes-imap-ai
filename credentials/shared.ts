import type { INodeProperties } from 'n8n-workflow';
import { localized } from '../nodes/Imap/helpers/language';
const access: INodeProperties[] = [
	{
		displayName: 'Access Profile',
		name: 'profile',
		type: 'options',
		default: 'readOnly',
		options: [
			{ name: 'Read Only', value: 'readOnly' },
			{ name: 'Assistant', value: 'assistant' },
			{ name: 'Full Access', value: 'full' },
		],
		description:
			'Assistant can move, copy, flag and draft. Full Access also permits trash, deletion, raw append and folder management.',
	},
	{
		displayName: 'Allowed Folders',
		name: 'allowedFolders',
		type: 'string',
		typeOptions: { rows: 3 },
		default: '',
		description: 'Exact folder paths, one per line. Leave empty to allow all folders.',
	},
	{
		displayName: 'Maximum Results per Input',
		name: 'maxResults',
		type: 'number',
		typeOptions: { minValue: 1, maxValue: 5000 },
		default: 250,
	},
	{
		displayName: 'Maximum Download Size (MiB)',
		name: 'maxMB',
		type: 'number',
		typeOptions: { minValue: 1, maxValue: 512 },
		default: 25,
		description: 'Maximum total message or attachment bytes requested for one input item',
	},
];
export function oauthFields(provider: 'google' | 'microsoft'): INodeProperties[] {
	const google = provider === 'google';
	const microsoft = (endpoint: string) =>
		`=https://login.microsoftonline.com/{{$self["tenant"] || "common"}}/oauth2/v2.0/${endpoint}`;
	return localized<INodeProperties[]>([
		...Object.entries({
			grantType: 'authorizationCode',
			authentication: 'body',
			authUrl: google ? 'https://accounts.google.com/o/oauth2/v2/auth' : microsoft('authorize'),
			accessTokenUrl: google ? 'https://oauth2.googleapis.com/token' : microsoft('token'),
			scope: google
				? 'https://mail.google.com/'
				: 'offline_access https://outlook.office.com/IMAP.AccessAsUser.All',
			authQueryParameters: google ? 'access_type=offline&prompt=consent' : 'prompt=select_account',
		}).map(([name, value]) => ({
			displayName: name,
			name,
			type: 'hidden' as const,
			default: value,
		})),
		...(google
			? []
			: [
					{
						displayName: 'Tenant',
						name: 'tenant',
						type: 'string' as const,
						default: 'common',
						description:
							'Directory (tenant) ID or domain of your organization, or "consumers" for personal accounts. Apps that are registered for a single organization do not work with "common".',
					},
				]),
		{ displayName: 'Email', name: 'user', type: 'string', default: '', required: true },
		...access,
	]);
}
/** The access rules and the fields that follow them. */
export const withAccess = (fields: INodeProperties[]) => localized([...access, ...fields]);
