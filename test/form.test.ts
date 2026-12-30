import { describe, expect, it } from 'vitest';
import { NodeHelpers, type INodeParameters, type INodeProperties } from 'n8n-workflow';
import { Imap } from '../nodes/Imap/Imap.node';
import { ImapTrigger } from '../nodes/Imap/ImapTrigger.node';
import { bulkOps, changeOps, emailOps } from '../nodes/Imap/helpers/email';

const { description: action } = new Imap();
const { description: trigger } = new ImapTrigger();
type Form = typeof action;
const asTool: Form = { ...action, name: 'n8n-nodes-imap-agent.imapTool' };

/** The fields that n8n shows for these settings, and the settings of a collection. */
function shown(form: Form, settings: INodeParameters, typeVersion: number) {
	const load = (fields: INodeProperties[], values: INodeParameters) =>
		NodeHelpers.getNodeParameters(fields, values, true, false, { typeVersion }, form)!;
	const values = load(form.properties, settings);
	const fields = form.properties.filter((field) =>
		NodeHelpers.displayParameter(values, field, { typeVersion }, form),
	);
	const options = (fields.find(({ name }) => name === 'options')?.options ??
		[]) as INodeProperties[];
	const available = options.filter((field) =>
		NodeHelpers.displayParameter(
			(settings.options ?? {}) as INodeParameters,
			field,
			{ typeVersion },
			form,
			values,
		),
	);
	return { fields, values, options: available.map(({ name }) => name) };
}
const resourceOf = (operation: string) =>
	action.properties.find(
		({ name, options, displayOptions }) =>
			name === 'operation' &&
			!displayOptions?.show?.resource?.includes('mailbox') &&
			options?.some((x) => 'value' in x && x.value === operation),
	)!.displayOptions!.show!.resource![0] as string;

describe('the form of version 4', () => {
	const given = [...emailOps, ...bulkOps];
	it.each(given)('takes the email for %s from the previous step by default', (operation) => {
		const settings = { resource: resourceOf(operation), operation };
		const { fields, values } = shown(action, settings, 4);
		const names = fields.map(({ name }) => name);
		expect(values.emailSource).toBe('previous');
		expect(names).toContain('inputEmail');
		for (const name of ['mailbox', 'uid', 'uids', 'uidValidity']) expect(names).not.toContain(name);
		expect(new Set(names).size).toBe(names.length);
	});
	it.each(given)('has no default that could hide a missing detail of %s', (operation) => {
		const settings = { resource: resourceOf(operation), operation };
		const byHand = shown(action, { ...settings, emailSource: 'manual' }, 4);
		// The agent sees the same fields, but no choice that makes no sense for it.
		const tool = shown(asTool, settings, 4);
		expect(tool.fields.map(({ name }) => name)).toEqual(
			byHand.fields.map(({ name }) => name).filter((name) => name !== 'emailSource'),
		);
		for (const { fields } of [byHand, tool]) {
			const uid = bulkOps.includes(operation) ? 'uids' : 'uid';
			const three = fields.filter(({ name }) => ['mailbox', uid, 'uidValidity'].includes(name));
			expect(three.map((field) => field.default)).toEqual(['', '', '']);
			expect(three.map(({ required }) => !!required)).toEqual([
				true,
				true,
				[...changeOps, 'replyDraft'].includes(operation),
			]);
		}
	});
	it('still starts searching in the inbox', () => {
		for (const operation of ['search', 'getLatest', 'count', 'append'])
			expect(shown(action, { resource: 'email', operation }, 4).values).toMatchObject({
				mailbox: 'INBOX',
			});
	});
	it('shows the output next to the operation instead of in the options', () => {
		for (const [operation, output] of [
			['search', 'preview'],
			['getLatest', 'preview'],
			['getThread', 'preview'],
			['get', 'text'],
		]) {
			const { values, options } = shown(action, { resource: 'email', operation }, 4);
			expect(values.output).toBe(output);
			for (const name of ['format', 'includeBody', 'includeAttachments'])
				expect(options).not.toContain(name);
		}
	});
});

describe('options without any effect', () => {
	const text = ['maxTextLength', 'stripQuotes', 'stripSignature', 'textLinks'];
	const always = ['includeSenderCheck', 'includeUnsubscribe', 'senderCheckServer'];
	const effective: Array<[string, string, string[]]> = [
		['compact', 'preview', text],
		['metadata', 'details', ['includeHeaders']],
		['standard', 'text', [...text, 'embedImages', 'includeHeaders', 'stripHtml']],
		['full', 'full', [...text, 'embedImages', 'stripHtml']],
		['raw', 'raw', []],
	];
	it.each(effective)('are not offered with %s', (format, output, expected) => {
		const settings = { resource: 'email', operation: 'get' };
		const current = shown(action, { ...settings, output }, 4);
		expect(current.options.sort()).toEqual([...expected, ...always, 'markAsRead'].sort());
		for (const version of [1, 2, 3]) {
			const older = shown(action, { ...settings, options: { format } }, version);
			const more = format === 'standard' ? ['includeAttachments'] : [];
			expect(older.options.sort()).toEqual(
				[...expected, ...always, ...more, 'format', 'markAsRead'].sort(),
			);
		}
	});
	it('stay visible while the format comes from an expression', () => {
		const settings = { resource: 'email', operation: 'get' };
		const older = shown(action, { ...settings, options: { format: '={{ $json.f }}' } }, 3);
		const current = shown(action, { ...settings, output: '={{ $json.f }}' }, 4);
		for (const { options } of [older, current])
			expect(options).toEqual(expect.arrayContaining(['includeHeaders', 'stripHtml']));
	});
	it('are not offered by the trigger', () => {
		const options = (event: string, set = {}) => shown(trigger, { event, options: set }, 3).options;
		for (const event of ['deleted', 'flags'])
			expect(options(event)).toEqual(['separateExecutions']);
		for (const event of ['new', 'unread', 'changed']) {
			expect(options(event)).toEqual(expect.arrayContaining(['includeBody', 'includeHeaders']));
			expect(options(event)).not.toContain('textLinks');
			expect(options(event, { includeBody: true })).toContain('textLinks');
			expect(options(event)).not.toContain('ignoreEmbedded');
		}
		expect(options('attachment')).toContain('ignoreEmbedded');
	});
});
