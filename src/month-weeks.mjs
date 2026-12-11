// Within-month calendar weeks (Monday..Sunday, clipped to the month's own
// boundaries) for the Month -> Week subfilter. Like duration bands ("5-6")
// and age groups ("18-40"), each week id carries its own exact date bounds
// ("2027-03-22..2027-03-28") so staticCatalog.js can filter from the id alone.
//
// Clipping to the month guarantees every week belongs to one parent month
// (its first 7 characters) while Monday..Sunday alignment keeps Saturday and
// Sunday departures on the same weekend in one bucket.

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEK_RANGE_RE = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/;

function pad2(n) {
  return String(n).padStart(2, "0");
}

/** "2027-03-28" -> "2027-03-22..2027-03-28", or null on invalid dates. */
export function weekRangeOf(isoDate) {
  const match = ISO_DATE_RE.exec(String(isoDate ?? ""));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) return null;
  const dow = (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7;
  const startDay = Math.max(1, day - dow);
  const endDay = Math.min(daysInMonth, day + (6 - dow));
  const ym = `${match[1]}-${match[2]}`;
  return `${ym}-${pad2(startDay)}..${ym}-${pad2(endDay)}`;
}

/** "2027-03-22..2027-03-28" -> { month: "2027-03", start, end }, or null. */
export function parseWeekRange(id) {
  const match = WEEK_RANGE_RE.exec(String(id ?? ""));
  if (!match) return null;
  const [, start, end] = match;
  if (start > end || start.slice(0, 7) !== end.slice(0, 7)) return null;
  if (!weekRangeOf(start) || !weekRangeOf(end)) return null;
  return { month: start.slice(0, 7), start, end };
}

/** Combine parent month selections with optional per-month week subfilters:
 *  a selected month with no week subfilters ticked matches the whole month;
 *  once one or more weeks inside that month are ticked, they narrow that
 *  month to just those weeks while leaving other selected months untouched. */
export function resolveDateFilter(monthInput, weekInput) {
  const rawMonths = monthInput ? [].concat(monthInput).filter(Boolean) : [];
  const rawWeeks = weekInput ? [].concat(weekInput).filter(Boolean) : [];
  if (rawMonths.length === 0 && rawWeeks.length === 0) return null;

  const weeks = rawWeeks.map(parseWeekRange).filter(Boolean);
  const narrowedMonths = new Set(weeks.map((w) => w.month));
  const wholeMonths = rawMonths.filter((m) => !narrowedMonths.has(m));

  if (wholeMonths.length === 0 && weeks.length === 0) {
    return { wholeMonths: [], weeks: [{ month: "0000-00", start: "0000-00-00", end: "0000-00-00" }] };
  }
  return { wholeMonths, weeks };
}
