import { it, expect, vi, describe } from 'vitest';
import { simpleParser } from 'mailparser';
import type { IExecuteFunctions } from 'n8n-workflow';
import type { ImapFlow } from 'imapflow';
import { route } from '../nodes/Imap/Imap.node';
import { policy } from '../nodes/Imap/helpers/policy';

const anna = { name: 'Anna Müller', address: 'anna@example.org' };
const me = { name: 'Ich', address: 'Me@example.org' };
const ben = { name: '', address: 'ben@example.org' };
const envelope = {
	date: new Date('2026-12-16T12:36:00Z'),
	subject: 'Angebot für Grün',
	messageId: '<three@example.org>',
	inReplyTo: '<two@example.org>',
	from: [anna],
	replyTo: [anna],
	to: [me, ben],
	cc: [{ name: 'Cleo', address: 'cleo@example.org' }],
};
const plain = { type: 'text/plain', part: '1' };

async function save(
	operation: 'saveDraft' | 'replyDraft',
	params: Record<string, unknown> = {},
	mail: {
		envelope?: object;
		structure?: object;
		text?: string;
		headers?: string;
		missing?: boolean;
	} = {},
	profile: Record<string, unknown> = {},
	files: Record<string, { fileName?: string; mimeType: string; data: Buffer }> = {},
) {
	const values: Record<string, unknown> = {
		resource: 'email',
		operation,
		mailbox: 'INBOX',
		uid: 7,
		uidValidity: '12',
		draftBody: 'Danke, passt.',
		...params,
	};
	const client = {
		mailbox: { path: 'INBOX', uidValidity: 12n },
		list: async () => [{ specialUse: '\\Drafts', path: 'Entwürfe' }],
		append: vi.fn(async (_path: string, _raw: Buffer, _flags: string[]) => ({ uid: 42 })),
		fetchOne: vi.fn(
			async () =>
				!mail.missing && {
					uid: 7,
					envelope: { ...envelope, ...mail.envelope },
					bodyStructure: mail.structure ?? plain,
					headers: Buffer.from(
						mail.headers ?? 'References: <one@example.org> <two@example.org>\r\n',
					),
				},
		),
		fetch: vi.fn(async function* () {
			const text = Buffer.from(mail.text ?? 'Hallo,\r\n\r\n> früher\r\nGruß');
			yield { uid: 7, bodyParts: new Map([['1', text]]) };
		}),
	};
	const ctx = {
		getNode: () => ({ name: 'Test', typeVersion: 2 }),
		getTimezone: () => 'Europe/Berlin',
		getNodeParameter: (name: string, _index: number, def: unknown) => values[name] ?? def,
		helpers: {
			assertBinaryData: (_i: number, name: string) => {
				if (!files[name]) throw new Error('No binary field ' + name);
				return files[name];
			},
			getBinaryDataBuffer: async (_i: number, name: string) => files[name].data,
		},
	} as unknown as IExecuteFunctions;
	const [{ json }] = await route(
		ctx,
		{
			client: client as unknown as ImapFlow,
			permissions: policy({ profile: 'assistant', ...profile }),
			user: 'me@example.org',
		},
		0,
	);
	const [folder, raw, flags] = client.append.mock.calls[0];
	const parsed = await simpleParser(raw);
	const list = (field: 'to' | 'cc' | 'bcc' | 'from') =>
		[parsed[field] ?? []].flat().flatMap((x) => x.value.map((a) => a.address));
	return { json, client, folder, flags, raw: raw.toString(), parsed, list };
}

describe('reply drafts', () => {
	it('answers the sender in the same conversation and quotes the text', async () => {
		const r = await save('replyDraft');
		expect([r.folder, r.flags]).toEqual(['Entwürfe', ['\\Draft', '\\Seen']]);
		expect(r.list('to')).toEqual(['anna@example.org']);
		expect(r.list('cc')).toEqual([]);
		expect(r.list('from')).toEqual([]);
		expect(r.parsed.subject).toBe('Re: Angebot für Grün');
		expect(r.parsed.inReplyTo).toBe('<three@example.org>');
		expect(r.parsed.references).toEqual([
			'<one@example.org>',
			'<two@example.org>',
			'<three@example.org>',
		]);
		expect(r.parsed.text).toBe(
			'Danke, passt.\n\n2026-12-16 13:36, Anna Müller <anna@example.org>:\n' +
				'> Hallo,\n>\n>> früher\n> Gruß\n',
		);
		expect(r.parsed.html).toBe(false);
		expect(r.json).toMatchObject({
			draft: true,
			mailbox: 'Entwürfe',
			uid: 42,
			inReplyTo: '<three@example.org>',
			to: [anna],
			cc: [],
			source: { mailbox: 'INBOX', uid: 7, uidValidity: '12' },
		});
	});
	it('uses Reply-To and keeps an existing reply prefix', async () => {
		const r = await save(
			'replyDraft',
			{},
			{
				envelope: { replyTo: [ben], subject: 'AW: Angebot' },
			},
		);
		expect(r.list('to')).toEqual(['ben@example.org']);
		expect(r.parsed.subject).toBe('AW: Angebot');
		const other = await save('replyDraft', {}, { envelope: { subject: 'Return: 5' } });
		expect(other.parsed.subject).toBe('Re: Return: 5');
	});
	it('adds the other recipients without your own address or duplicates', async () => {
		const r = await save(
			'replyDraft',
			{ replyAll: true, draftOptions: { cc: 'dora@example.org' } },
			{ envelope: { cc: [...envelope.cc, ben, anna] } },
		);
		expect(r.list('to')).toEqual(['anna@example.org']);
		expect(r.list('cc')).toEqual(['ben@example.org', 'cleo@example.org', 'dora@example.org']);
	});
	it('returns all copies of the draft once, including those that were typed', async () => {
		const cc =
			'BEN@example.org, "Dora, Büro" <dora@example.org>, Team: eva@example.org, tom@example.org;';
		const draftOptions = { cc, bcc: 'Archiv <archive@example.org>' };
		const { json, list } = await save('replyDraft', { replyAll: true, draftOptions });
		const addresses = [
			'cleo@example.org',
			'BEN@example.org',
			'dora@example.org',
			'eva@example.org',
			'tom@example.org',
		];
		expect((json.cc as any[]).map(({ address }) => address)).toEqual(addresses);
		expect(json.cc).toContainEqual({ name: 'Dora, Büro', address: 'dora@example.org' });
		expect(json.bcc).toEqual([{ name: 'Archiv', address: 'archive@example.org' }]);
		expect(list('cc')).toEqual(addresses);
		expect(list('bcc')).toEqual(['archive@example.org']);
		expect((await save('replyDraft')).json).not.toHaveProperty('bcc');
	});
	it('saves exactly the copies that its output names', async () => {
		const twice = 'Eva <eva@example.org>, EVA@example.org, tom@example.org, Eva <eva@example.org>';
		const group = 'Team: tom@example.org, "Groß, Eva" <eva@example.org>, tom@example.org;';
		for (const [text, expected] of [
			[twice, ['Eva <eva@example.org>', 'tom@example.org']],
			[group, ['tom@example.org', '"Groß, Eva" <eva@example.org>']],
			['ben@example.org', ['ben@example.org']],
			['Nobody:;', []],
			[' ', []],
		] as const)
			for (const replyAll of [false, true]) {
				const draftOptions = { cc: text, bcc: text };
				const { json, parsed } = await save('replyDraft', { replyAll, draftOptions });
				const write = ({ name, address }: { name?: string; address?: string }) =>
					!name ? address : `${/,/.test(name) ? `"${name}"` : name} <${address}>`;
				const inDraft = (field: 'cc' | 'bcc') =>
					[parsed[field] ?? []].flat().flatMap(({ value }) => value.map(write));
				const typedCopies = inDraft('cc').filter((x) => !/^(?:ben|Cleo)/.test(x!));
				expect(typedCopies).toEqual(expected.filter((x) => !x.startsWith('ben')));
				expect(inDraft('bcc')).toEqual(expected);
				expect(((json.cc ?? []) as any[]).map(write)).toEqual(inDraft('cc'));
				expect(((json.bcc ?? []) as any[]).map(write)).toEqual(inDraft('bcc'));
			}
	});
	it('leaves out an alias that is set as sender', async () => {
		const r = await save('replyDraft', {
			replyAll: true,
			draftOptions: { from: 'Ben <BEN@example.org>' },
		});
		expect(r.list('from')).toEqual(['BEN@example.org']);
		expect(r.list('cc')).toEqual(['cleo@example.org']);
	});
	it('continues with the recipients when answering your own message', async () => {
		const r = await save(
			'replyDraft',
			{ replyAll: true },
			{
				envelope: { from: [me], replyTo: [me], to: [anna, ben] },
			},
		);
		expect(r.list('to')).toEqual(['anna@example.org', 'ben@example.org']);
		expect(r.list('cc')).toEqual(['cleo@example.org']);
	});
	it('falls back to In-Reply-To and works without any message IDs', async () => {
		const some = await save('replyDraft', {}, { headers: '\r\n' });
		expect(some.parsed.references).toEqual(['<two@example.org>', '<three@example.org>']);
		const none = await save(
			'replyDraft',
			{},
			{
				headers: '\r\n',
				envelope: { messageId: undefined, inReplyTo: undefined },
			},
		);
		expect(none.parsed.references).toBeUndefined();
		expect(none.list('to')).toEqual(['anna@example.org']);
	});
	it('can leave out the quote without downloading the message', async () => {
		const r = await save('replyDraft', { quoteOriginal: false });
		expect(r.parsed.text?.trim()).toBe('Danke, passt.');
		expect(r.client.fetch).not.toHaveBeenCalled();
	});
	it('quotes HTML messages as text in plain and HTML drafts', async () => {
		const r = await save(
			'replyDraft',
			{
				draftBody: '<html><body><p>Hallo <b>Anna</b></p></body></html>',
				draftOptions: { html: true },
			},
			{
				structure: { type: 'text/html', part: '1' },
				text: '<p>1 &lt; 2</p><script>x()</script><img src="https://t.example/p.gif">',
			},
		);
		const html = String(r.parsed.html);
		expect(html).toContain('<b>Anna</b>');
		expect(html).toMatch(/<blockquote type="cite"[^>]*>1 &lt; 2<\/blockquote><\/body><\/html>/);
		expect(r.raw).not.toMatch(/script|p\.gif/);
		expect(r.parsed.text).toMatch(/^Hallo Anna\n\n2026-12-16 13:36, .*:\n> 1 < 2\n/);
	});
	it('refuses a missing message, a message without sender and a stale UID', async () => {
		await expect(save('replyDraft', {}, { missing: true })).rejects.toThrow(
			'No message with UID 7',
		);
		await expect(save('replyDraft', {}, { envelope: { from: [], replyTo: [] } })).rejects.toThrow(
			'no address',
		);
		await expect(save('replyDraft', { uidValidity: '11' })).rejects.toThrow('UIDVALIDITY');
	});
	it('respects the access profile and folder restrictions', async () => {
		await expect(save('replyDraft', {}, {}, { profile: 'readOnly' })).rejects.toThrow('read-only');
		await expect(save('replyDraft', {}, {}, { allowedFolders: 'Entwürfe' })).rejects.toThrow(
			'permitted',
		);
		await expect(save('replyDraft', {}, {}, { allowedFolders: 'INBOX' })).rejects.toThrow(
			'permitted',
		);
	});
});

describe('draft options', () => {
	const files = {
		data: { fileName: 'Angebot grün.pdf', mimeType: 'application/pdf', data: Buffer.from('%PDF-') },
		note: { mimeType: 'text/plain', data: Buffer.from('x') },
	};
	const draft = { draftTo: 'anna@example.org', draftSubject: 'Hi', draftBody: ' Text\n\n' };
	it('keeps the previous output without options', async () => {
		const r = await save('saveDraft', draft);
		const headers = r.raw.split('\r\n\r\n')[0].split('\r\n');
		expect(headers.map((h) => h.split(':')[0])).toEqual([
			'To',
			'Subject',
			'Message-ID',
			'Content-Transfer-Encoding',
			'Date',
			'MIME-Version',
			'Content-Type',
		]);
		expect(r.parsed.text).toBe(' Text\n\n');
		expect(Object.keys(r.json)).toEqual(['appended', 'mailbox', 'draft', 'result', 'uid']);
		expect(r.client.fetchOne).not.toHaveBeenCalled();
	});
	it('saves sender, Cc, Bcc and attachments', async () => {
		const r = await save(
			'saveDraft',
			{
				...draft,
				draftOptions: {
					from: 'Ich <me@example.org>',
					cc: 'ben@example.org, cleo@example.org',
					bcc: 'dora@example.org',
					attachments: 'data, note,data',
				},
			},
			{},
			{},
			files,
		);
		expect(r.list('from')).toEqual(['me@example.org']);
		expect(r.list('cc')).toEqual(['ben@example.org', 'cleo@example.org']);
		expect(r.list('bcc')).toEqual(['dora@example.org']);
		expect(
			r.parsed.attachments.map((a) => [a.filename, a.contentType, a.content.toString()]),
		).toEqual([
			['Angebot grün.pdf', 'application/pdf', '%PDF-'],
			['note', 'text/plain', 'x'],
		]);
	});
	it('keeps the copies of a new draft as they were typed', async () => {
		const cc = 'Team: ben@example.org, cleo@example.org;, ben@example.org';
		const r = await save('saveDraft', { ...draft, draftOptions: { cc, bcc: ' ' } });
		expect(r.raw).toContain('Cc: Team:ben@example.org, cleo@example.org;, ben@example.org');
		expect(r.raw).not.toContain('Bcc:');
		expect(r.json).not.toHaveProperty('cc');
	});
	it('refuses attachments above the limit, unknown fields and header injection', async () => {
		const attach = (attachments: string, data = files) =>
			save('saveDraft', { ...draft, draftOptions: { attachments } }, {}, { maxMB: 1 }, data);
		await expect(attach('other')).rejects.toThrow('No binary field');
		const big = { ...files, data: { ...files.data, data: Buffer.alloc(1024 * 1024 + 1) } };
		await expect(attach('data', big)).rejects.toThrow('size limit');
		const r = await save('saveDraft', {
			...draft,
			draftSubject: 'Hi\r\nBcc: evil@example.org',
			draftOptions: { from: 'me@example.org\r\nX-Evil: 1' },
		});
		expect(r.list('bcc')).toEqual([]);
		expect(r.raw.split('\r\n\r\n')[0]).not.toMatch(/^(?:Bcc|X-Evil):/m);
	});
});
