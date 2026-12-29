import { it, expect, vi, afterEach } from 'vitest';

import { open } from '../nodes/Imap/helpers/connection';
import { ImapTrigger } from '../nodes/Imap/ImapTrigger.node';
import { Imap } from '../nodes/Imap/Imap.node';

const mock = vi.hoisted(() => ({ connect: vi.fn(), instances: [] as any[] }));
vi.mock('imapflow', async () => {
	const { EventEmitter } = await import('node:events');
	return {
		ImapFlow: class extends EventEmitter {
			usable = true;
			mailbox = { uidValidity: 7n, uidNext: 2, path: 'INBOX' };
			constructor(public opts: unknown) {
				super();
				mock.instances.push(this);
			}
			async connect() {
				return mock.connect(this.opts);
			}
			async mailboxOpen() {
				return this.mailbox;
			}
			async noop() {}
			async search() {
				return [1, 2];
			}
			async *fetch(ids: number[]) {
				for (const uid of ids) yield { uid, flags: new Set() };
			}
			async logout() {
				this.close();
			}
			close() {
				this.usable = false;
				this.emit('close');
			}
		},
	};
});
afterEach(() => {
	vi.useRealTimers();
	mock.connect.mockReset();
	mock.instances.length = 0;
});
function context(account = 'imapApi') {
	const state = {};
	return {
		getNode: () => ({ name: 'IMAP', parameters: { account } }),
		getCredentials: async () => ({
			user: 'demo',
			password: 'demo',
			host: 'localhost',
			oauthTokenData: { access_token: 'old' },
		}),
		helpers: { refreshOAuth2Token: vi.fn(async () => ({ access_token: 'renewed' })) },
		getMode: () => 'trigger',
		getNodeParameter: (name: string, def: unknown) => def,
		getWorkflowStaticData: () => state,
		emit: vi.fn(),
	};
}
it.each([
	['imapGoogleOAuth2Api', 'imap.gmail.com'],
	['imapMicrosoftOAuth2Api', 'outlook.office365.com'],
])('renews %s on authentication failure and retries once', async (type, host) => {
	const ctx = context(type);
	mock.connect.mockRejectedValueOnce({ authenticationFailed: true });
	await open(ctx as any);
	expect(ctx.helpers.refreshOAuth2Token).toHaveBeenCalledOnce();
	expect(mock.connect).toHaveBeenCalledTimes(2);
	expect(mock.connect.mock.calls[1][0]).toMatchObject({ host, auth: { accessToken: 'renewed' } });
});
it('does not refresh on unrelated errors', async () => {
	const ctx = context('imapGoogleOAuth2Api');
	mock.connect.mockRejectedValueOnce(new Error('offline'));
	await expect(open(ctx as any)).rejects.toThrow('failed');
	expect(ctx.helpers.refreshOAuth2Token).not.toHaveBeenCalled();
});
it('reconnects after close and cancels future scans on shutdown', async () => {
	vi.useFakeTimers();
	const ctx = context();
	const trigger = await new ImapTrigger().trigger.call(ctx as any);
	mock.instances[0].close();
	await vi.advanceTimersByTimeAsync(500);
	expect(mock.instances).toHaveLength(2);
	expect(ctx.emit).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(61000);
	expect(ctx.emit).toHaveBeenCalledTimes(1);
	await trigger.closeFunction!();
	await vi.advanceTimersByTimeAsync(61000);
	expect(mock.instances).toHaveLength(2);
	expect(vi.getTimerCount()).toBe(0);
});
it('links failures and successes and reuses a single connection', async () => {
	const ctx = {
		...context(),
		getInputData: () => [{}, {}],
		continueOnFail: () => true,
		getNodeParameter: (k: string, i: number, d: unknown) =>
			({
				resource: 'email',
				operation: 'count',
				searchFilters: i ? {} : { seen: true, unseen: true },
			})[k] ?? d,
	};
	const [rows] = await new Imap().execute.call(ctx as any);
	expect(rows.map((r) => r.pairedItem)).toEqual([{ item: 0 }, { item: 1 }]);
	expect(rows[0].json.error).toMatch(/Seen/);
	expect(rows[1].json.count).toBe(2);
	expect(mock.instances).toHaveLength(1);
	expect(mock.instances[0].usable).toBe(false);
});
it('tries a refused login once for all items and reconnects after an interruption', async () => {
	const items = (count: number) => ({
		...context(),
		getInputData: () => Array.from({ length: count }, () => ({})),
		continueOnFail: () => true,
		getNodeParameter: (k: string, _i: number, d: unknown) =>
			({ resource: 'email', operation: 'count' })[k] ?? d,
	});
	mock.connect.mockRejectedValue({ authenticationFailed: true });
	const [refused] = await new Imap().execute.call(items(5) as any);
	expect(refused).toHaveLength(5);
	expect(refused.every(({ json }) => /authentication failed/.test(String(json.error)))).toBe(true);
	expect(mock.connect).toHaveBeenCalledOnce();

	mock.connect.mockReset();
	mock.connect.mockImplementationOnce(() => {
		mock.instances.at(-1).search = async function () {
			this.close();
			throw new Error('Connection lost');
		};
	});
	const [rows] = await new Imap().execute.call(items(3) as any);
	expect(rows.map(({ json }) => json.error ?? json.count)).toEqual(['Connection lost', 2, 2]);
	expect(mock.connect).toHaveBeenCalledTimes(2);
});
it('preserves the published continue-on-fail context and item link without message contents', async () => {
	const params = {
		resource: 'email',
		operation: 'move',
		mailbox: 'Sales',
		uids: '7:9',
		targetFolder: 'Archive',
		rawMessage: 'private',
	};
	const ctx = {
		...context(),
		getNode: () => ({ name: 'Old workflow', parameters: params, typeVersion: 1 }),
		getInputData: () => [{}],
		continueOnFail: () => true,
		getNodeParameter: (name: string, i: number, def: unknown) => {
			if (name === 'uid') throw new Error('parameter unavailable');
			return params[name] ?? def;
		},
	};
	const [rows] = await new Imap().execute.call(ctx as any);
	expect(rows).toEqual([
		{
			pairedItem: { item: 0 },
			json: {
				error: expect.stringMatching(/read-only/),
				resource: 'email',
				operation: 'move',
				mailbox: 'Sales',
				uids: '7:9',
				targetFolder: 'Archive',
			},
		},
	]);
});

it.each([
	['ENOTFOUND', 'DNS'],
	['ETIMEDOUT', 'timed out'],
	['ECONNREFUSED', 'refused'],
	['ECONNRESET', 'interrupted'],
	['CERT_HAS_EXPIRED', 'certificate'],
	['EPROTO', 'TLS'],
	['AUTHENTICATIONFAILED', 'authentication'],
])('classifies %s without exposing server messages', async (code, label) => {
	const failure = { code, message: 'private server message' };
	mock.connect.mockRejectedValue(failure);
	const ctx = context();
	await expect(open(ctx as any)).rejects.toThrow(label);
	const test = new Imap().methods.credentialTest.testImap;
	const result = await test.call(
		ctx as any,
		{ data: await ctx.getCredentials(), type: 'imapApi' } as any,
	);
	expect(result.status).toBe('Error');
	expect(result.message).toContain(label);
	expect(result.message).not.toContain('private');
});
it('explains OAuth refresh failure and a rejected second connection', async () => {
	const ctx = context('imapGoogleOAuth2Api');
	ctx.helpers.refreshOAuth2Token.mockRejectedValueOnce(new Error('private'));
	mock.connect.mockRejectedValue({ authenticationFailed: true });
	await expect(open(ctx as any)).rejects.toThrow('refresh failed');
	await expect(open(ctx as any)).rejects.toThrow('authentication failed');
});
it('logs the failure category and retries without losing progress', async () => {
	vi.useFakeTimers();
	const ctx = { ...context(), logger: { warn: vi.fn() } };
	const t = await new ImapTrigger().trigger.call(ctx as any);
	mock.connect.mockRejectedValueOnce({ code: 'ENOTFOUND', message: 'private' });
	mock.instances[0].close();
	await vi.advanceTimersByTimeAsync(500);
	expect(ctx.logger.warn).toHaveBeenCalledWith(expect.stringContaining('DNS'));
	expect(JSON.stringify(ctx.logger.warn.mock.calls)).not.toContain('private');
	await vi.advanceTimersByTimeAsync(3000);
	expect(ctx.emit).toHaveBeenCalledOnce();
	await t.closeFunction!();
});
it('samples a v1 mailbox without changing production progress', async () => {
	const ctx = {
		...context(),
		getMode: () => 'manual',
		getNode: () => ({ typeVersion: 1, parameters: {} }),
		getNodeParameter: (name: string, def: unknown) =>
			name === 'triggerFilters' ? { subject: 'missing' } : def,
	};
	const t = await new ImapTrigger().trigger.call(ctx as any);
	await t.manualTriggerFunction!();
	expect(ctx.emit.mock.calls[0][0][0][0].json).toMatchObject({ _sample: true, mailbox: 'INBOX' });
	expect(ctx.getWorkflowStaticData()).toEqual({});
	expect(mock.instances[0].usable).toBe(false);
});
it('migrates the v1 watermark once even if two messages exceed the limit', async () => {
	vi.useFakeTimers();
	const state = { lastUidNext: 1, uidValidity: 7 };
	const ctx = {
		...context(),
		getWorkflowStaticData: () => state,
		logger: { warn: vi.fn() },
		getNode: () => ({ typeVersion: 1, parameters: {} }),
		getNodeParameter: (n: string, d: unknown) =>
			n === 'fetchOptions' ? { includeHeaders: true } : d,
	};
	mock.connect.mockImplementation(() => {
		mock.instances.at(-1).fetch = async function* (ids: number[]) {
			for (const uid of ids) yield { uid, size: 30 * 1024 * 1024 };
		};
	});
	const t = await new ImapTrigger().trigger.call(ctx as any);
	expect(ctx.emit.mock.calls[0][0][0].map((r: any) => r.json.contentSkipped)).toEqual([true, true]);
	expect(state).not.toHaveProperty('lastUidNext');
	await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
	expect(ctx.emit).toHaveBeenCalledOnce();
	expect(mock.instances).toHaveLength(1);
	await t.closeFunction!();
});
