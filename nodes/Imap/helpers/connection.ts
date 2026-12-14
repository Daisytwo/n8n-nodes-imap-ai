import type {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	ITriggerFunctions,
	ICredentialTestFunction,
	INodeProperties,
	INodeTypeDescription,
} from 'n8n-workflow';
import { ImapFlow, type ImapFlowOptions } from 'imapflow';
import { allowed, checkFolder, policy } from './policy';

type Context = IExecuteFunctions | ITriggerFunctions | ILoadOptionsFunctions;
const types = ['imapApi', 'imapGoogleOAuth2Api', 'imapMicrosoftOAuth2Api'];
export const credentials: INodeTypeDescription['credentials'] = types.map((name) => ({
	name,
	required: true,
	testedBy: 'testImap',
	displayOptions: { show: { account: [name] } },
}));
export const account: INodeProperties = {
	displayName: 'Account Type',
	name: 'account',
	type: 'options',
	noDataExpression: true,
	default: 'imapApi',
	options: [
		{ name: 'Password or Access Token', value: types[0] },
		{ name: 'Google OAuth2', value: types[1] },
		{ name: 'Microsoft OAuth2', value: types[2] },
	],
};
type Data = Record<string, unknown>;
export function config(data: Data, type: string): ImapFlowOptions {
	const managed = type !== types[0];
	const host = managed
		? type === types[1]
			? 'imap.gmail.com'
			: 'outlook.office365.com'
		: String(data.host || '');
	const user = String(data.user || '');
	const tls = (data.tlsOptions || {}) as Data;
	const advanced = (data.advanced || {}) as Data;
	const accessToken = managed ? (data.oauthTokenData as Data)?.access_token : data.accessToken;
	const oauth = managed || data.authentication === 'oauth2';
	if (!host || !user || !(oauth ? accessToken : data.password))
		throw new Error('Set the IMAP host, user and password or connect your OAuth2 account.');
	return {
		host,
		port: managed ? 993 : Number(data.port || 993),
		secure: managed || data.secure !== false,
		...(!managed && data.secure === false ? { doSTARTTLS: true } : {}),
		logger: false,
		auth: oauth
			? { user, accessToken: String(accessToken) }
			: { user, pass: String(data.password) },
		tls: {
			rejectUnauthorized: managed || tls.rejectUnauthorized !== false,
			minVersion: tls.minVersion === 'TLSv1.3' ? 'TLSv1.3' : 'TLSv1.2',
		},
		servername: tls.servername ? String(tls.servername) : undefined,
		disableCompression: !!advanced.disableCompress,
		connectionTimeout: Number(advanced.connectionTimeout ?? 30000),
		socketTimeout: Number(advanced.socketTimeout ?? 300000),
		maxIdleTime: 180000,
	};
}
async function connect(options: ImapFlowOptions) {
	const client = new ImapFlow(options);
	client.on('error', () => client.close());
	try {
		await client.connect();
		return client;
	} catch (err) {
		client.close();
		throw err;
	}
}
export async function open(context: Context, idle = false) {
	const type = String(context.getNode().parameters.account || types[0]);
	if (!types.includes(type)) throw new Error('Unknown IMAP account type');
	const data = await context.getCredentials<Data>(type);
	const permissions = policy(data);
	const opts = { ...config(data, type), disableAutoIdle: !idle };
	let client: ImapFlow;
	try {
		client = await connect(opts);
	} catch (err) {
		if (type === types[0] || !err.authenticationFailed)
			throw new Error('IMAP connection failed. Check host, TLS and credentials.');
		const oauthTokenData = await context.helpers.refreshOAuth2Token.call(context, type);
		client = await connect({
			...config({ ...data, oauthTokenData }, type),
			disableAutoIdle: !idle,
		});
	}
	return { client, permissions };
}
export async function safeLogout(client?: ImapFlow) {
	if (!client) return;
	try {
		await client.logout();
	} catch {
		client.close();
	}
}
export const testImap: ICredentialTestFunction = async function (credential) {
	try {
		const client = await connect(config(credential.data || {}, credential.type || types[0]));
		await safeLogout(client);
		return { status: 'OK', message: 'Connected to IMAP' };
	} catch {
		return {
			status: 'Error',
			message: 'Could not connect. Check host, TLS and credentials or reconnect OAuth2.',
		};
	}
};
export async function folders(this: ILoadOptionsFunctions) {
	const { client, permissions } = await open(this);
	try {
		return (await client.list())
			.filter((b) => allowed(permissions, b.path) && !b.flags.has('\\Noselect'))
			.map((b) => ({ name: b.path, value: b.path }));
	} finally {
		await safeLogout(client);
	}
}
export async function flags(this: ILoadOptionsFunctions) {
	const { client, permissions } = await open(this);
	try {
		const box = await client.mailboxOpen(
			checkFolder(permissions, String(this.getCurrentNodeParameter('mailbox') || 'INBOX')),
			{ readOnly: true },
		);
		return [...new Set(['\\Flagged', '\\Seen', ...box.flags, ...(box.permanentFlags || [])])]
			.filter((x) => !/^\\(?:recent|deleted|\*)$/i.test(x))
			.map((value) => ({ name: value, value }));
	} finally {
		await safeLogout(client);
	}
}
export const methods = { loadOptions: { folders, flags }, credentialTest: { testImap } };
