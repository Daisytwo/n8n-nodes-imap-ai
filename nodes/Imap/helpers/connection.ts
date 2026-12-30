import type {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	ITriggerFunctions,
	ICredentialTestFunction,
	INodeProperties,
	INodeTypeDescription,
} from 'n8n-workflow';
import type { ImapFlowOptions } from 'imapflow';
import { ImapFlow } from '../vendor';
import { isMissingFolder, LocalFailure } from './errors';
import { localized } from './language';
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
export class ConnectionFailure extends LocalFailure {
	constructor(
		message: string,
		/** The server refused the login, so repeating it soon could lock the account. */
		readonly rejected = false,
	) {
		super(message);
	}
}
// Only return controlled messages. Server responses may include account information.
export function failureReason(error: unknown): string {
	if (error instanceof LocalFailure) return error.message;
	const e = error as
		| { code?: string; authenticationFailed?: boolean; cause?: { code?: string } }
		| undefined;
	const code = String(e?.code || e?.cause?.code || '');
	if (e?.authenticationFailed || code === 'AUTHENTICATIONFAILED')
		return 'IMAP authentication failed. Check the user and password or reconnect OAuth2.';
	if (isMissingFolder(error)) return 'The folder does not exist anymore. Check its path.';
	if (['ENOTFOUND', 'EAI_AGAIN', 'ENODATA'].includes(code))
		return 'IMAP DNS lookup failed. Check the host name.';
	if (code === 'ECONNREFUSED') return 'IMAP connection refused. Check the host and port.';
	if (['ETIMEDOUT', 'ETIMEOUT', 'CONNECT_TIMEOUT', 'GREETING_TIMEOUT'].includes(code))
		return 'IMAP connection timed out. Check reachability and timeout settings.';
	if (['ECONNRESET', 'EPIPE', 'NoConnection'].includes(code))
		return 'IMAP connection was interrupted.';
	if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/.test(code))
		return 'IMAP TLS certificate validation failed. Check the server name and certificate chain.';
	if (/TLS|SSL|EPROTO/i.test(code))
		return 'IMAP TLS negotiation failed. Check the port and TLS mode.';
	return 'IMAP request failed. Check the server and account settings.';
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
	// Without an earlier start of IDLE, new mail right after a check would wait for 15 seconds.
	const waiting = idle ? { autoIdleDelay: 500 } : { disableAutoIdle: true };
	let client: ImapFlow;
	try {
		client = await connect({ ...config(data, type), ...waiting });
	} catch (err) {
		if (type === types[0] || !err.authenticationFailed)
			throw new ConnectionFailure(failureReason(err), !!err.authenticationFailed);
		let oauthTokenData;
		try {
			oauthTokenData = await context.helpers.refreshOAuth2Token.call(context, type);
		} catch {
			throw new ConnectionFailure('IMAP OAuth2 refresh failed. Reconnect the account.', true);
		}
		try {
			client = await connect({ ...config({ ...data, oauthTokenData }, type), ...waiting });
		} catch (retry) {
			throw new ConnectionFailure(failureReason(retry), !!retry.authenticationFailed);
		}
	}
	return { client, permissions, user: String(data.user || '') };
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
	} catch (error) {
		return { status: 'Error', message: failureReason(error) };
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
/** The same for a folder that the server can tell. n8n marks an empty value as wrong unless listed. */
export async function foldersOrAutomatic(this: ILoadOptionsFunctions) {
	return [localized({ name: 'Automatic', value: '' }), ...(await folders.call(this))];
}
export async function flags(this: ILoadOptionsFunctions) {
	const { client, permissions } = await open(this);
	try {
		// Without a mailbox field, the previous step decides about the folder. Any other one will do.
		const usual = allowed(permissions, 'INBOX') ? 'INBOX' : permissions.folders[0];
		const box = await client.mailboxOpen(
			checkFolder(permissions, String(this.getCurrentNodeParameter('mailbox') || usual)),
			{ readOnly: true },
		);
		return [...new Set(['\\Flagged', '\\Seen', ...box.flags, ...(box.permanentFlags || [])])]
			.filter((x) => !/^\\(?:recent|deleted|\*)$/i.test(x))
			.map((value) => ({ name: value, value }));
	} finally {
		await safeLogout(client);
	}
}
export const methods = {
	loadOptions: { folders, foldersOrAutomatic, flags },
	credentialTest: { testImap },
};
