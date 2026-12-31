// Run only against the disposable loopback fixture started by this script.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { buffer } from 'node:stream/consumers';
import { Imap } from '../dist/nodes/Imap/Imap.node.js';
import { ImapTrigger } from '../dist/nodes/Imap/ImapTrigger.node.js';

const jar = process.env.GREENMAIL_JAR || 'greenmail.jar';
assert.equal(
	createHash('sha256').update(readFileSync(jar)).digest('hex'),
	'9457fdaf45ded6c87bf84a321a5ced4b4b5e72b1d03686b778df381378afc4c8',
	'Expected GreenMail standalone 2.1.3',
);
const server = spawn(
	'java',
	[
		'-Dgreenmail.setup.test.imaps',
		'-Dgreenmail.startup.timeout=60000',
		'-Dgreenmail.hostname=127.0.0.1',
		'-Dgreenmail.users=demo:demo@localhost',
		'-jar',
		jar,
	],
	{ stdio: ['ignore', 'inherit', 'inherit'] },
);
const credentials = {
	user: 'demo',
	password: 'demo',
	profile: 'full',
	host: '127.0.0.1',
	port: 3993,
	secure: true,
	tlsOptions: { rejectUnauthorized: false },
};
const node = new Imap();
const common = {
	getCredentials: async () => credentials,
	getNode: () => ({ name: 'Test', parameters: {}, typeVersion: 3 }),
	getTimezone: () => 'Europe/Berlin',
	helpers: {
		prepareBinaryData: async (data, fileName, mimeType) => ({
			data: Buffer.isBuffer(data) ? data : await buffer(data),
			fileName,
			mimeType,
		}),
	},
	logger: console,
};
async function run(operation, params = {}, resource = 'email', typeVersion = 3) {
	const rows = [params].flat().map((x) => ({ resource, operation, mailbox: 'INBOX', ...x }));
	const [items] = await node.execute.call({
		...common,
		getNode: () => ({ ...common.getNode(), typeVersion }),
		getInputData: () => rows,
		getNodeParameter: (name, i, d) => rows[i][name] ?? d,
		continueOnFail: () => false,
	});
	console.log(operation, items.length);
	return items;
}
const one = async (...args) => (await run(...args))[0];
const ics = [
	'BEGIN:VCALENDAR',
	'VERSION:2.0',
	'METHOD:REQUEST',
	'PRODID:-//Test//EN',
	'BEGIN:VEVENT',
	'UID:meeting-1',
	'ORGANIZER:mailto:demo@localhost.test',
	'DTSTAMP:20261010T100000Z',
	'SEQUENCE:2',
	'DTSTART:20270101T120000Z',
	'DTEND:20270101T130000Z',
	'SUMMARY:Planning',
	'END:VEVENT',
	'END:VCALENDAR',
	'',
].join('\r\n');
const email = (subject, extra = '') =>
	[
		'From: demo@localhost',
		'To: demo@localhost',
		'Date: Fri, 1 Jan 2027 10:00:00 +0000',
		'Subject: ' + subject,
		'Message-ID: <' + subject + '@localhost>',
		'X-Test: foo',
		'MIME-Version: 1.0',
		extra || 'Content-Type: text/plain\r\n\r\nHello',
		'',
	].join('\r\n');
const parts = [
	'Content-Type: multipart/mixed; boundary="mm"',
	'',
	'--mm',
	'Content-Type: text/plain',
	'',
	'Hello world',
	'--mm',
	'Content-Type: application/pdf; name="tiny.pdf"',
	'Content-Disposition: attachment; filename="tiny.pdf"',
	'Content-Transfer-Encoding: base64',
	'',
	'JVBERi0=',
	'--mm',
	'Content-Type: text/calendar; charset=utf-8; method=REQUEST',
	'Content-Disposition: attachment; filename="event.ics"',
	'',
	ics,
	'--mm--',
].join('\r\n');
async function waitForGreenMail() {
	// JVM startup precedes GreenMail's own timeout on a cold CI runner.
	const deadline = Date.now() + 90000;
	while (Date.now() < deadline) {
		if (server.exitCode !== null || server.signalCode !== null) {
			throw new Error('GreenMail exited before IMAPS became ready');
		}
		if (
			(await node.methods.credentialTest.testImap({ data: credentials, type: 'imapApi' }))
				.status === 'OK'
		)
			return;
		await delay(500);
	}
	throw new Error('GreenMail did not accept IMAPS logins within 90 seconds');
}
let trigger;
try {
	await waitForGreenMail();
	await one('testConnection', {}, 'mailbox');
	await run(
		'create',
		[{ mailboxName: 'Archive' }, { mailboxName: 'Drafts' }, { mailboxName: 'Trash' }],
		'mailbox',
	);
	const first = (await one('append', { rawMessage: email('first', parts) })).json.uid;
	const second = (
		await one('append', {
			rawMessage: email(
				'second',
				'In-Reply-To: <first@localhost>\r\nReferences: <first@localhost>\r\n\r\nHello',
			),
		})
	).json.uid;
	assert.ok(first && second);
	const res = await run('search', [
		{ options: { includeHeaders: true } },
		{ searchFilters: { mimeType: 'application/pdf' }, options: { limit: 1 } },
	]);
	assert.deepEqual(
		res.map((i) => i.pairedItem.item),
		[0, 0, 1],
	);
	assert.equal(res[0].json.headers['x-test'], 'foo');
	assert.deepEqual(
		res.map((i) => i.json.uid),
		[second, first, first],
	);
	assert.equal((await one('getLatest')).json.uid, second);
	assert.equal((await one('count', { searchFilters: { filename: 'tiny' } })).json.count, 1);
	const compact = (
		await one('get', { uid: first, options: { format: 'compact', markAsRead: true } })
	).json;
	assert.equal(compact.unread, false);
	assert.equal(compact.preview, 'Hello world');
	assert.equal(
		(await one('get', { uid: second, options: { format: 'compact' } })).json.preview,
		'Hello',
	);
	assert.equal((await one('listAttachments', { uid: first }, 'download')).json.attachmentCount, 2);
	const file = await one(
		'downloadAttachments',
		{ uid: first, attachmentFilter: { mimeType: 'application/pdf' } },
		'download',
	);
	assert.equal(file.binary.attachment_0.data.toString(), '%PDF-');
	assert.match(
		(await one('downloadEml', { uid: second }, 'download')).binary.data.data.toString(),
		/Subject: second/,
	);
	assert.equal(
		(await one('meetingDetails', { uid: first }, 'calendar')).json.eventUid,
		'meeting-1',
	);
	assert.equal(
		(await one('detectUpdate', { uid: first, knownSequence: 1 }, 'calendar')).json.detected,
		true,
	);
	assert.match(
		(await one('extractIcs', { uid: first }, 'calendar')).binary.data.data.toString(),
		/BEGIN:VEVENT/,
	);
	assert.equal((await run('getThread', { uid: second })).length, 2);
	const legacyFile = await one(
		'downloadAttachments',
		{ uid: first, attachmentFilter: { mimeType: 'APPLICATION/*', maxSizeMB: 1 } },
		'download',
		1,
	);
	assert.equal(legacyFile.binary.attachment_0.data.toString(), '%PDF-');
	assert.equal(legacyFile.json.attachments[0].size, 5);
	const sequence = first + ':' + second;
	const mark = await one('markRead', { uids: sequence }, 'email', 1);
	assert.equal(mark.json.uids, sequence);
	assert.equal(mark.json.requestedCount, 2);
	assert.equal(mark.json.added, true);
	assert.deepEqual(Object.keys(mark.json.flagsByUid), [String(first), String(second)]);
	const oldState = { uidValidity: Number(res[0].json.uidValidity), lastUidNext: first };
	const oldItems = [];
	const legacy = (mode) =>
		new ImapTrigger().trigger.call({
			...common,
			getNode: () => ({ ...common.getNode(), typeVersion: 1 }),
			getMode: () => mode,
			getWorkflowStaticData: () => oldState,
			getNodeParameter: (k, d) =>
				({
					mailbox: 'INBOX',
					events: ['newMessage', 'flagsChanged'],
					mode: 'auto',
					triggerFilters: { subject: 'FIRST', to: 'demo' },
					fetchOptions: { includeAttachments: true, includeHeaders: true, includeBody: true },
				})[k] ?? d,
			emit: ([rows]) => oldItems.push(...rows),
		});
	const sample = await legacy('manual');
	await sample.manualTriggerFunction();
	assert.equal(oldItems.length, 1);
	assert.equal(oldItems.pop().json.uid, first);
	assert.equal(oldState.lastUidNext, first);
	trigger = await legacy('trigger');
	assert.equal(oldItems.length, 1);
	const message = oldItems.pop();
	assert.equal(message.json.event, 'newMessage');
	assert.equal(message.json.uid, first);
	assert.equal(message.json.headers['x-test'], 'foo');
	assert.equal(message.binary.attachment_0.data.toString(), '%PDF-');
	await trigger.closeFunction();
	trigger = await legacy('trigger');
	assert.equal(oldItems.length, 0);
	await trigger.closeFunction();
	trigger = undefined;
	console.log('0.4.0 trigger resume, filters, attachments and UID range passed');
	await run('bulkMarkRead', { uids: [first, second].join(',') });
	await run('markUnread', { uid: first });
	await run('flag', { uid: first, flag: '\\Flagged' });
	await run('unflag', { uid: first, flag: '\\Flagged' });
	await run('saveDraft', {
		draftTo: 'user@example.org',
		draftSubject: 'Hi',
		draftBody: 'Hi',
		targetFolder: 'Drafts',
	});
	assert.equal((await one('count', { options: { otherFolders: 'Drafts' } })).json.count, 3);
	const answered = await one('replyDraft', {
		uid: first,
		draftBody: 'Grüße',
		targetFolder: 'Drafts',
		draftOptions: { bcc: 'hidden@example.org' },
	});
	const original = (await one('get', { uid: first })).json;
	assert.equal(answered.json.inReplyTo, original.messageId);
	const reply = await one('get', {
		uid: answered.json.uid ?? (await one('getLatest', { mailbox: 'Drafts' })).json.uid,
		mailbox: 'Drafts',
		options: { includeHeaders: true },
	});
	assert.equal(reply.json.subject, 'Re: ' + original.subject);
	assert.deepEqual(
		reply.json.to.map((x) => x.address),
		original.from.map((x) => x.address),
	);
	assert.equal(reply.json.headers['in-reply-to'], original.messageId);
	assert.ok(reply.json.flags.includes('\\Draft'));
	assert.equal(reply.json.bcc[0].address, 'hidden@example.org');
	assert.match(reply.json.textPlain, /^Grüße\n\n2027-01-01 \d\d:00, demo@localhost:\n> Hello/);
	console.log('Reply draft passed');

	// What differs in version 3, on top of the checks that both versions share.
	const both = [
		'Content-Type: multipart/mixed; boundary="mm"',
		'',
		'--mm',
		'Content-Type: multipart/related; boundary="rr"',
		'',
		'--rr',
		'Content-Type: text/html; charset=utf-8',
		'',
		'<p>Grüße</p><img src="cid:logo">',
		'--rr',
		'Content-Type: image/png; name="logo.png"',
		'Content-Disposition: inline; filename="logo.png"',
		'Content-ID: <logo>',
		'Content-Transfer-Encoding: base64',
		'',
		'iVBORw0KGgo=',
		'--rr--',
		'--mm',
		'Content-Type: application/pdf; name="offer.pdf"',
		'Content-Disposition: attachment; filename="offer.pdf"',
		'Content-Transfer-Encoding: base64',
		'',
		'JVBERi0=',
		'--mm--',
	].join('\r\n');
	const offer = (await one('append', { rawMessage: email('Offer', both) })).json.uid;
	for (const typeVersion of [2, 3]) {
		const current = typeVersion === 3;
		const get = (options) => one('get', { uid: offer, options }, 'email', typeVersion);
		const { json } = await get({ includeHeaders: true });
		assert.match(json.textPlain, /^Grüße/);
		assert.match(json.textHtml, current ? /src="cid:logo"/ : /src="data:image\/png;base64,/);
		assert.equal(/^demo@localhost$/.test(json.headers.from), current);
		assert.deepEqual(
			json.attachments.map(({ part, embedded = false }) => [part, embedded]),
			[
				['1.2', true],
				['2', false],
			],
		);
		assert.match((await get({ format: 'compact' })).json.preview, /^Grüße/);
	}
	const byNumber = { uid: offer, attachmentFilter: { part: '2' } };
	const selected = await one('downloadAttachments', byNumber, 'download');
	assert.deepEqual(
		selected.json.attachments.map((x) => x.filename),
		['offer.pdf'],
	);
	assert.equal(selected.binary.attachment_0.data.toString(), '%PDF-');
	await run('create', { mailboxName: 'Sent' }, 'mailbox');
	const own = 'In-Reply-To: <Offer@localhost>\r\nReferences: <Offer@localhost>\r\n\r\nThanks';
	await one('append', { rawMessage: email('Own', own), mailbox: 'Sent' });
	const conversation = async (typeVersion) =>
		(await run('getThread', { uid: offer }, 'email', typeVersion)).map((x) => x.json.subject);
	assert.deepEqual((await conversation(3)).sort(), ['Offer', 'Own']);
	assert.deepEqual(await conversation(2), ['Offer']);
	await assert.rejects(() => run('search', { mailbox: 'Missing' }), /Folder not found: "Missing"/);
	await one('trash', { uid: offer, targetFolder: 'Trash' });
	console.log('Version 3 passed');

	const newsletter = (
		await one('append', {
			rawMessage:
				'Authentication-Results: mx.example; dkim=pass;\r\n\tdmarc=fail (x; dmarc=pass)\r\n' +
				'Received: from a by mx.example\r\nAuthentication-Results: mx.example; spf=pass\r\n' +
				'List-Unsubscribe: <mailto:u@news.example>,\r\n <https://news.example/u>\r\n' +
				email('Newsletter'),
		})
	).json.uid;
	const newsletterUid =
		newsletter ?? (await one('search', { searchFilters: { subject: 'Newsletter' } })).json.uid;
	const info = { includeSenderCheck: true, includeUnsubscribe: true };
	for (const format of ['standard', 'compact', 'metadata']) {
		const { json } = await one('search', {
			searchFilters: { subject: 'Newsletter' },
			options: { format, ...info },
		});
		assert.deepEqual(json.senderCheck, {
			server: 'mx.example',
			spf: null,
			dkim: 'pass',
			dmarc: 'fail',
		});
		assert.deepEqual(json.unsubscribe, {
			url: 'https://news.example/u',
			mailto: 'mailto:u@news.example',
			oneClick: false,
		});
	}
	const filed = await one('move', {
		uid: newsletterUid,
		targetFolder: 'Newsletter neu',
		createFolder: true,
	});
	assert.equal(filed.json.folderCreated, true);
	assert.equal((await one('count', { mailbox: 'Newsletter neu' })).json.count, 1);
	console.log('Sender check, unsubscribe link and folder creation passed');
	const copied = await one('copy', { uid: first, targetFolder: 'Archive' });
	assert.equal(copied.json.copied, true);
	const moved = await one('trash', { uid: second, targetFolder: 'Trash' });
	assert.equal(moved.json.moved, true);
	const trashUid = (await one('getLatest', { mailbox: 'Trash' })).json.uid;
	await one('restore', { uid: trashUid, mailbox: 'Trash', targetFolder: 'INBOX' });
	const all = await run('search');
	await one('bulkMove', { uids: all.map((m) => m.json.uid).join(','), targetFolder: 'Archive' });
	assert.equal((await one('count')).json.count, 0);
	const last = (await one('getLatest', { mailbox: 'Archive' })).json.uid;
	await assert.rejects(() => run('delete', { uid: last, mailbox: 'Archive' }), /confirmation/i);
	await one('delete', { uid: last, mailbox: 'Archive', confirmDelete: true });
	await assert.rejects(
		() => run('delete', { uid: last, mailbox: 'Archive', confirmDelete: true }),
		/exist/,
	);

	// Version 4 takes mailbox, UID and UIDVALIDITY together from the input.
	const items4 = async (operation, inputs, params = {}, data = {}) => {
		const [items] = await node.execute.call({
			...common,
			getCredentials: async () => ({ ...credentials, ...data }),
			getNode: () => ({ ...common.getNode(), typeVersion: 4 }),
			getInputData: () => inputs.map((json) => ({ json })),
			getNodeParameter: (name, i, d) => {
				const value = { resource: 'email', operation, ...params }[name];
				return (typeof value === 'function' ? value(inputs[i]) : value) ?? d;
			},
			continueOnFail: () => false,
		});
		return items;
	};
	const step = async (...args) => (await items4(...args)).map(({ json }) => json);
	const inFolder = (mailbox) => step('search', [{}], { mailbox });
	const subjects = async (mailbox) => (await inFolder(mailbox)).map((x) => x.subject).sort();
	await run('create', [{ mailboxName: 'Twin A' }, { mailboxName: 'Twin B' }], 'mailbox');
	for (const mailbox of ['Twin A', 'Twin B'])
		for (const n of [1, 2]) await one('append', { mailbox, rawMessage: email(`${mailbox} ${n}`) });
	const [a2, a1] = await inFolder('Twin A');
	const [b2, b1] = await inFolder('Twin B');
	assert.deepEqual([a1.uid, a2.uid], [b1.uid, b2.uid]);
	console.log('UIDVALIDITY of two folders:', a1.uidValidity, b1.uidValidity);
	const wrongFolder = {
		emailSource: 'manual',
		mailbox: 'Twin B',
		uid: a1.uid,
		uidValidity: a1.uidValidity,
	};
	for (const [operation, params] of [
		['move', { targetFolder: 'Trash' }],
		['copy', { targetFolder: 'Trash' }],
		['archive', { targetFolder: 'Trash' }],
		['trash', { targetFolder: 'Trash' }],
		['delete', { confirmDelete: true }],
		['flag', { flag: '\\Flagged' }],
		['markRead', {}],
		['replyDraft', { targetFolder: 'Drafts' }],
		['bulkMove', { targetFolder: 'Trash', uids: a1.uid }],
		['bulkMarkRead', { uids: a1.uid }],
	]) {
		const { uidValidity, ...incomplete } = a1;
		await assert.rejects(() => step(operation, [a2, incomplete], params), /Missing: uidValidity/);
		await assert.rejects(
			() => step(operation, [a1], { ...wrongFolder, ...params }),
			/but the mailbox is "Twin B"/,
		);
		// Another account can have the same folder with the same numbers.
		const elsewhere = [{ ...a1, messageId: '<other@example.org>' }];
		const byHand = { ...wrongFolder, mailbox: a1.mailbox };
		for (const choice of [{}, byHand, { ...byHand, messageId: '<>' }])
			await assert.rejects(
				() => step(operation, elsewhere, { ...choice, ...params }),
				/another email than the chosen one|Message-ID is empty/,
			);
	}
	const [flagged] = await step('flag', [a1], { flag: '\\Flagged' });
	assert.ok(flagged.flags.includes('\\Flagged'));
	const moved4 = await step('bulkMove', [b2, a1], { targetFolder: 'Archive' });
	assert.deepEqual(await subjects('Twin A'), ['Twin A 2']);
	assert.deepEqual(await subjects('Twin B'), ['Twin B 1']);
	if (moved4.every((x) => x.uid)) {
		const read4 = await step('bulkMarkRead', moved4);
		assert.ok(read4.every((x) => x.mailbox === 'Archive' && x.flags.includes('\\Seen')));
		await step('delete', read4, { confirmDelete: true });
		assert.ok(!(await subjects('Archive')).some((x) => x.startsWith('Twin')));
	}
	for (const [output, field] of [
		['preview', 'preview'],
		['details', 'size'],
		['text', 'textPlain'],
		['full', 'headers'],
	])
		assert.ok((await step('get', [a2], { output }))[0][field], output);
	console.log('Version 4 passed');

	// Several input items are checked together before the first of them changes anything.
	await run('create', [{ mailboxName: 'Many' }, { mailboxName: 'Done' }], 'mailbox');
	for (const n of [1, 2, 3])
		await one('append', { mailbox: 'Many', rawMessage: email('Many ' + n) });
	const [m3, m2, m1] = await inFolder('Many');
	const byItem = { targetFolder: ({ to }) => to };
	const manual = { emailSource: 'manual', mailbox: 'Many', uidValidity: m1.uidValidity };
	const byList = { ...manual, uids: ({ list }) => list, targetFolder: 'Done' };
	for (const [operation, inputs, params, data, pattern] of [
		[
			'bulkMove',
			[m1, m1].map((x, i) => ({ ...x, to: ['Done', 'Trash'][i] })),
			byItem,
			{},
			/two targets/,
		],
		['bulkMove', [m1, m2].map((x, i) => ({ ...x, to: ['Done', 'Gone'][i] })), byItem, {}, /"Gone"/],
		['bulkMarkRead', [m1, { ...m2, messageId: '<other@example.org>' }], {}, {}, /another email/],
		['bulkMarkRead', [m1, { ...m2, uid: 999 }], {}, {}, /No message with UID 999/],
		[
			'bulkMove',
			[{ list: m1.uid }, { list: `${m2.uid},${m3.uid}` }],
			byList,
			{ maxResults: 1 },
			/Too many/,
		],
	])
		await assert.rejects(
			() => step(operation, inputs, params, data),
			(error) => {
				assert.match(error.message, pattern);
				assert.equal(error.context.itemIndex, 1, error.message);
				return true;
			},
		);
	assert.deepEqual(await subjects('Many'), ['Many 1', 'Many 2', 'Many 3']);
	await assert.rejects(
		() => step('move', [m1, { ...m2, uid: 999 }], { targetFolder: 'Done' }),
		/UID 999.* 1 of 2 emails were already changed\.$/,
	);
	const same = await items4('bulkMove', [m2, m2], { targetFolder: 'Done' });
	assert.deepEqual(
		same.map(({ json, pairedItem }) => [json.mailbox, json.messageId, pairedItem.item]),
		[0, 1].map((i) => ['Done', m2.messageId, i]),
	);
	assert.deepEqual(await subjects('Done'), ['Many 1', 'Many 2']);
	// The server knows the Message-ID, even if neither the input nor the fields have it.
	const { messageId, ...input3 } = m3;
	const flag3 = { ...manual, uid: m3.uid, flag: '\\Flagged' };
	assert.equal((await step('flag', [input3], flag3))[0].messageId, messageId);

	// Empty brackets are an ID, but a missing header is none.
	const withId = (subject, id) =>
		email(subject).replace(/Message-ID: .*\r\n/, id === undefined ? '' : `Message-ID: ${id}\r\n`);
	await one('append', { mailbox: 'Many', rawMessage: withId('Brackets', '<>') });
	await one('append', { mailbox: 'Many', rawMessage: withId('Nothing') });
	const [nothing, brackets] = await inFolder('Many');
	assert.deepEqual([nothing.messageId, brackets.messageId], [undefined, '<>']);
	await assert.rejects(() => step('markRead', [{ ...nothing, messageId: '<>' }]), /another email/);
	for (const input of [nothing, brackets]) await step('markRead', [input]);

	// A reply draft has exactly the recipients that the output names.
	const cc = 'Eva <eva@example.org>, eva@example.org, tom@example.org';
	const [copies] = await step('replyDraft', [m3], {
		draftBody: 'Hi',
		targetFolder: 'Drafts',
		draftOptions: { cc },
	});
	const [draft] = await step('getLatest', [{}], { mailbox: 'Drafts', output: 'details' });
	for (const { cc: list } of [copies, draft])
		assert.deepEqual(
			list.map((x) => x.address),
			['eva@example.org', 'tom@example.org'],
		);
	console.log('Several input items, Message-IDs and copies passed');

	// Files without a name count as well, but keep the numbers of all others.
	const nameless = (disposition, more = []) =>
		[
			'Content-Type: multipart/mixed; boundary="n"',
			'',
			'--n',
			'Content-Type: multipart/related; boundary="r"',
			'',
			'--r',
			'Content-Type: text/html',
			'',
			'<p>Hi</p><img src="cid:logo">',
			'--r',
			'Content-Type: image/png',
			'Content-ID: <logo>',
			'Content-Transfer-Encoding: base64',
			'',
			'iVBORw0KGgo=',
			'--r--',
			...(disposition === undefined
				? []
				: [
						'--n',
						'Content-Type: application/pdf',
						...(disposition ? ['Content-Disposition: ' + disposition] : []),
						'Content-Transfer-Encoding: base64',
						'',
						'JVBERi0=',
					]),
			...more,
			'--n--',
		].join('\r\n');
	const attached = parts.split('\r\n--mm\r\n')[2].split('\r\n');
	await run('create', { mailboxName: 'Files' }, 'mailbox');
	const fileState = {};
	const watchFiles = async (typeVersion = 3) => {
		const found = [];
		const { closeFunction } = await new ImapTrigger().trigger.call({
			...common,
			getNode: () => ({ ...common.getNode(), typeVersion }),
			getMode: () => 'trigger',
			getWorkflowStaticData: () => (fileState[typeVersion] ??= {}),
			getNodeParameter: (k, d) =>
				({ mode: 'poll', mailboxes: 'Files', event: 'attachment', interval: 5 })[k] ?? d,
			emit: ([rows]) => found.push(...rows.map((r) => r.json.subject)),
		});
		await closeFunction();
		return found.sort();
	};
	for (const version of [2, 3]) assert.deepEqual(await watchFiles(version), []);
	for (const [subject, body] of [
		['Logo', nameless()],
		['Plain', nameless('')],
		['Inline', nameless('inline')],
		['Both', nameless('', ['--n', ...attached])],
	])
		await one('append', { mailbox: 'Files', rawMessage: email(subject, body) });
	const withFiles = ['Both', 'Inline', 'Plain'];
	for (const version of [2, 3]) {
		assert.deepEqual(await watchFiles(version), withFiles);
		const hits = await run(
			'search',
			{ mailbox: 'Files', searchFilters: { mimeType: 'application/pdf' } },
			'email',
			version,
		);
		assert.deepEqual(hits.map((x) => x.json.subject).sort(), withFiles);
		const { uid } = hits.find((x) => x.json.subject === 'Both').json;
		const both = await one('downloadAttachments', { mailbox: 'Files', uid }, 'download', version);
		assert.deepEqual(
			both.json.attachments.map((x) => [x.part, x.filename, x.binaryKey]),
			[
				['3', 'tiny.pdf', 'attachment_0'],
				['2', '', 'attachment_1'],
			],
		);
	}
	for (const message of await step('search', [{}], { mailbox: 'Files', output: 'full' }))
		for (const { part, contentType } of message.attachments) {
			const [file] = await items4('downloadAttachments', [message], {
				resource: 'download',
				attachmentFilter: { part },
			});
			assert.match(
				file.binary.attachment_0.data.toString('latin1'),
				contentType === 'image/png' ? /^.PNG/ : /^%PDF-$/,
			);
		}
	console.log('Files without a name passed');

	const emitted = [];
	const state = {};
	const start = async (mode) =>
		new ImapTrigger().trigger.call({
			...common,
			getMode: () => 'trigger',
			getWorkflowStaticData: () => state,
			getNodeParameter: (k, d) => ({ mode, mailboxes: 'INBOX\nArchive', interval: 5 })[k] ?? d,
			emit: ([rows]) => emitted.push(...rows),
		});
	for (const mode of ['idle', 'poll']) {
		trigger = await start(mode);
		const uid = (await one('append', { rawMessage: email(mode) })).json.uid;
		for (let k = 0; k < 200 && !emitted.length; k++) await delay(100);
		assert.deepEqual(
			emitted.splice(0).map((e) => [e.json.mailbox, e.json.uid]),
			[['INBOX', uid]],
		);
		await trigger.closeFunction();
		trigger = undefined;
	}
	// The inbox is the same folder in any spelling, so nothing is skipped after a new one.
	const inboxState = {};
	const inbox = async (mailboxes) => {
		const found = [];
		const { closeFunction } = await new ImapTrigger().trigger.call({
			...common,
			getMode: () => 'trigger',
			getWorkflowStaticData: () => inboxState,
			getNodeParameter: (k, d) => ({ mode: 'poll', mailboxes, interval: 5 })[k] ?? d,
			emit: ([rows]) => found.push(...rows.map((r) => r.json.subject)),
		});
		await closeFunction();
		return found;
	};
	assert.deepEqual(await inbox('Inbox'), []);
	for (const mailboxes of ['INBOX', 'inbox']) {
		await one('append', { rawMessage: email('Before ' + mailboxes) });
		assert.deepEqual(await inbox(mailboxes), ['Before ' + mailboxes]);
		assert.equal(Object.keys(inboxState).length, 1);
	}
	// Content, link removal and separate executions of the version 2 trigger.
	const runs = [];
	const contentState = {};
	const withContent = () =>
		new ImapTrigger().trigger.call({
			...common,
			getNode: () => ({ ...common.getNode(), typeVersion: 2 }),
			getMode: () => 'trigger',
			getWorkflowStaticData: () => contentState,
			getNodeParameter: (k, d) =>
				({
					event: 'unread',
					interval: 5,
					options: {
						includeBody: true,
						includeHeaders: true,
						textLinks: 'none',
						separateExecutions: true,
					},
				})[k] ?? d,
			emit: ([rows]) => runs.push(rows.map((r) => r.json)),
		});
	trigger = await withContent();
	await trigger.closeFunction();
	const picture =
		'Content-Type: text/html; charset=utf-8\r\n\r\n' +
		'<img src="https://i.example/p.gif"><table><tr><td>Code</td><td>1234</td></tr></table>' +
		'<a href="https://t.example/x">Öffnen</a>';
	const arrivals = [];
	for (const [subject, extra] of [['Plain'], ['Html', picture]])
		arrivals.push((await one('append', { rawMessage: email(subject, extra) })).json.uid);
	trigger = await withContent();
	assert.deepEqual(
		runs.map((r) => r.map((j) => j.uid)),
		arrivals.map((uid) => [uid]),
	);
	assert.match(runs[0][0].textPlain, /^Hello/);
	assert.equal(runs[0][0].headers['x-test'], 'foo');
	assert.equal(runs[1][0].textPlain, 'Code 1234\n\nÖffnen');
	assert.match(runs[1][0].textHtml, /i\.example/);
	assert.ok(!(await one('get', { uid: arrivals[1] })).json.flags.includes('\\Seen'));
	await trigger.closeFunction();
	trigger = undefined;
	console.log('Version 2 trigger content and separate executions passed');
	const filtered = [];
	const filterState = {};
	const withFilter = () =>
		new ImapTrigger().trigger.call({
			...common,
			getNode: () => ({ ...common.getNode(), typeVersion: 2 }),
			getMode: () => 'trigger',
			getWorkflowStaticData: () => filterState,
			getNodeParameter: (k, d) =>
				({ interval: 5, filters: { from: 'nobody\nDEMO@', subject: 'grün' } })[k] ?? d,
			emit: ([rows]) => filtered.push(...rows.map((r) => r.json.subject)),
		});
	trigger = await withFilter();
	await trigger.closeFunction();
	for (const subject of ['Other', '=?utf-8?Q?Angebot_Gr=C3=BCn?=', 'Last'])
		await one('append', { rawMessage: email(subject) });
	for (let i = 0; i < 2; i++) {
		trigger = await withFilter();
		await trigger.closeFunction();
	}
	trigger = undefined;
	assert.deepEqual(filtered, ['Angebot Grün']);
	console.log('Version 2 trigger filters passed');
	// Exercise the real IMAP BODYSTRUCTURE, decoded stream and cursor across reconnects.
	const latin = Buffer.from(ics.replace('Planning', 'Prüfung Straße\r\nLOCATION:Köln'), 'latin1');
	const mime = [
		'Content-Type: multipart/mixed; boundary="m"',
		'',
		'--m',
		'Content-Type: text/plain',
		'',
		'Hi',
		'--m',
		'Content-Type: text/calendar; charset=ISO-8859-1; method=REQUEST',
		'Content-Disposition: attachment; filename="event.ics"',
		'Content-Transfer-Encoding: base64',
		'',
		latin
			.toString('base64')
			.match(/.{1,76}/g)
			.join('\r\n'),
		'--m--',
	].join('\r\n');
	const invitation = (await one('append', { rawMessage: email('Latin', mime) })).json.uid;
	const details = (await one('meetingDetails', { uid: invitation }, 'calendar')).json;
	assert.equal(details.summary, 'Prüfung Straße');
	assert.equal(details.location, 'Köln');
	assert.match(
		(await one('prepareSync', { uid: invitation }, 'calendar')).json.invitationIcs,
		/Prüfung Straße/,
	);
	assert.deepEqual(
		(await one('extractIcs', { uid: invitation }, 'calendar')).binary.data.data,
		latin,
	);

	const big = (
		await one('append', {
			rawMessage: email(
				'Large',
				'Content-Type: text/plain\r\n\r\n' + 'hello world\r\n'.repeat(90000),
			),
		})
	).json.uid;
	const small = (await one('append', { rawMessage: email('Small') })).json.uid;
	const progress = { uidValidity: Number(res[0].json.uidValidity), lastUidNext: big };
	const warnings = [];
	const resume = () =>
		new ImapTrigger().trigger.call({
			...common,
			getCredentials: async () => ({ ...credentials, maxMB: 1 }),
			getNode: () => ({ ...common.getNode(), typeVersion: 1 }),
			getMode: () => 'trigger',
			getWorkflowStaticData: () => progress,
			getNodeParameter: (name, def) =>
				({ mode: 'poll', fetchOptions: { includeBody: true } })[name] ?? def,
			logger: { warn: (message) => warnings.push(message) },
			emit: ([rows]) => emitted.push(...rows),
		});
	for (let i = 0; i < 2; i++) {
		trigger = await resume();
		await trigger.closeFunction();
		trigger = undefined;
	}
	assert.deepEqual(
		emitted.map((r) => r.json.uid),
		[big, small],
	);
	assert.equal(emitted[0].json.skipReason, 'sizeLimitExceeded');
	assert.equal(emitted[0].json.textPlain, undefined);
	assert.match(emitted[1].json.textPlain, /Hello/);
	assert.equal(warnings.length, 1);
	console.log('Legacy trigger size limit, restart and ISO-8859-1 invitations passed');
	console.log('GreenMail IMAPS integration passed');
	if (process.env.TEST_CALDAV === '1') {
		const { testCalendars } = await import('./caldav.mjs');
		await testCalendars(one, email, parts, ics);
	}
} finally {
	try {
		if (trigger) await trigger.closeFunction();
	} finally {
		server.kill();
	}
}
