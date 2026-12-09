// Closed-vocabulary product columns UCPA could silently extend. A new
// activity or region shows up in the DB the moment UCPA adds one, but
// nothing else in this codebase knows about it until a human does:
// parse.mjs's ACTIVITIES whitelist won't detect it (silently leaves
// activity/level null on that card), translate.mjs won't translate it (falls
// through untouched, mixing French into otherwise-English UI text), and
// levels.mjs won't rank it (falls back to "Unrated"). None of those failures
// throw, so nothing forces anyone to notice.
//
// findUnknownCategories() is the one check that surfaces all of them. Run it
// after every scrape (src/scrape.mjs, printed as a warning) and expose it via
// /api/filters too (so it's visible in the browser, not just the scrape
// console) -- it diffs what's actually in the DB against what each module
// above already has a rule for. Add an entry to KNOWN below if another
// column needs the same watch.

import { ACTIVITIES } from "./parse.mjs";
import { LEVEL_TIERS } from "./levels.mjs";

// Mirrors translate.mjs's region rules (CATEGORICAL_RULES) -- kept as its own
// list rather than imported, since translate.mjs is a substitution table with
// no notion of "known" vs "unknown" values.
//
// French regions as UCPA prefixes them onto a destination ("Massif Central -
// Les Monts du Cantal"). The first four are the ski regions; the next nine
// arrived with hiking, whose catalogue reaches well beyond the Alps and
// Pyrenees. Jura and Gironde arrived with cycling, both listed bare: a
// mountain-bike crossing of the Jura and a ride through the Bordeaux
// vineyards. Jura is one of UCPA's own region names; Gironde is the
// destination itself, there being no Atlantic region to fold it into.
export const FRENCH_REGIONS = [
  "Alpes du Nord", "Alpes du Sud", "Pyrénées", "Vallée du Mont Blanc",
  "Provence - Côte d'Azur", "Massif Central", "Occitanie - Méditerranée",
  "Paris - Ile de France", "Bretagne", "Corse", "Normandie", "Pays Basque",
  "Alsace - Vosges", "Jura", "Gironde",
];

// Trips abroad carry UCPA's own continent-level grouping in
// geographical_landscape ("Asie", "Europe du Sud") -- a closed list, read
// off the catalogue's geo_landscape facet. That is the region; the country
// or itinerary ("Népal", "Maroc - Itinérances") is the destination.
export const ABROAD_REGIONS = [
  "Afrique", "Afrique du Nord", "Afrique du Nord et Moyen Orient", "Amérique du Nord",
  "Amérique latine", "Asie", "Europe centrale", "Europe du Nord", "Europe du Sud", "Les Iles",
];

export const KNOWN_REGIONS = [...FRENCH_REGIONS, ...ABROAD_REGIONS];

// French destinations UCPA lists bare, with no region prefix ("Vercors",
// "Queyras"). Each is a massif or area inside one of FRENCH_REGIONS. A bare
// destination missing from here keeps region null, so it is quarantined (or
// repaired from history) rather than silently stored under "France".
export const BARE_DESTINATION_REGIONS = {
  Vercors: "Alpes du Nord",
  "Isère": "Alpes du Nord",
  Queyras: "Alpes du Sud",
  Mercantour: "Alpes du Sud",
  Larzac: "Occitanie - Méditerranée",
  "Provence-Alpes-Côte d'Azur": "Provence - Côte d'Azur",
  Vosges: "Alsace - Vosges",
  // A gravel crossing from the Écrins glaciers down to Marseille.
  Ecrins: "Alpes du Sud",
  "Écrins": "Alpes du Sud",
};

const KNOWN = {
  activity: new Set([...ACTIVITIES, "Ski ou snowboard"]), // retagged dual-discipline packages, see parse.mjs
  level: new Set(Object.keys(LEVEL_TIERS)),
  region: new Set(KNOWN_REGIONS),
};

/** { activity: [...], level: [...], region: [...] } of raw DB values none of
 *  activity/level/region handling knows about yet -- keys omitted when clean. */
export function findUnknownCategories(db) {
  const out = {};
  for (const [col, known] of Object.entries(KNOWN)) {
    const values = db
      .prepare(`SELECT DISTINCT ${col} v FROM product WHERE ${col} IS NOT NULL`)
      .all()
      .map((r) => r.v);
    const unknown = values.filter((v) => !known.has(v));
    if (unknown.length) out[col] = unknown;
  }
  return out;
}
