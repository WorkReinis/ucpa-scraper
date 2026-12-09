// The catalogue listing, read from UCPA's own product API instead of the
// listing HTML.
//
// Why this exists: /activites/{duree}/{activite} server-renders only the
// first 9 cards. The rest arrive when "voir plus de séjours" is clicked, and
// `?page=2` is inert (it returns page 1 again), so an HTML scrape of the
// listing silently capped the catalogue at 9 products per activity. That was
// harmless while the only sources were snowboard/hors-piste/splitboard --
// each genuinely fits on one page -- and quietly wrong the moment
// sejour-ski-alpin (128 products) was added.
//
// The button calls this, plainly and without auth or cookies:
//
//   /api/products?filters={"context":"1-1-1","duration":["semaine"],
//                          "activity_label":["ski-alpin"]}&start=9&workspace=speedboat
//
// Same family as the per-product reserve endpoint src/weeks.mjs already uses.
// It returns structured fields (resort, activity, level, price, dates) rather
// than card text, so the fragile text anchoring in src/parse.mjs isn't needed
// on this path -- parseCard stays for src/probe.mjs and for reading a listing
// page by hand.

import { productIssues, wholePrice } from "./validation.mjs";
import { BARE_DESTINATION_REGIONS, FRENCH_REGIONS, KNOWN_REGIONS } from "./categories.mjs";
import { productCodeFromUrl } from "./parse.mjs";

const API_BASE = "https://www.ucpa.com/api/products";

// Both observed verbatim in the request the listing page makes. `context`
// is UCPA's agency/booking context (the same "1-1-1" src/weeks.mjs passes),
// `workspace` selects the public vacances catalogue.
const CONTEXT = "1-1-1";
const WORKSPACE = "speedboat";

// The server ignores any page-size parameter and always returns 9, so the
// only lever is `start`. Kept as a constant for readability; the loop below
// advances by however many items actually came back, never by this number.
export const LISTING_PAGE_SIZE = 9;

// This catalogue is for adult stays. UCPA also sells "Séjour Ski Famille"
// weeks (age 3-77) on the same activity listings: a family books a room
// together rather than a bed in a level group, so their headline price is
// not comparable per-person with everything else here and would quietly
// distort price sorting. Dropped on the way in rather than filtered in the
// UI, so nothing downstream has to know they exist.
export const MIN_ADULT_AGE = 18;

/** True for the family stays described above -- out of scope, not malformed.
 *  With `mainActivities`, also true for a product whose main activity is not
 *  one of them: UCPA's activity_label filter matches secondary activities
 *  too, so the hiking listing also returns diving, surf and yoga trips that
 *  merely include a hike. */
export function isOutOfScope(row, { mainActivities } = {}) {
  if (row.age_min != null && row.age_min < MIN_ADULT_AGE) return true;
  return Boolean(mainActivities) && !mainActivities.includes(row.activity);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** "https://www.ucpa.com/activites/semaine/sejour-ski-alpin"
 *   -> { duration: "semaine", activity: "ski-alpin" }
 *  "https://www.ucpa.com/activites/sejour-trek-randonnee-pedestre"
 *   -> { duration: null, activity: "trek-randonnee-pedestre" } (every length,
 *      from a weekend to a three-week trek) */
export function activityFilterFromUrl(sourceUrl) {
  const parts = new URL(sourceUrl).pathname.split("/").filter(Boolean);
  if (parts[0] !== "activites" || parts.length < 2 || parts.length > 3) {
    throw new Error(`cannot derive a listing filter from ${sourceUrl}`);
  }
  const duration = parts.length === 3 ? parts[1] : null;
  const activity = (parts.at(-1) ?? "").replace(/^sejour-/, "");
  if (!activity) {
    throw new Error(`cannot derive a listing filter from ${sourceUrl}`);
  }
  return { duration, activity };
}

export function listingApiUrl({ duration, activity, start = 0 }) {
  const filters = {
    context: CONTEXT,
    ...(duration ? { duration: [duration] } : {}),
    activity_label: [activity],
  };
  return `${API_BASE}?filters=${encodeURIComponent(JSON.stringify(filters))}&start=${start}&workspace=${WORKSPACE}`;
}

// Product URLs come in several shapes (/sejour/{code}-{slug},
// /sejour/{code}/{slug}, /sejour/{resort}/{code}-{slug}, slugs containing
// "/"); see productCodeFromUrl in src/parse.mjs. Trips abroad use the
// resort-folder shape with a country (/sejour/nepal/paaktmm44-...), and
// UCPA's CMS publishes some pages with a literal "null" for the code --
// both handled there (no digit, so never taken as the code).
const productCode = productCodeFromUrl;

/** "Massif Central  - Les Monts du Cantal" -> { region, resort } using the
 *  known French region prefixes; landscape is the API's
 *  geographical_landscape. See the shapes listed in parseApiItem(). */
function locate(destination, landscape) {
  const inFrance = !landscape || landscape === "France";
  let region = inFrance ? null : landscape;
  let resort = destination;

  if (destination.startsWith("France - ")) {
    resort = destination.slice("France - ".length);
  } else if (inFrance) {
    // Longest first: "Alpes du Nord" must not shadow a longer region name.
    const prefix = [...FRENCH_REGIONS]
      .sort((a, b) => b.length - a.length)
      .find((r) => destination.startsWith(`${r} - `));
    if (prefix) {
      region = prefix;
      resort = destination.slice(prefix.length + 3);
    } else if (FRENCH_REGIONS.includes(destination)) {
      // An itinerant trek across a whole region ("Pyrénées", "Bretagne").
      region = destination;
    } else if (Object.hasOwn(BARE_DESTINATION_REGIONS, destination)) {
      region = BARE_DESTINATION_REGIONS[destination];
    }
  }
  return { region, resort: resort.trim() || null, inFrance };
}

/** One /api/products item -> the same row shape parseCard() produces, so
 *  db.upsert() and validation.productIssues() are unchanged by this path. */
export function parseApiItem(item) {
  const code = productCode(item?.url ?? "");
  if (!code) return null;

  // Shapes seen from the API:
  //   old: destination "France - Val d'Isère", region in geographical_landscape
  //   new (since 2026-11-12): destination "Alpes du Nord - Val d'Isère" with
  //        the region as a prefix, and geographical_landscape reduced to the
  //        country ("France"), which is not a region.
  //   bare French destination ("Queyras", "Vercors", "Pyrénées"): the region
  //        comes from BARE_DESTINATION_REGIONS, or is the destination itself.
  //   abroad: geographical_landscape is UCPA's continent grouping ("Asie"),
  //        destination the country or itinerary ("Népal").
  // Only a known prefix is stripped: resort names carry their own spaced
  // hyphens ("Argentière - Vallée du Mont Blanc"), so splitting on " - "
  // would truncate them. Runs of whitespace are collapsed first -- UCPA
  // serves "Massif Central  - Prades" with two spaces.
  const destination = (item.center_or_destination_name ?? "").replace(/\s+/g, " ").trim();
  const landscape = (item.geographical_landscape ?? "").trim();
  const { region, resort, inFrance } = locate(destination, landscape);

  const title = (item.product_name ?? "").trim();
  // Same retag parseCard() applies: UCPA's breadcrumb calls the dual-discipline
  // "Ski ou snowboard" packages "Ski alpin", which would hide them from a
  // snowboard filter even though the gear line offers either.
  const activity = /^Ski ou snowboard\b/i.test(title)
    ? "Ski ou snowboard"
    : (item.activity_name ?? null);

  return {
    code,
    site_code: code.length >= 6 ? code.slice(3, 6) : null, // sfa|VIS|n03 -> Val d'Isère
    url: item.url.startsWith("http") ? item.url : `https://www.ucpa.com${item.url}`,
    title,
    age_min: item.product_age_min ?? null,
    age_max: item.product_age_max ?? null,
    location: destination || null,
    country: inFrance ? "France" : null,
    resort,
    region,
    activity,
    level: (item.expertise_level ?? "").trim() || null,
    // The API prices in euros with cents (859.5); product/observation rows
    // and productIssues() both want whole euros.
    list_price: wholePrice(item.prediscountPrice ?? item.price),
    price: wholePrice(item.price),
    discount_pct: item.discount_percentage ?? 0,
    first_week_dm: item.start_date ?? null,
    days: item.product_days_duration_including_transportation ?? null,
    nights: item.product_nights_duration ?? null,
    transport_included: Boolean(item.transport_included),
  };
}

/**
 * Repair a transient bad region from the last trusted row for the same
 * product. The resort must be unchanged: if UCPA really moved or renamed a
 * product, retaining its old region would be more dangerous than quarantining
 * it for one run.
 */
export function repairRegionFromHistory(row, previous) {
  if (!row || KNOWN_REGIONS.includes(row.region)) return { row, repair: null };
  if (
    !previous ||
    previous.resort !== row.resort ||
    !KNOWN_REGIONS.includes(previous.region)
  ) {
    return { row, repair: null };
  }

  return {
    row: { ...row, region: previous.region },
    repair: {
      code: row.code,
      url: row.url,
      resort: row.resort,
      rawRegion: row.region,
      repairedRegion: previous.region,
      reason: "last trusted row for unchanged product and resort",
    },
  };
}

/**
 * Every product for one listing source, following `start` to the end.
 *
 * `count` is only present on the first page's response -- reading it off a
 * later page yields undefined, which is what made an earlier version of this
 * loop stop at 18 products. It's captured once and then only used to stop
 * early; an empty page ends the walk regardless, so a missing count degrades
 * to "walk until exhausted" rather than to a silent truncation.
 */
export async function fetchActivityProducts(sourceUrl, {
  ua, fetchImpl = fetch, delayMs = 400, maxPages = 200, previousProduct, mainActivities,
} = {}) {
  const { duration, activity } = activityFilterFromUrl(sourceUrl);
  const rows = [];
  const invalid = [];
  const excluded = [];
  const repairs = [];
  const seen = new Set();
  let start = 0;
  let total = null;
  let pages = 0;

  while (pages++ < maxPages) {
    const url = listingApiUrl({ duration, activity, start });
    const response = await fetchImpl(url, {
      headers: { "user-agent": ua, accept: "application/json", "accept-language": "fr-FR,fr;q=0.9,en;q=0.8" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} on ${url}`);

    const search = (await response.json())?.productsGlobalSearch;
    if (!search || !Array.isArray(search.items)) {
      throw new Error(`unexpected /api/products response shape for ${activity}`);
    }
    if (total == null && Number.isInteger(search.count)) total = search.count;
    if (search.items.length === 0) break;

    for (const item of search.items) {
      let row = parseApiItem(item);
      if (row && seen.has(row.code)) continue;
      // Deliberately excluded, so it must not land in `invalid` -- that feeds
      // sourceIssues(), which treats any unparseable card as a source failure.
      // Judged on the raw item when the row can't be built: a kids' camp
      // published without a code is out of scope, not a parsing failure.
      const scope = row ?? { age_min: item?.product_age_min ?? null, activity: item?.activity_name ?? null };
      if (isOutOfScope(scope, { mainActivities })) {
        if (row) seen.add(row.code);
        excluded.push(row ?? { url: item?.url ?? null, ...scope });
        continue;
      }
      if (row && previousProduct) {
        const resolution = repairRegionFromHistory(row, previousProduct(row.code));
        row = resolution.row;
        if (resolution.repair) repairs.push(resolution.repair);
      }
      const issues = row ? productIssues(row) : ["no product code in the item URL"];
      if (issues.length === 0) {
        seen.add(row.code);
        rows.push(row);
      } else {
        invalid.push({ url: item?.url ?? null, issues, parsed: row });
      }
    }

    start += search.items.length;
    if (total != null && start >= total) break;
    await sleep(delayMs);
  }

  return {
    rows,
    // What the source itself claims it has, so a shortfall shows up in the
    // run's source_snapshot instead of looking like a clean, smaller catalogue.
    candidateCount: total ?? rows.length + invalid.length + excluded.length,
    unparseableCount: invalid.length,
    invalid,
    excluded,
    repairs,
  };
}

/**
 * One configured source -> its products. A source normally reads one UCPA
 * listing; with `alsoUrls` it reads several and is judged as one.
 *
 * Cycling needs this. UCPA spreads bikes over six activity labels
 * (mountain biking, downhill, enduro, e-MTB, road, touring), and some hold
 * only a handful of adult trips -- touring has two. Each source is held to
 * the 15% drop check in sourceIssues() and fails the strict refresh if it
 * returns nothing, so as separate sources one sold-out touring trip would
 * reject the whole night's scrape. Merged, they are one ~70-product source.
 *
 * Products listed under several labels are kept once (first listing wins).
 * candidateCount is summed, so it counts such a product per listing; it only
 * sizes the unparseable tolerance, where that slack is harmless.
 */
export async function fetchSourceProducts(source, options = {}) {
  const urls = [source.url, ...(source.alsoUrls ?? [])];
  const merged = { rows: [], candidateCount: 0, invalid: [], excluded: [], repairs: [] };
  const codes = new Set();
  const invalidUrls = new Set();
  for (const url of urls) {
    const result = await fetchActivityProducts(url, { ...options, mainActivities: source.mainActivities });
    merged.candidateCount += result.candidateCount;
    for (const row of result.rows) {
      if (codes.has(row.code)) continue;
      codes.add(row.code);
      merged.rows.push(row);
    }
    for (const item of result.invalid) {
      if (item.url != null && invalidUrls.has(item.url)) continue;
      invalidUrls.add(item.url);
      merged.invalid.push(item);
    }
    merged.excluded.push(...result.excluded);
    merged.repairs.push(...result.repairs);
  }
  return { ...merged, unparseableCount: merged.invalid.length };
}

/**
 * Add one source's rows to the run's catalogue (a Map keyed on code).
 *
 * The same product reached through several listings arrives with the same
 * URL and simply replaces itself. Two *different* pages claiming one code is
 * UCPA's mistake: the Dévoluy hike is published at /sejour/46018-... although
 * its own package code is 46017, and 46018 is a Mont Ventoux bike trip. Last
 * write used to win, so whichever source ran later silently took the code,
 * and the other product's weeks and history would merge with it. Now the
 * code stays with the product that held it first in this run (sources run in
 * a fixed order, so that is stable from night to night) and the other is
 * returned as `clashes`, for the run's warnings, until UCPA fixes the page.
 */
export function collectRows(collected, rows) {
  const clashes = [];
  for (const row of rows) {
    const earlier = collected.get(row.code);
    if (earlier && earlier.url !== row.url) {
      clashes.push({ code: row.code, kept: earlier.url, skipped: row.url });
      continue;
    }
    collected.set(row.code, row);
  }
  return clashes;
}
