import { ICAL } from '../../vendor';

type Component = InstanceType<typeof ICAL.Component>;
type Recur = InstanceType<typeof ICAL.Recur>;
type Time = InstanceType<typeof ICAL.Time>;
type Zone = InstanceType<typeof ICAL.Timezone>;

/** Difference to UTC at a moment, in milliseconds. */
function offsetAt(moment: number, timeZone: string): number {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone,
		hourCycle: 'h23',
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: 'numeric',
		second: 'numeric',
	}).formatToParts(moment);
	const [year, month, day, hour, minute, second] = (
		['year', 'month', 'day', 'hour', 'minute', 'second'] as const
	).map((type) => Number(parts.find((part) => part.type === type)?.value));
	return Date.UTC(year, month - 1, day, hour, minute, second) - moment;
}

/** Offset of a local time in a zone that this system knows, such as Europe/Berlin. */
function knownOffset(local: number, timeZone: string): number | undefined {
	const day = 24 * 60 * 60 * 1000;
	try {
		const before = offsetAt(local - day, timeZone);
		const after = offsetAt(local + day, timeZone);
		// A time that occurs twice means the first one. One that is skipped keeps the old offset.
		return offsetAt(local - before, timeZone) !== before &&
			offsetAt(local - after, timeZone) === after
			? after
			: before;
	} catch {
		return undefined;
	}
}

/** Whether a rule for the start of summer or winter time only names a few days per year. */
function isSimple(rule: Recur): boolean {
	const { BYMONTH, BYDAY, BYMONTHDAY, ...others } = rule.parts;
	const [months, weekdays, days] = [BYMONTH, BYDAY, BYMONTHDAY].map((x) => [x ?? []].flat().length);
	return (
		rule.freq === 'YEARLY' &&
		!Object.keys(others).length &&
		months <= 1 &&
		weekdays <= 1 &&
		days <= 7 &&
		(months > 0 || weekdays + days === 0)
	);
}

/**
 * The time zone as described inside the invitation. Outlook needs it for names such as
 * "W. Europe Standard Time". Unusual descriptions are ignored, because they could take hours.
 */
function describedZone(root: Component, tzid: string): Zone | undefined {
	const component = root
		.getAllSubcomponents('vtimezone')
		.find((zone) => String(zone.getFirstPropertyValue('tzid')) === tzid);
	const changes = component?.getAllSubcomponents() ?? [];
	const rules = changes.flatMap((change) => change.getAllProperties('rrule'));
	const dates = changes.flatMap((change) => change.getAllProperties('rdate'));
	const starts = changes.map((change) => change.getFirstPropertyValue('dtstart') as Time | null);
	const usable =
		changes.length > 0 &&
		rules.length <= 10 &&
		changes.length + dates.length <= 1000 &&
		starts.every((start) => start && start.year >= 1600) &&
		rules.every((rule) => isSimple(rule.getFirstValue() as Recur));
	return component && usable ? new ICAL.Timezone({ component, tzid }) : undefined;
}

/**
 * Convert the times of one invitation to UTC. The result is unknown for whole days and for times
 * without a usable time zone.
 */
export function utcConverter(root: Component) {
	const zones = new Map<string, Zone | undefined>();
	const described = (time: Time, tzid: string) => {
		if (time.year < 1970 || time.year > 2200) return undefined;
		if (!zones.has(tzid) && zones.size < 5) {
			const zone = describedZone(root, tzid);
			// Evaluate all years at once instead of again for every later event.
			zone?.utcOffset(ICAL.Time.fromDateString('2200-01-01'));
			zones.set(tzid, zone);
		}
		const seconds = zones.get(tzid)?.utcOffset(time);
		return seconds === undefined ? undefined : seconds * 1000;
	};
	return (time?: Time | null, tzid?: string): string | undefined => {
		if (!time || time.isDate) return undefined;
		const { year, month, day, hour, minute, second } = time;
		const local = Date.UTC(year, month - 1, day, hour, minute, second);
		const offset =
			time.zone?.tzid === 'UTC' ? 0 : tzid && (knownOffset(local, tzid) ?? described(time, tzid));
		const moment = typeof offset === 'number' ? local - offset : NaN;
		return Number.isFinite(moment) ? new Date(moment).toISOString() : undefined;
	};
}
