import { it, expect, vi } from 'vitest';
import { NodeHelpers, type INodeParameters } from 'n8n-workflow';
import { Imap, route } from '../nodes/Imap/Imap.node';
import { ImapTrigger } from '../nodes/Imap/ImapTrigger.node';
import { ImapApi } from '../credentials/ImapApi.credentials';
import { cursorV1, itemsV1 } from '../nodes/Imap/helpers/triggerV1';
import { policy } from '../nodes/Imap/helpers/policy';
import { resolveSequence } from '../nodes/Imap/helpers/uidSequence';
import { parseRawEmail } from '../nodes/Imap/helpers/parser';

// Saved node parameters from n8n-nodes-imap-agent@0.4.0, before the account selector.
const action = new Imap().description;
const trigger = new ImapTrigger().description;
function load(description: typeof action, input: INodeParameters, typeVersion = 1) {
	return NodeHelpers.getNodeParameters(
		description.properties,
		input,
		true,
		false,
		{ typeVersion },
		description,
	);
}

it('keeps the published credential, tool and node identities and the versions for new nodes', () => {
	expect(new ImapApi().name).toBe('imapApi');
	expect(action.name).toBe('imap');
	expect(action.usableAsTool).toBe(true);
	expect(trigger.name).toBe('imapTrigger');
	for (const [node, versions] of [
		[action, [1, 2, 3, 4]],
		[trigger, [1, 2, 3]],
	] as const) {
		expect(node.version).toEqual(versions);
		expect(node.defaultVersion).toBe(versions.at(-1));
		expect(load(node, {})).toMatchObject({ account: 'imapApi' });
	}
});

const legacy = {
	mailbox: ['list', 'status', 'quota', 'create', 'rename', 'delete', 'testConnection'],
	email: [
		'append',
		'copy',
		'delete',
		'flag',
		'get',
		'markRead',
		'markUnread',
		'move',
		'search',
		'unflag',
	],
	download: ['downloadAttachments', 'downloadEml'],
};

for (const [resource, operations] of Object.entries(legacy)) {
	it('retains the published ' + resource + ' operations', () => {
		const field = action.properties.find(
			(p) => p.name === 'operation' && p.displayOptions?.show?.resource?.includes(resource),
		);
		expect(field?.options?.map((o: any) => o.value)).toEqual(expect.arrayContaining(operations));
	});
}

it.each(['copy', 'delete', 'flag', 'markRead', 'markUnread', 'move', 'unflag'])(
	'keeps UIDs for %s distinct across node versions',
	(operation) => {
		const saved = { resource: 'email', operation, uids: '2:4,9', uid: 3, mailbox: 'Sales' };
		const v1 = load(action, saved);
		expect(v1).toMatchObject({ uids: '2:4,9', mailbox: 'Sales' });
		expect(v1).not.toHaveProperty('uid');
		const v2 = load(action, saved, 2);
		expect(v2).toMatchObject({ uid: 3, mailbox: 'Sales' });
		expect(v2).not.toHaveProperty('uids');
	},
);
it.each(['bulkMove', 'bulkMarkRead', 'move', 'get'])(
	'offers Expected UIDVALIDITY for %s',
	(operation) => {
		const saved = { resource: 'email', operation, uids: '7', uid: 7, uidValidity: '12' };
		for (const version of [1, 2, 3]) expect(load(action, saved, version).uidValidity).toBe('12');
	},
);
it('offers the same operations and settings in version 3 as in version 2', () => {
	const { properties } = action;
	for (const field of [...properties, ...trigger.properties]) {
		const versions = field.displayOptions?.show?.['@version'];
		if (versions) expect([[1], [2, 3], [1, 2, 3], [4]]).toContainEqual(versions);
	}
	// A setting that equals the default of its field still has to be saved.
	for (const [operation, name, value] of [
		['getThread', 'options', { includeSent: true }],
		['get', 'options', { embedImages: false }],
		['search', 'searchFilters', { ignoreEmbedded: true }],
	] as const) {
		const saved = { resource: 'email', operation, [name]: value };
		const stored = NodeHelpers.getNodeParameters(
			properties,
			saved,
			false,
			false,
			{ typeVersion: 3 },
			action,
		);
		expect(stored?.[name]).toEqual(value);
	}
});
it('retains version 1 download filters and trigger settings', () => {
	const download = {
		resource: 'download',
		operation: 'downloadAttachments',
		uid: 1,
		attachmentFilter: { maxSizeMB: 1, filename: 'bill', mimeType: 'application/*' },
	};
	expect(load(action, download)).toMatchObject(download);
	const input = {
		mailbox: 'Sales',
		events: ['newMessage', 'expunged', 'flagsChanged'],
		mode: 'auto',
		pollInterval: 90,
		triggerFilters: { subject: 'Invoice', from: 'Alex', to: 'Sales' },
		fetchOptions: {
			includeHeaders: true,
			includeAttachments: true,
			includeBody: true,
			maxAttachmentSizeMB: 2,
		},
		manualSample: 4,
	};
	expect(load(trigger, input)).toMatchObject(input);
	expect(load(trigger, input)).not.toHaveProperty('mailboxes');
	expect(load(trigger, {}, 2)).toMatchObject({ mailboxes: 'INBOX', event: 'new', mode: 'idle' });
});

it('limits and filters wildcard matches before acting', async () => {
	const client = { search: vi.fn(async () => [2, 3, 7]) } as any;
	expect(await resolveSequence(client, '2, 6:*', 2)).toEqual({
		sequence: '2,6:*',
		list: [2, 7],
		requestedCount: null,
	});
	await expect(resolveSequence(client, '1:*', 2)).rejects.toThrow('Too many');
	await expect(resolveSequence(client, '8:*', 2)).rejects.toThrow('No message');
	expect(await resolveSequence(client, '2:4', 2)).toEqual({
		sequence: '2:4',
		list: [2, 3],
		requestedCount: 3,
	});
});
it.each(['1:0', '2:1', '1:*:2', '-1', '1,', '*', '4294967296'])(
	'rejects invalid write sequence %s',
	async (s) => {
		await expect(resolveSequence({} as any, s, 5)).rejects.toThrow(/UID/);
	},
);
it('never upgrades permission or implies permanent deletion for old nodes', async () => {
	const ctx = {
		getNode: () => ({ typeVersion: 1 }),
		getNodeParameter: (name: string) =>
			({ resource: 'email', operation: 'delete', uids: '1:*' })[name],
	} as any;
	for (const profile of ['readOnly', 'full']) {
		await expect(
			route(ctx, { client: {} as any, permissions: policy({ profile }) }, 0),
		).rejects.toThrow(profile === 'full' ? 'confirmation' : 'read-only');
	}
});
it('converts the 0.4.0 next UID to the last processed UID', () => {
	expect(cursorV1({ lastUidNext: 11, uidValidity: 102 })).toEqual({ validity: '102', last: 10 });
	expect(cursorV1({})).toBeUndefined();
});
it('keeps trigger event names and matches all selected filters on new mail', async () => {
	const input = {
		mailbox: 'Sales',
		subject: 'New INVOICE',
		from: [{ name: 'Alex' }],
		to: [{ address: 'sales@test' }],
		event: 'new',
	};
	const options = {
		folder: 'Sales',
		events: ['newMessage', 'expunged', 'flagsChanged'],
		options: {},
		filters: { subject: 'invoice', from: 'alex', to: 'sales' },
	};
	const result = await itemsV1(
		{} as any,
		{} as any,
		[
			input,
			{ ...input, subject: 'Other' },
			{ ...input, to: [] },
			{ ...input, from: [] },
			{ event: 'flags', uid: 1 },
			{ event: 'deleted', uid: 2 },
		],
		options,
		100,
	);
	expect(result.map((r) => r.json.event)).toEqual(['newMessage', 'flagsChanged', 'expunged']);
	expect(
		await itemsV1({} as any, {} as any, [input], { ...options, events: ['flagsChanged'] }, 100),
	).toEqual([]);
});
it('applies the legacy per-file filter to decoded bytes before preparing binary data', async () => {
	const raw = Buffer.from(
		[
			'Content-Type: application/pdf; name="file.pdf"',
			'Content-Disposition: attachment; filename="file.pdf"',
			'Content-Transfer-Encoding: base64',
			'',
			'JVBERi0=',
		].join('\r\n'),
	);
	const prepareBinaryData = vi.fn(async () => ({ data: '...' }));
	const parse = (maxSizeMB: number) =>
		parseRawEmail({ helpers: { prepareBinaryData } } as any, raw, 1, {
			includeAttachments: true,
			attachmentFilter: { maxSizeMB, mimeType: 'APPLICATION/*' },
		});
	expect((await parse(4 / 1048576)).binary).toBeUndefined();
	expect(prepareBinaryData).not.toHaveBeenCalled();
	expect((await parse(5 / 1048576)).json.attachments?.[0]).toMatchObject({
		size: 5,
		binaryKey: 'attachment_0',
	});
});
