/** What imapflow adds to the error of a refused command, whose message is only "Command failed". */
type Refusal = Error & {
	code?: string;
	mailboxMissing?: boolean;
	responseText?: string;
	serverResponseCode?: string;
};

/** A failure described by this package. Its message may appear in the log of n8n. */
export class LocalFailure extends Error {}

const reasons: Record<string, string> = {
	ALREADYEXISTS: 'The folder already exists.',
	APPENDLIMIT: 'The message is too large for this server.',
	NOPERM: 'The account has no permission for this action.',
	OVERQUOTA: 'The mailbox is full.',
};

export function isMissingFolder(error: unknown): boolean {
	const { code, mailboxMissing, serverResponseCode } = (error ?? {}) as Refusal;
	return (
		!!mailboxMissing ||
		code === 'NotFound' ||
		['NONEXISTENT', 'TRYCREATE'].includes(String(serverResponseCode).toUpperCase())
	);
}

/**
 * Explain what the server refused. Its own words may name folders or accounts, so they belong to
 * the execution and never into the log of n8n.
 */
export function explain(error: unknown, folder?: string): Error {
	const refusal = error as Refusal;
	if (folder !== undefined && isMissingFolder(error)) return missingFolder(folder);
	if (refusal.message !== 'Command failed') return refusal;
	const code = String(refusal.serverResponseCode).toUpperCase();
	const answer = String(refusal.responseText ?? '').slice(0, 300);
	return new Error(
		[reasons[code] ?? 'The server refused the request.', answer && 'Its answer: ' + answer]
			.filter(Boolean)
			.join(' '),
	);
}
/** Run a command that names a folder, so that a missing one can be reported by name. */
export async function onFolder<T>(folder: string, command: () => Promise<T>): Promise<T> {
	try {
		return await command();
	} catch (error) {
		throw explain(error, folder);
	}
}
export const missingFolder = (folder: string) =>
	new Error(`Folder not found: "${folder}". Use the exact path returned by List.`);
export const missingMessage = (uid: number, folder: string) =>
	new Error(`No message with UID ${uid} in "${folder}". Search again.`);
