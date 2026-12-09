// Trip-length bands for the duration filter. A band's id carries its own
// range ("5-6", or "17-" for open-ended) so the browser's static filter
// (web/src/staticCatalog.js) can match it from the id alone, the same way
// age groups ("18-25") work.
export const DURATION_BANDS = [
  { id: "2-4", min: 2, max: 4 },
  { id: "5-6", min: 5, max: 6 },
  { id: "7-8", min: 7, max: 8 },
  { id: "9-13", min: 9, max: 13 },
  { id: "14-16", min: 14, max: 16 },
  { id: "17-", min: 17, max: null },
];

export function durationBandOf(days) {
  if (!Number.isFinite(days)) return null;
  return DURATION_BANDS.find((b) => days >= b.min && (b.max == null || days <= b.max))?.id ?? null;
}

// "5-6" -> { min: 5, max: 6 }; "17-" -> { min: 17, max: null }; junk -> null.
export function parseDurationBand(id) {
  const match = /^(\d+)-(\d*)$/.exec(String(id));
  return match ? { min: Number(match[1]), max: match[2] === "" ? null : Number(match[2]) } : null;
}
