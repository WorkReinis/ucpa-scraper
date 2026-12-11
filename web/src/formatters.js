const MONTH_NAMES = {
  "01": "Jan", "02": "Feb", "03": "Mar", "04": "Apr", "05": "May", "06": "Jun",
  "07": "Jul", "08": "Aug", "09": "Sep", "10": "Oct", "11": "Nov", "12": "Dec",
};

// Duration band id -> label: "5-6" -> "5–6 days", "17-" -> "17+ days".
export function durationLabel(band) {
  const [min, max] = String(band).split("-");
  return max ? `${min}–${max} days` : `${min}+ days`;
}

export function monthLabel(ym) {
  const [y, m] = ym.split("-");
  return `${MONTH_NAMES[m] ?? m} ${y}`;
}

// "2027-03-22..2027-03-28" -> "22–28 Mar" (or "22–28 Mar 2027" on chips).
export function weekRangeLabel(rangeId, { includeYear = false } = {}) {
  const match = /^(\d{4})-(\d{2})-(\d{2})\.\.\d{4}-\d{2}-(\d{2})$/.exec(String(rangeId ?? ""));
  if (!match) return String(rangeId ?? "");
  const [, year, month, startDay, endDay] = match;
  const d1 = Number(startDay);
  const d2 = Number(endDay);
  const days = d1 === d2 ? `${d1}` : `${d1}–${d2}`;
  const mon = MONTH_NAMES[month] ?? month;
  return includeYear ? `${days} ${mon} ${year}` : `${days} ${mon}`;
}

export function elevationLabel(meters) {
  const n = Number(meters);
  return Number.isFinite(n) ? `${n.toLocaleString("en-GB")} m+` : String(meters ?? "");
}
