import { ICAL } from '../../vendor';

type Component = InstanceType<typeof ICAL.Component>;
type Duration = InstanceType<typeof ICAL.Duration>;
type Recur = InstanceType<typeof ICAL.Recur>;
type Time = InstanceType<typeof ICAL.Time>;
type EventTimes = { start?: Time; end?: Time; startUtc?: string; endUtc?: string };
/** Difference between local time and UTC at a moment. All numbers are milliseconds. */
type Offsets = (moment: number) => number;

const day = 24 * 60 * 60 * 1000;
/** The last moment that JavaScript can represent. */
const limit = 1e8 * day;

/** A time zone that this system knows, such as Europe/Berlin. */
function knownZone(timeZone: string): Offsets | undefined {
	let format: Intl.DateTimeFormat;
	try {
		format = new Intl.DateTimeFormat('en-US', {
			timeZone,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			second: 'numeric',
		});
	} catch {
		return undefined;
	}
	return (moment) => {
		const parts = format.formatToParts(moment);
		const [year, month, date, hour, minute, second] = (
			['year', 'month', 'day', 'hour', 'minute', 'second'] as const
		).map((type) => Number(parts.find((part) => part.type === type)?.value));
		return Date.UTC(year, month - 1, date, hour, minute, second) - moment;
	};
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
function describedZone(root: Component, tzid: string): Offsets | undefined {
	const component = root
		.getAllSubcomponents('vtimezone')
		.find((zone) => String(zone.getFirstPropertyValue('tzid')) === tzid);
	const parts = component?.getAllSubcomponents() ?? [];
	const rules = parts.flatMap((part) => part.getAllProperties('rrule'));
	const dates = parts.flatMap((part) => part.getAllProperties('rdate'));
	const starts = parts.map((part) => part.getFirstPropertyValue('dtstart') as Time | null);
	const usable =
		rules.length <= 10 &&
		parts.length + dates.length <= 1000 &&
		starts.every((start) => start && start.year >= 1600) &&
		rules.every((rule) => isSimple(rule.getFirstValue() as Recur));
	if (!component || !usable) return undefined;
	const zone = new ICAL.Timezone({ component, tzid });
	// This calculates all changes up to that year.
	zone.utcOffset(ICAL.Time.fromDateString('2200-01-01'));
	const changes = zone.changes
		.map(({ year, month, day: date, hour, minute, second, utcOffset, prevUtcOffset }) => ({
			moment: Date.UTC(year, month - 1, date, hour, minute, second),
			before: prevUtcOffset * 1000,
			after: utcOffset * 1000,
		}))
		.sort((a, b) => a.moment - b.moment);
	if (!changes.length) return undefined;
	return (moment) => {
		let [low, high] = [0, changes.length];
		while (low < high) {
			const middle = (low + high) >> 1;
			if (changes[middle].moment <= moment) low = middle + 1;
			else high = middle;
		}
		return low ? changes[low - 1].after : changes[0].before;
	};
}

/** Local time as a number that ignores its time zone. */
const clock = ({ year, month, day: date, hour, minute, second }: Time) =>
	Date.UTC(year, month - 1, date, hour, minute, second);

/** A time that occurs twice means the first one. One that is skipped keeps the old offset. */
function momentOf(local: number, offsets: Offsets): number {
	const before = offsets(local - day);
	const after = offsets(local + day);
	const changed = offsets(local - before) !== before && offsets(local - after) === after;
	return local - (changed ? after : before);
}

/** A time of the same kind as another one, or nothing if it is too far away. */
function timeAt(local: number, { isDate, zone }: Time): Time | undefined {
	if (!(Math.abs(local) < limit)) return undefined;
	const date = new Date(local);
	const time = {
		year: date.getUTCFullYear(),
		month: date.getUTCMonth() + 1,
		day: date.getUTCDate(),
		hour: date.getUTCHours(),
		minute: date.getUTCMinutes(),
		second: date.getUTCSeconds(),
		isDate,
	};
	return ICAL.Time.fromData(time, zone);
}

/**
 * Read the start and end of the events in one invitation, also in UTC. The UTC times are unknown
 * for whole days and for times without a usable time zone.
 */
export function eventTimes(root: Component) {
	const zones = new Map<string, Offsets | undefined>();
	let described = 0;
	const offsetsOf = (time: Time, tzid?: string): Offsets | undefined => {
		if (time.isDate) return undefined;
		if (time.zone?.tzid === 'UTC') return () => 0;
		if (!tzid || time.year < 1900 || time.year > 2200) return undefined;
		if (!zones.has(tzid))
			zones.set(tzid, knownZone(tzid) ?? (described++ < 5 ? describedZone(root, tzid) : undefined));
		return zones.get(tzid);
	};
	const iso = (moment?: number) =>
		moment !== undefined && Math.abs(moment) < limit ? new Date(moment).toISOString() : undefined;

	return (event: Component): EventTimes => {
		const read = (name: string) => {
			const time = (event.getFirstPropertyValue(name) as Time | null) ?? undefined;
			const tzid = event.getFirstProperty(name)?.getFirstParameter('tzid');
			const offsets = time && offsetsOf(time, tzid);
			return { time, offsets, moment: time && offsets && momentOf(clock(time), offsets) };
		};
		const { time: start, offsets, moment } = read('dtstart');
		if (!start) return {};
		const first = { start, startUtc: iso(moment) };
		const { time: end, moment: endMoment } = read('dtend');
		if (end) return { ...first, end, endUtc: iso(endMoment) };

		// RFC 5545: Weeks and days follow the calendar, so they can be an hour shorter or longer.
		// Hours, minutes and seconds are exact, also while the clock changes.
		const lasts = event.getFirstPropertyValue('duration') as Duration | null;
		const sign = lasts?.isNegative ? -1 : 1;
		const days = lasts ? sign * (lasts.weeks * 7 + lasts.days) : start.isDate ? 1 : 0;
		const exact = lasts
			? sign * ((lasts.hours * 60 + lasts.minutes) * 60 + lasts.seconds) * 1000
			: 0;
		const sameClock = clock(start) + days * day;
		if (!offsets || !(Math.abs(sameClock) + Math.abs(exact) < limit - day))
			return { ...first, end: timeAt(sameClock + exact, start) };
		const last = momentOf(sameClock, offsets) + exact;
		return { ...first, end: timeAt(last + offsets(last), start), endUtc: iso(last) };
	};
}
