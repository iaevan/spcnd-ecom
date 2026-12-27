/** The first and last value of each field: minute, hour, day, month, weekday. */
const RANGES: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];
const DAY = 24 * 60 * 60 * 1000;
/** Far enough for February 29th, across a century that has none. */
const LOOK_AHEAD_DAYS = 366 * 8;

/** Works out the first moment after `after` at which a job should run. */
export type Schedule = (after: number) => number;

/**
 * Read a cron schedule of five fields: minute, hour, day of the month, month
 * and weekday (0 and 7 are Sunday), with `*`, lists, ranges and steps. Times
 * are UTC, as on Cloudflare. Throws when the text isn't one.
 */
export function readSchedule(text: string): Schedule {
  const wrong = () => new Error(`"${text}" isn't a schedule like "0 3 * * *"`);
  const fields = text.trim().split(/\s+/);
  if (fields.length !== RANGES.length) throw wrong();
  const [minutes, hours, days, months, weekdays] = fields.map((field, i) => {
    const values = readField(field, RANGES[i] as [number, number]);
    if (!values) throw wrong();
    return values;
  }) as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
  if (weekdays.has(7)) weekdays.add(0);

  // As in cron: with both a day and a weekday given, either one will do.
  const either = !fields[2]?.startsWith('*') && !fields[4]?.startsWith('*');
  const runsOn = (date: Date) => {
    if (!months.has(date.getUTCMonth() + 1)) return false;
    const day = days.has(date.getUTCDate());
    const weekday = weekdays.has(date.getUTCDay());
    return either ? day || weekday : day && weekday;
  };
  const times = [...hours]
    .flatMap((hour) => [...minutes].map((minute) => (hour * 60 + minute) * 60_000))
    .sort((a, b) => a - b);

  const next: Schedule = (after) => {
    const today = Math.floor(after / DAY) * DAY;
    for (let i = 0; i <= LOOK_AHEAD_DAYS; i++) {
      const day = today + i * DAY;
      if (!runsOn(new Date(day))) continue;
      const time = times.find((ms) => day + ms > after);
      if (time !== undefined) return day + time;
    }
    throw wrong();
  };
  // A day that never comes, like February 30th, is found now and not at night.
  next(0);
  return next;
}

// `*`, `5`, `1-5`, `*/15`, `10-50/20`, or several with commas between them.
function readField(field: string, [first, last]: [number, number]): Set<number> | null {
  const values = new Set<number>();
  for (const part of field.split(',')) {
    const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!match) return null;
    const [, from, to, every] = match;
    const start = from === undefined ? first : Number(from);
    const single = from !== undefined && to === undefined && every === undefined;
    const end = to !== undefined ? Number(to) : single ? start : last;
    const step = every === undefined ? 1 : Number(every);
    if (start < first || end > last || start > end || step < 1) return null;
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return values;
}
