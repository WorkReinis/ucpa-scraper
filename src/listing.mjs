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

// Most product URLs read /sejour/{code}-{slug}, but a few use a slash instead
// of the hyphen (/sejour/44103/revival-monoski-vacances), and trips abroad,
// plus some French centres, put a destination slug first
// (/sejour/nepal/paaktmm44-..., /sejour/grand-serre-chevalier/47216-...).
// Reading the first token after /sejour/ turned those into codes like
// "nepal" -- eleven different Nepal treks collapsing into one product.
//
// Slugs can themselves contain slashes ("sfavisn09-...-expert-/-splitboard",
// "12909-biathlon-/ski-alpin"), so the path can't simply be split and the
// last part taken. Instead: UCPA codes almost always carry a digit
// (sfavisn03, 44103, paaktmm44) and destination slugs never do, so a first
// token with a digit is the code. Only when it has none *and* the next
// segment leads with a digit-bearing token (or "null") is the first segment a
// destination slug. Otherwise the first token stands -- some genuine codes
// lack digits ("matbaskyb"). UCPA's CMS also publishes some pages with a
// literal "null" where the code goes: those have no code.
const leadingToken = (segment) => segment?.match(/^([a-z0-9]+)(?:-|$)/i)?.[1]?.toLowerCase() ?? null;

function productCode(url) {
  const path = url.match(/\/sejour\/([^?#]+)/i)?.[1];
  if (!path) return null;
  const [first, second] = path.split("/");
  let token = leadingToken(first);
  if (token && !/\d/.test(token)) {
    const next = leadingToken(second);
    if (next && (/\d/.test(next) || next === "null")) token = next;
  }
  return token && token !== "null" ? token : null;
}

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
