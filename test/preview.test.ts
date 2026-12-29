import { describe, expect, it } from 'vitest';
import { Budget } from '../nodes/Imap/helpers/parts';
import { previews } from '../nodes/Imap/helpers/preview';

type Node = Record<string, any>;
const plain = (part: string, extra: Node = {}) => ({ type: 'text/plain', part, ...extra });
const html = (part: string, extra: Node = {}) => ({ type: 'text/html', part, ...extra });
const group = (type: string, ...childNodes: Node[]) => ({ type: 'multipart/' + type, childNodes });

/** A server that returns the requested parts, cut to the requested length. */
function server(bodies: Record<number, Record<string, string | Buffer>>) {
	const requests: string[] = [];
	return {
		requests,
		async *fetch(uids: number[], { bodyParts }: any) {
			requests.push(
				uids.join() + ':' + bodyParts.map((x: any) => x.key).join() + '/' + bodyParts[0].maxLength,
			);
			for (const uid of [...uids].reverse())
				if (bodies[uid])
					yield {
						uid,
						bodyParts: new Map(
							bodyParts.map(({ key, maxLength }: any) => [
								key,
								Buffer.from(bodies[uid][key] ?? '').subarray(0, maxLength),
							]),
						),
					};
		},
	};
}
const read = async (
	structure: Node,
	bodies: Record<string, string | Buffer>,
	enough?: (text: string) => boolean,
	budget = new Budget(1e7),
) => {
	const client = server({ 1: bodies });
	const messages = [{ uid: 1, bodyStructure: structure }];
	const texts = await previews(client as any, budget, messages as any, 'all', enough);
	return { text: texts.get(1), requests: client.requests, budget };
};
const beginning = 128 * 1024;

describe('choice of the text', () => {
	it('skips embedded mail and text attachments and prefers plain text', async () => {
		const structure = group(
			'mixed',
			plain('1', { disposition: 'attachment' }),
			{ type: 'message/rfc822', childNodes: [plain('2.1')] },
			group('alternative', html('3.1'), plain('3.2')),
			plain('4', { parameters: { name: 'notes.txt' } }),
		);
		const { text, requests } = await read(structure, { '3.2': 'Hallo', '3.1': '<p>HTML</p>' });
		expect(text).toBe('Hallo');
		expect(requests).toEqual(['1:3.2/10000001']);
	});
	it('falls back to HTML if the plain version is blank', async () => {
		const structure = group('alternative', plain('1'), group('related', html('2.1')));
		const { text, requests } = await read(structure, { 1: ' \r\n', '2.1': '<p>Inhalt</p>' });
		expect(text).toBe('Inhalt');
		expect(requests).toHaveLength(2);
	});
	it('joins an HTML text and a separate footer in their order', async () => {
		const file = { type: 'application/pdf', part: '2', disposition: 'attachment' };
		const structure = group('mixed', html('1'), file, plain('3'), plain('4'));
		const bodies = { 1: '<p>Hallo</p>', 3: ' ', 4: 'Liste abbestellen' };
		expect((await read(structure, bodies)).text).toBe('Hallo\nListe abbestellen');
	});
	it('has no text for messages without any', async () => {
		const { text, requests } = await read({ type: 'application/pdf', part: '1' }, {});
		expect(text).toBeUndefined();
		expect(requests).toEqual([]);
	});
	it('limits the number of parts of a hostile message', async () => {
		const many = Array.from({ length: 200 }, (_, i) => plain(String(i + 1)));
		const { requests } = await read(group('mixed', group('mixed', ...many), ...many), {});
		expect(requests).toHaveLength(1);
		expect(requests[0].split('/')[0].split(',')).toHaveLength(20);
	});
});

describe('decoding', () => {
	const decode = async (content: Buffer | string, extra: Node, type = plain) =>
		(await read(type('1', extra), { 1: content })).text;
	it('understands charsets, transfer encodings and flowed text', async () => {
		const latin1 = { parameters: { charset: 'iso-8859-1' } };
		expect(await decode(Buffer.from('Gr\u00fc\u00dfe', 'latin1'), latin1)).toBe('Grüße');
		expect(await decode('Gr=FC=DFe', { ...latin1, encoding: 'quoted-printable' })).toBe('Grüße');
		const base64 = Buffer.from('<p>Grüße</p>').toString('base64');
		expect(await decode(base64, { encoding: 'base64' }, html)).toBe('Grüße');
		const flowed = { parameters: { format: 'Flowed', delsp: 'YES' } };
		expect(await decode('Eine lange Zei \r\nle\r\n', flowed)).toBe('Eine lange Zeile');
	});
	it('reads undeclared text as UTF-8 and ignores strange parameters', async () => {
		for (const charset of ['', 'us-ascii', 'x"\r\nContent-Type: text/html', 'unknown-8bit'])
			expect(await decode('<b>Grüße', { parameters: { charset } })).toBe('<b>Grüße');
	});
});

describe('requests', () => {
	const enough = (text: string) => text.length >= 5;
	it('loads messages with the same structure at once', async () => {
		const client = server({
			1: { 1: 'eins' },
			2: { 1: 'zwei' },
			3: { '1.1': 'drei' },
			4: { 1: 'vier' },
		});
		const structures: Node[] = [plain('1'), plain('1'), group('mixed', plain('1.1')), plain('1')];
		const messages = structures.map((bodyStructure, i) => ({ uid: i + 1, bodyStructure }));
		const texts = await previews(client as any, new Budget(1e7), messages as any, 'all', enough);
		expect([...texts].sort()).toEqual([
			[1, 'eins'],
			[2, 'zwei'],
			[3, 'drei'],
			[4, 'vier'],
		]);
		expect(client.requests).toEqual([`1,2,4:1/${beginning}`, `3:1.1/${beginning}`]);
	});
	it('loads only the beginning of a long text', async () => {
		const { text, requests, budget } = await read(plain('1'), { 1: 'x'.repeat(5e6) }, enough);
		expect(text).toHaveLength(beginning);
		expect(requests).toEqual(['1:1/' + beginning]);
		expect(budget.remaining).toBe(1e7 - beginning);
	});
	it('loads the rest if the beginning has no text, for example below a long style sheet', async () => {
		const long = `<style>${'a{}'.repeat(100000)}</style><p>Endlich</p>`;
		const { text, requests } = await read(html('1'), { 1: long }, enough);
		expect(text).toBe('Endlich');
		expect(requests).toHaveLength(2);
	});
	it('checks the size limit before and after loading', async () => {
		const small = () => new Budget(1000);
		const bodies = { 1: 'x'.repeat(5000) };
		await expect(read(plain('1', { size: 5000 }), bodies, undefined, small())).rejects.toThrow(
			'size limit',
		);
		// The server reports a wrong size.
		await expect(read(plain('1', { size: 10 }), bodies, undefined, small())).rejects.toThrow(
			'size limit',
		);
	});
	it('goes on without a message that disappeared', async () => {
		const client = server({ 2: { 1: 'da' } });
		const messages = [1, 2].map((uid) => ({ uid, bodyStructure: plain('1') }));
		const texts = await previews(client as any, new Budget(1e7), messages as any, 'all', enough);
		expect([...texts].sort()).toEqual([
			[1, ''],
			[2, 'da'],
		]);
	});
});
