import type { MessageAddressObject } from 'imapflow';
import { names } from './policy';

type Field = 'from' | 'to' | 'subject';
/** Every field must match. One of its values is enough. */
export type MessageFilter = Partial<Record<Field, string[]>>;
export type Headers = {
	from?: MessageAddressObject[];
	to?: MessageAddressObject[];
	cc?: MessageAddressObject[];
	subject?: string;
};

// Some senders compose umlauts from a letter and a separate accent.
const plain = (text: string) => text.normalize('NFC').toLowerCase();
const addresses = (list: MessageAddressObject[] = []) =>
	list.map((a) => [a.name, a.address].join(' ')).join(' ');

/** Compare with parts of the decoded headers, regardless of case. */
export function matches(message: Headers, filter: MessageFilter): boolean {
	const includes = (text: string, values?: string[]) =>
		!values?.length || values.some((value) => plain(text).includes(plain(value)));
	return (
		includes(message.subject ?? '', filter.subject) &&
		includes(addresses(message.from), filter.from) &&
		includes(addresses([...(message.to ?? []), ...(message.cc ?? [])]), filter.to)
	);
}

/** Read the trigger option with one value per line. */
export function messageFilter(values: Partial<Record<Field, string>>): MessageFilter | undefined {
	const filter: MessageFilter = {
		from: names(String(values.from ?? '')),
		to: names(String(values.to ?? '')),
		subject: names(String(values.subject ?? '')),
	};
	return Object.values(filter).some((list) => list.length) ? filter : undefined;
}
