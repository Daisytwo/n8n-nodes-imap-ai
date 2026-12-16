import { ICAL } from '../../vendor';

// The unit of approval is a CalDAV object, not one row per VEVENT. Detached
// exceptions share their master's UID and must travel in the same object.
export function invitations(raw: string) {
	if (Buffer.byteLength(raw) > 2 * 1024 * 1024)
		throw new Error('Invitations for CalDAV Sync are limited to 2 MiB');
	const input = new ICAL.Component(ICAL.parse(raw.replace(/^\uFEFF/, '')));
	if (input.name !== 'vcalendar') throw new Error('Expected VCALENDAR');
	const method = String(input.getFirstPropertyValue('method') || '').toUpperCase();
	if (input.getAllProperties('method').length > 1) throw new Error('Ambiguous calendar method');
	if (!['REQUEST', 'PUBLISH', 'CANCEL'].includes(method)) return [];
	const groups = new Map<string, InstanceType<typeof ICAL.Component>[]>();
	const components = input.getAllSubcomponents('vevent');
	if (components.length > 250) throw new Error('Too many calendar entries for one invitation');
	for (const event of components) {
		const uid = String(event.getFirstPropertyValue('uid') || '');
		if (!uid.trim()) throw new Error('Missing calendar event UID');
		const group = groups.get(uid) ?? [];
		group.push(event);
		groups.set(uid, group);
	}
	let outputBytes = 0;
	return [...groups].map(([eventUid, events]) => {
		const calendar = new ICAL.Component('vcalendar');
		calendar.addPropertyWithValue('version', '2.0');
		calendar.addPropertyWithValue('prodid', '-//n8n IMAP AI//Invitation//EN');
		calendar.addPropertyWithValue('method', method);
		for (const entry of [...input.getAllSubcomponents('vtimezone'), ...events]) {
			calendar.addSubcomponent(new ICAL.Component(structuredClone(entry.toJSON())));
		}
		const invitationIcs = calendar.toString() + '\r\n';
		outputBytes += Buffer.byteLength(invitationIcs);
		if (outputBytes > 2 * 1024 * 1024) throw new Error('Grouped ICS output exceeds 2 MiB');
		const main = events.find((event) => !event.hasProperty('recurrence-id')) ?? events[0];
		return {
			eventUid,
			method,
			summary: String(main.getFirstPropertyValue('summary') || ''),
			components: events.length,
			invitationIcs,
		};
	});
}
