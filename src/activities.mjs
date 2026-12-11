// UCPA's own activity taxonomy is finer than anyone filtering by it wants:
// separate "Ski alpin" / "Ski hors-piste" / "Ski de randonnée" labels, plus a
// synthetic "Ski ou snowboard" tag parse.mjs adds for its own dual-discipline
// "Pack Mini" packages -- that one isn't really its own activity, it's a
// snowboard package AND a ski package shown as a single card. Filtering
// should work by discipline (ski / snowboard / splitboard / off-piste
// snowboard), not by which of UCPA's marketing labels a given package
// happens to carry -- so this groups the raw `activity` column into that
// smaller set of canonical buckets, with dual-discipline packages counted
// under both Ski and Snowboard.
//
// Multi-activités Montagne / Raquettes / Biathlon aren't ski, snowboard, or
// splitboard disciplines at all -- they aren't grouped, and fall through to
// their own (translated) bucket unchanged.

import { translate } from "./translate.mjs";

const GROUPS = {
  Ski: ["Ski alpin", "Ski ou snowboard"],
  "Off-piste ski": ["Ski hors-piste"],
  "Ski touring": ["Ski de randonnée"],
  Snowboard: ["Snowboard", "Ski ou snowboard"],
  Splitboard: ["Splitboard"],
  "Off-piste snowboard": ["Snowboard hors-piste"],
  "Hiking & trekking": ["Trek-Randonnée pédestre"],
  // Cycling: UCPA's own disciplines, folded into four a rider would pick
  // between. E-MTB trips are mountain biking with a motor; enduro sits with
  // downhill because UCPA grades both on one "VTT DH et Enduro" ladder.
  "Mountain biking": ["VTT", "VTT électrique"],
  "Downhill & enduro": ["VTT Descente-Pilotage", "Enduro VTT"],
  "Road cycling": ["Vélo de route"],
  "Bike touring": ["Vélo de randonnée"],
};

/** Raw activities the cycling page owns (and its listing source keeps). */
export const CYCLING_ACTIVITIES = [
  "VTT", "VTT électrique", "VTT Descente-Pilotage", "Enduro VTT", "Vélo de route", "Vélo de randonnée",
];

// Sidelines, not disciplines anyone is planning a week around: adaptive ski,
// biathlon, snowshoeing, and splitboard together account for 24 of ~1900
// bookable listings. They stay in the database -- the scrape still records
// them, and their price history keeps accumulating -- but src/catalog.mjs
// keeps them out of everything the app reads, so they don't pad the activity
// filter or the counts beside it.
//
// This costs nothing on the flight side. Quotes are keyed by
// (date pair x airport gateway) and shared by every package at that resort,
// and all 14 cells these touch are already covered by mainstream packages at
// the same resorts and dates -- so none of them pulls an airport search that
// wouldn't happen anyway.
export const HIDDEN_ACTIVITIES = [
  "Handiski (dual/tandem)",
  "Biathlon",
  "Raquettes",
  "Splitboard",
];

// The app's pages. Winter sports is the original catalogue and stays exactly
// that: every product *not* claimed by another section. Each other section
// owns an explicit list of raw activities, shown on its own page with its own
// filters, counts and changelog -- so adding hiking and cycling (or, later,
// other summer activities) never changes a single row, facet or count on the
// ski page.
export const SECTIONS = {
  winter: {
    id: "winter",
    label: "Winter sports",
    // Piste-elevation filter (src/resorts.mjs); meaningless for treks or bike tours.
    elevationFilter: true,
  },
  hiking: {
    id: "hiking",
    label: "Hiking & trekking",
    activities: ["Trek-Randonnée pédestre"],
    // Trips run from a weekend to three weeks; ski weeks are all 7 days, so
    // the winter page has no duration filter.
    durationFilter: true,
  },
  cycling: {
    id: "cycling",
    label: "Cycling",
    activities: CYCLING_ACTIVITIES,
    // Mostly 4-8 day stays, plus weekends and two-week tours abroad.
    durationFilter: true,
  },
};
export const DEFAULT_SECTION = "winter";

/** Section id (or nothing, for the default) -> its definition; throws on an
 *  unknown id rather than silently serving the wrong catalogue. */
export function sectionById(id = DEFAULT_SECTION) {
  const section = Object.hasOwn(SECTIONS, id ?? DEFAULT_SECTION) ? SECTIONS[id ?? DEFAULT_SECTION] : null;
  if (!section) throw new Error(`unknown section: ${id}`);
  return section;
}

/** Raw activities a non-winter section has claimed. */
export const NON_WINTER_ACTIVITIES = Object.values(SECTIONS).flatMap((s) => s.activities ?? []);

// Activities never sent to the flight search. Flights exist to price getting
// to a ski week: SerpApi allows 225 searches a month, and a full winter is
// already ~70 of them. Hiking runs all year on irregular dates (2 to 21
// days, any weekday), so letting its weeks into the planner would multiply
// the date pairs to search and burn the quota on routes nobody asked for --
// and half of it is abroad, where there's no gateway anyway. Its weeks still
// display a quote when one already exists for the same region and dates.
// Cycling is the same story: a May-September season on 2- to 22-day trips
// starting any weekday, so it is kept out of the planner too.
export const FLIGHTLESS_ACTIVITIES = ["Trek-Randonnée pédestre", ...CYCLING_ACTIVITIES];

/** SQL predicate on a product alias: true when its weeks may be flight-quoted. */
export function flightEligibleSql(productAlias) {
  const list = FLIGHTLESS_ACTIVITIES.map((a) => `'${a.replaceAll("'", "''")}'`).join(", ");
  return `COALESCE(${productAlias}.activity, '') NOT IN (${list})`;
}

const DISPLAY_ORDER = Object.keys(GROUPS);
function rank(name) {
  const i = DISPLAY_ORDER.indexOf(name);
  return i === -1 ? DISPLAY_ORDER.length : i;
}

/** Raw (French) `activity` value -> the canonical bucket name(s) it belongs
 *  to. Almost always one, two for UCPA's dual-discipline packages; anything
 *  ungrouped falls back to its own translated name as a single-member bucket. */
export function groupsOf(rawActivity) {
  const groups = Object.entries(GROUPS)
    .filter(([, members]) => members.includes(rawActivity))
    .map(([name]) => name);
  return groups.length ? groups : [translate(rawActivity)];
}

/** Every canonical bucket name actually present across `rawValues`, deduped
 *  and ordered by the primary ski/snowboard disciplines first. */
export function groupsPresent(rawValues) {
  return [...new Set(rawValues.flatMap(groupsOf))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}
