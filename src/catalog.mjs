import { translate, translateList } from "./translate.mjs";
import { tierOf, tierRank } from "./levels.mjs";
import {
  groupsOf, groupsPresent, HIDDEN_ACTIVITIES, NON_WINTER_ACTIVITIES, sectionById,
} from "./activities.mjs";
import { DURATION_BANDS, durationBandOf, parseDurationBand } from "./durations.mjs";
import { resolveDateFilter, weekRangeOf } from "./month-weeks.mjs";
import { resortsAtOrAboveElevation, skiElevationFor } from "./resorts.mjs";
import { FRENCH_REGIONS } from "./categories.mjs";
import { findUnknownCategories } from "./categories.mjs";
import { FLIGHT_REFRESH_DAYS, MONTHLY_SEARCH_LIMIT, ARRIVAL_MODES } from "./flights.mjs";
import { DISPLAY_ORIGIN_GROUPS, gatewayCaseSql, shuttleCostFor } from "./airports.mjs";

// One LEFT JOIN per (origin group x arrival mode) cell; every row carries
// all six quotes nested under flight_quotes, and picking one is a pure
// client-side concern -- the same code path serves the live API and the
// static GitHub Pages export, so toggling origin or early-arrival in the
// UI never needs a re-fetch.
const FLIGHT_QUOTE_FIELDS = [
  "price", "price_outbound", "price_return", "pricing_mode",
  "dep_airport", "arr_airport", "gateway", "airline", "stops",
  "duration_min", "fetched_at", "outbound_segments",
  "return_dep_airport", "return_arr_airport", "return_airline",
  "return_stops", "return_duration_min", "return_segments",
  "details_scope", "outbound_date", "return_date",
  // Not used for display -- carried through so validate-airports.mjs can
  // tell a quote fetched under the currently-active airport policy from an
  // older-generation fallback still on display only because quota hasn't
  // allowed a fresh requote yet (see validateResortAirportAssignments).
  "config_key",
];
const FLIGHT_JOINS = DISPLAY_ORIGIN_GROUPS.flatMap((og) => ARRIVAL_MODES.map((mode) => ({
  alias: `fp_${og.id}_${mode.id}`,
  originGroup: og.id,
  mode: mode.id,
  dateExpr: mode.offsetDays === 0
    ? "wl.start_date"
    : `date(wl.start_date, '${mode.offsetDays} day')`,
})));
// Every `${alias}_${field}` column translateListing strips out of the raw
// row -- precomputed once so stripping them is a single forward copy
// instead of a delete per key. `delete` forces the row object into
// dictionary mode in V8, and with 120 flight-quote columns per row that
// alone was costing ~400ms across a few thousand rows.
const FLIGHT_COLUMN_KEYS = new Set(
  FLIGHT_JOINS.flatMap(({ alias }) => FLIGHT_QUOTE_FIELDS.map((field) => `${alias}_${field}`))
);

function pickFlightQuote(row, alias) {
  // No fetched_at means the LEFT JOIN found nothing -- the cell was never
  // quoted. A quote with null price is different: searched, but nothing
  // inside the shuttle-viability windows. The UI words those separately.
  if (row[`${alias}_fetched_at`] == null) return null;
  const quote = {};
  for (const field of FLIGHT_QUOTE_FIELDS) quote[field] = row[`${alias}_${field}`];
  quote.outbound_segments = JSON.parse(quote.outbound_segments || "[]");
  quote.return_segments = JSON.parse(quote.return_segments || "[]");
  // Assumed, not fetched (see shuttleCostFor): only a priced flight has a
  // landing airport to take a shuttle from.
  quote.shuttle_price = quote.price == null ? null : shuttleCostFor(quote.gateway, quote.arr_airport);
  return quote;
}

// The phrase rules in translate.mjs were written for ski titles. Applied to
// French trek titles they only half-translate them ("GR5 : du soleil des
// Southern Alps aux cimes..."), so other sections keep UCPA's own wording.
function titleFor(section, title) {
  return section.activities ? title : translate(title);
}

function translateListing(row, section) {
  const flight_quotes = {};
  for (const { alias, originGroup, mode } of FLIGHT_JOINS) {
    (flight_quotes[originGroup] ??= {})[mode] = pickFlightQuote(row, alias);
  }
  const clean = {};
  for (const key in row) {
    if (!FLIGHT_COLUMN_KEYS.has(key)) clean[key] = row[key];
  }
  return {
    ...clean,
    flight_quotes,
    ...(section.elevationFilter ? { ski_elevation_m: skiElevationFor(row.resort) } : {}),
    activity_groups: groupsOf(row.activity),
    tier: tierOf(row.level),
    title: titleFor(section, row.title),
    activity: translate(row.activity),
    // Missing expertise_level is legitimate source data. Give it an explicit
    // label in every frontend instead of rendering a blank while retaining
    // the raw NULL in product.level and its canonical "Unrated" tier.
    level: row.level == null ? "Not specified" : translate(row.level),
    region: translate(row.region),
    // UCPA sometimes omits status.message on fully booked offers. Stock is
    // authoritative, so expose a computed presentation status without
    // rewriting the raw NULL stored in week.status.
    status: row.seats_left === 0 && row.status == null
      ? "Sold out"
      : (row.status != null ? translate(row.status) : row.status),
    availability_status: row.seats_left === 0 ? "sold_out" : "available",
    includes: translateList(JSON.parse(row.includes || "[]")),
    excludes: translateList(JSON.parse(row.excludes || "[]")),
    options: translateList(JSON.parse(row.options || "[]")),
    accommodation: translate(row.accommodation),
  };
}

const SORTS = {
  price_asc: "wl.price ASC",
  price_desc: "wl.price DESC",
  soonest: "wl.start_date ASC",
};

// Every read below goes through a section scope, so a product outside the
// page being served -- a sidelined activity (see HIDDEN_ACTIVITIES), or one
// that belongs to another section (see SECTIONS) -- disappears from
// listings, facet counts, price range, month list and changelog together;
// filtering only the listings would leave filter options that match nothing.
// `code` is written against `code` rather than `activity` so it applies to
// the week views too, which don't carry the product's activity column.
//
// Winter keeps its original shape (everything except an exclusion list), so
// it is exactly the pre-sections catalogue; other sections are inclusion lists.
function sectionScope(sectionId) {
  const section = sectionById(sectionId);
  const winter = !section.activities;
  const params = winter ? [...HIDDEN_ACTIVITIES, ...NON_WINTER_ACTIVITIES] : [...section.activities];
  const placeholders = params.map(() => "?").join(",");
  const op = winter ? "NOT IN" : "IN";
  return {
    section,
    params,
    code: (alias) =>
      `${alias ? `${alias}.` : ""}code ${op} (SELECT code FROM product WHERE activity IN (${placeholders}))`,
    product: `activity ${op} (${placeholders})`,
  };
}

// Region groups in the resort filter. Winter keeps the order it always had
// (by first resort name); a section spanning France and abroad lists French
// regions first, in FRENCH_REGIONS order, then the continents alphabetically.
function orderRegions(rawRegions, section) {
  if (!section.activities) return rawRegions;
  const rank = (region) => {
    const i = FRENCH_REGIONS.indexOf(region);
    return i === -1 ? FRENCH_REGIONS.length : i;
  };
  return [...rawRegions].sort((a, b) => rank(a) - rank(b) || translate(a).localeCompare(translate(b)));
}

export function getChangelogData(db, { limitDays = 7, section } = {}) {
  const scope = sectionScope(section);
  // run.n_products counts the whole scrape. Winter subtracts the products
  // other sections own in that run, so its "N products checked" is what it
  // was before those sections existed; another section counts only its own,
  // and skips the days before it was scraped at all.
  const otherSectionsInRun = (counted) => (counted.length === 0 ? "0" :
    `(SELECT COUNT(*) FROM observation o JOIN product p ON p.code = o.code
      WHERE o.run_id = r.id AND p.activity IN (${counted.map(() => "?").join(",")}))`);
  const winter = !scope.section.activities;
  const counted = winter ? NON_WINTER_ACTIVITIES : scope.section.activities;
  const productCountSql = winter
    ? `r.n_products - ${otherSectionsInRun(counted)}`
    : otherSectionsInRun(counted);
  const scrapeDays = db.prepare(
    `SELECT date(r.started_at) AS day, MAX(r.started_at) AS scraped_at,
            MAX(${productCountSql}) AS product_count
     FROM run r
     GROUP BY date(r.started_at)
     ${winter ? "" : "HAVING product_count > 0"}
     ORDER BY day DESC
     LIMIT ?`
  ).all(...counted, limitDays);
  if (!scrapeDays.length) return [];

  // The first day a section was scraped is its baseline, not a day of news:
  // every week on it would otherwise read as a "new listing".
  const oldestDay = winter
    ? db.prepare("SELECT MIN(date(started_at)) AS day FROM run").get().day
    : db.prepare(`SELECT MIN(date(observed_at)) AS day FROM week w WHERE ${scope.code("w")}`)
      .get(...scope.params).day;
  const wantedDays = new Set(scrapeDays.map((row) => row.day));
  const snapshots = db.prepare(`
    WITH ranked AS (
      SELECT w.*,
             date(w.observed_at) AS scrape_day,
             ROW_NUMBER() OVER (
               PARTITION BY w.code, w.start_date, date(w.observed_at)
               ORDER BY w.observed_at DESC
             ) AS day_rank
      FROM week w
      WHERE ${scope.code("w")}
    ),
    daily AS (
      SELECT * FROM ranked WHERE day_rank = 1
    ),
    compared AS (
      SELECT d.*,
             LAG(d.price) OVER (
               PARTITION BY d.code, d.start_date ORDER BY d.scrape_day
             ) AS previous_price,
             LAG(d.seats_left) OVER (
               PARTITION BY d.code, d.start_date ORDER BY d.scrape_day
             ) AS previous_seats,
             ROW_NUMBER() OVER (
               PARTITION BY d.code, d.start_date ORDER BY d.scrape_day
             ) AS observation_day
      FROM daily d
    )
    SELECT c.*, p.title, p.resort
    FROM compared c
    JOIN product p ON p.code = c.code
    ORDER BY c.scrape_day DESC, p.title, c.start_date
  `).all(...scope.params);

  const byDay = new Map(scrapeDays.map((row) => [row.day, {
    day: row.day,
    scrapedAt: row.scraped_at,
    productCount: row.product_count,
    summary: { newListings: 0, priceChanges: 0, availabilityChanges: 0, total: 0 },
    events: [],
  }]));

  for (const row of snapshots) {
    if (!wantedDays.has(row.scrape_day) || row.scrape_day === oldestDay) continue;
    const firstSeen = row.observation_day === 1;
    // Ignore small movements in the public changelog. Besides being noisy,
    // sub-€10 deltas include legacy fractional prices being normalized to
    // whole euros; a €1505.50 -> €1506 import must not render as €1506 ->
    // €1506. Seat changes on the same listing are still reported.
    const priceChanged = !firstSeen && row.price != null && row.previous_price != null &&
      Math.abs(row.price - row.previous_price) >= 10;
    const soldOut = !firstSeen && row.seats_left === 0 && row.previous_seats > 0;
    const restocked = !firstSeen && row.seats_left > 0 && row.previous_seats === 0;
    // Raw UCPA inventory moves constantly and overwhelms the useful changes.
    // Only availability state transitions belong in the changelog.
    const seatsChanged = soldOut || restocked;
    if (!firstSeen && !priceChanged && !seatsChanged) continue;

    const day = byDay.get(row.scrape_day);
    const kind = firstSeen
      ? "new"
      : soldOut
        ? "sold_out"
        : restocked
          ? "restocked"
          : priceChanged
            ? "price"
            : "availability";
    day.events.push({
      kind,
      code: row.code,
      title: titleFor(scope.section, row.title),
      resort: row.resort,
      startDate: row.start_date,
      endDate: row.end_date,
      price: row.price == null ? null : Math.ceil(row.price),
      previousPrice: row.previous_price == null ? null : Math.ceil(row.previous_price),
      seats: row.seats_left,
      previousSeats: row.previous_seats,
      priceChanged,
      seatsChanged,
    });
    if (firstSeen) day.summary.newListings++;
    if (priceChanged) day.summary.priceChanges++;
    if (seatsChanged) day.summary.availabilityChanges++;
    day.summary.total++;
  }

  const priority = { new: 0, sold_out: 1, restocked: 2, price: 3, availability: 4 };
  for (const day of byDay.values()) {
    day.events.sort((a, b) =>
      (priority[a.kind] - priority[b.kind]) ||
      a.startDate.localeCompare(b.startDate) ||
      a.title.localeCompare(b.title)
    );
  }
  return [...byDay.values()];
}

// Only bands that hold a bookable week are offered, in length order.
function durationMeta(facetRows) {
  const counts = {};
  for (const row of facetRows) {
    const band = durationBandOf(row.days);
    if (band) counts[band] = (counts[band] ?? 0) + 1;
  }
  return {
    durationGroups: DURATION_BANDS.map((b) => b.id).filter((id) => counts[id]),
    durationCounts: counts,
  };
}

function elevationMeta(resortsByRegion, facetRows) {
  const resortElevations = {};
  for (const resorts of Object.values(resortsByRegion)) {
    for (const resort of resorts) {
      const meters = skiElevationFor(resort);
      if (meters != null) resortElevations[resort] = meters;
    }
  }
  const bookableElevations = facetRows
    .map((row) => skiElevationFor(row.resort))
    .filter((meters) => meters != null);
  const elevationRange = bookableElevations.length
    ? { min: Math.min(...bookableElevations), max: Math.max(...bookableElevations) }
    : { min: null, max: null };
  return { elevationRange, resortElevations };
}

function weekSubfilterMeta(facetRows) {
  const monthCounts = {};
  const weekCounts = {};
  const weeksByMonthSet = new Map();
  for (const row of facetRows) {
    if (!row.start_date) continue;
    const ym = row.start_date.slice(0, 7);
    monthCounts[ym] = (monthCounts[ym] ?? 0) + 1;
    const rangeId = weekRangeOf(row.start_date);
    if (!rangeId) continue;
    weekCounts[rangeId] = (weekCounts[rangeId] ?? 0) + 1;
    if (!weeksByMonthSet.has(ym)) weeksByMonthSet.set(ym, new Set());
    weeksByMonthSet.get(ym).add(rangeId);
  }
  const weeksByMonth = {};
  for (const [ym, set] of [...weeksByMonthSet.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    weeksByMonth[ym] = [...set].sort();
  }
  return { monthCounts, weeksByMonth, weekCounts };
}

export function getFiltersData(db, { flightsConfigured = false, section } = {}) {
  const scope = sectionScope(section);
  const inSection = scope.product;
  const resortsByRawRegion = new Map();
  for (const r of db.prepare(
    `SELECT DISTINCT resort, region FROM v_product_current
     WHERE resort IS NOT NULL AND ${inSection} ORDER BY resort`
  ).all(...scope.params)) {
    if (!resortsByRawRegion.has(r.region)) resortsByRawRegion.set(r.region, []);
    resortsByRawRegion.get(r.region).push(r.resort);
  }
  const resortsByRegion = {};
  for (const raw of orderRegions([...resortsByRawRegion.keys()], scope.section)) {
    (resortsByRegion[translate(raw)] ??= []).push(...resortsByRawRegion.get(raw));
  }

  const distinct = (col) =>
    db.prepare(
      `SELECT DISTINCT ${col} v FROM v_product_current
       WHERE ${col} IS NOT NULL AND ${inSection} ORDER BY ${col}`
    ).all(...scope.params).map((r) => r.v);
  const facetRows = db.prepare(
    `SELECT resort, activity, level, instruction_type, age_min, age_max, days, start_date
     FROM v_week_listing WHERE seats_left > 0 AND ${scope.code("")}`
  ).all(...scope.params);
  const tally = (mapper) => {
    const counts = {};
    for (const row of facetRows) {
      for (const key of mapper(row)) counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  };

  const attemptedThisMonth = (provider) => db.prepare(
    "SELECT COUNT(*) n FROM flight_search WHERE billing_month = strftime('%Y-%m', 'now') AND provider = ?"
  ).get(provider).n;
  const quotaFor = (provider) => {
    const recordedUsed = attemptedThisMonth(provider);
    const externallyExhausted = Boolean(db.prepare(
      `SELECT 1 FROM flight_search
       WHERE billing_month = strftime('%Y-%m', 'now')
         AND provider = 'serpapi' AND status = 'failed'
         AND lower(COALESCE(error, '')) LIKE '%run out of searches%'
       LIMIT 1`
    ).get());
    const used = externallyExhausted ? MONTHLY_SEARCH_LIMIT : recordedUsed;
    return {
      limit: MONTHLY_SEARCH_LIMIT,
      used,
      remaining: Math.max(MONTHLY_SEARCH_LIMIT - used, 0),
      ...(externallyExhausted ? { exhausted: true, recordedUsed } : {}),
    };
  };
  const priceRangeRow = db.prepare(
    `SELECT MIN(price) min, MAX(price) max FROM v_week_current
     WHERE seats_left > 0 AND ${scope.code("")}`
  ).get(...scope.params);
  const ageGroups = [...new Set(facetRows
    .filter((row) => row.age_min != null && row.age_max != null)
    .map((row) => `${row.age_min}-${row.age_max}`))]
    .sort((a, b) => Number(a.split("-")[1]) - Number(b.split("-")[1]));

  return {
    resortsByRegion,
    activities: groupsPresent(distinct("activity")),
    // facetRows intentionally retains NULL levels so a bookable product whose
    // source omitted expertise_level still contributes the Unrated filter.
    tiers: [...new Set(facetRows.map((row) => tierOf(row.level)))].sort((a, b) => tierRank(a) - tierRank(b)),
    instructionTypes: distinct("instruction_type"),
    resortCounts: tally((r) => [r.resort]),
    activityCounts: tally((r) => groupsOf(r.activity)),
    tierCounts: tally((r) => [tierOf(r.level)]),
    instructionTypeCounts: tally((r) => [r.instruction_type]),
    ageGroups,
    ageGroupCounts: tally((r) => r.age_min != null && r.age_max != null ? [`${r.age_min}-${r.age_max}`] : []),
    ...(scope.section.durationFilter ? durationMeta(facetRows) : {}),
    ...(scope.section.elevationFilter ? elevationMeta(resortsByRegion, facetRows) : {}),
    ...weekSubfilterMeta(facetRows),
    priceRange: { min: priceRangeRow.min, max: priceRangeRow.max },
    months: db
      .prepare(
        `SELECT DISTINCT substr(start_date,1,7) v FROM v_week_current
         WHERE seats_left > 0 AND ${scope.code("")} ORDER BY v`
      )
      .all(...scope.params)
      .map((r) => r.v),
    lastScrapedAt: db.prepare("SELECT MAX(started_at) v FROM run").get().v,
    flightsConfigured,
    lastFlightsRefreshAt: db.prepare("SELECT MAX(fetched_at) v FROM flight_price").get().v,
    refreshSchedule: {
      time: "07:15",
      timeZone: "Europe/Riga",
      catalogueDays: 1,
      flightDays: FLIGHT_REFRESH_DAYS,
    },
    // Berlin first and the only one refreshed; the archived origins show
    // their last stored quotes (maintained: false).
    originGroups: DISPLAY_ORIGIN_GROUPS.map(({ id, label, airports, maintained }) => ({ id, label, airports, maintained })),
    flightQuota: {
      serpapi: quotaFor("serpapi"),
    },
    changelog: getChangelogData(db, { section: scope.section.id }),
    unknownCategories: findUnknownCategories(db),
  };
}

export function getWeeksData(db, q = {}) {
  // UCPA keeps zero-stock offers in offersInfo. Preserve those explicit
  // sold-out rows as useful demand history; null stock is not an authoritative
  // sold-out signal and stays hidden.
  // Qualified with the alias: v_week_delta / v_week_new both carry `code` too.
  // Placed first so its bindings line up ahead of every filter appended below.
  const scope = sectionScope(q.section);
  const where = ["seats_left IS NOT NULL", scope.code("wl")];
  const params = [...scope.params];

  const inFilter = (col, val) => {
    if (!val || (Array.isArray(val) && val.length === 0)) return;
    const list = [].concat(val);
    where.push(`${col} IN (${list.map(() => "?").join(",")})`);
    params.push(...list);
  };
  inFilter("resort", q.resort);

  const matchByGroup = (col, val, rawToGroups) => {
    if (!val || (Array.isArray(val) && val.length === 0)) return;
    const wanted = new Set([].concat(val));
    const all = db.prepare(`SELECT DISTINCT ${col} v FROM product WHERE ${col} IS NOT NULL`).all().map((r) => r.v);
    const matches = all.filter((v) => rawToGroups(v).some((g) => wanted.has(g)));
    if (!matches.length) matches.push("__none__");
    where.push(`${col} IN (${matches.map(() => "?").join(",")})`);
    params.push(...matches);
  };
  matchByGroup("activity", q.activity, groupsOf);
  matchByGroup("level", q.tier, (level) => [tierOf(level)]);
  inFilter("instruction_type", q.instructionType);

  if (q.ageGroup && (!Array.isArray(q.ageGroup) || q.ageGroup.length > 0)) {
    const groups = [].concat(q.ageGroup).map((group) => {
      const match = /^(\d+)-(\d+)$/.exec(group);
      return match ? [Number(match[1]), Number(match[2])] : null;
    }).filter(Boolean);
    if (!groups.length) groups.push([-1, -1]);
    where.push(`(${groups.map(() => "(wl.age_min = ? AND wl.age_max = ?)").join(" OR ")})`);
    params.push(...groups.flat());
  }

  if (q.duration && (!Array.isArray(q.duration) || q.duration.length > 0)) {
    const bands = [].concat(q.duration).map(parseDurationBand).filter(Boolean);
    if (!bands.length) bands.push({ min: -1, max: -1 });
    where.push(`(${bands.map((b) => (b.max == null ? "wl.days >= ?" : "wl.days BETWEEN ? AND ?")).join(" OR ")})`);
    params.push(...bands.flatMap((b) => (b.max == null ? [b.min] : [b.min, b.max])));
  }

  if (q.minElevation) {
    if (!scope.section.elevationFilter) {
      where.push("1 = 0");
    } else {
      const allowed = resortsAtOrAboveElevation(q.minElevation);
      if (!allowed.length) allowed.push("__none__");
      where.push(`resort IN (${allowed.map(() => "?").join(",")})`);
      params.push(...allowed);
    }
  }

  if (q.minPrice) { where.push("wl.price >= ?"); params.push(Number(q.minPrice)); }
  if (q.maxPrice) { where.push("wl.price <= ?"); params.push(Number(q.maxPrice)); }
  const dateFilter = resolveDateFilter(q.month, q.week);
  if (dateFilter) {
    const clauses = [
      ...dateFilter.wholeMonths.map(() => "substr(wl.start_date,1,7) = ?"),
      ...dateFilter.weeks.map(() => "(wl.start_date BETWEEN ? AND ?)"),
    ];
    where.push(`(${clauses.join(" OR ")})`);
    params.push(
      ...dateFilter.wholeMonths,
      ...dateFilter.weeks.flatMap((w) => [w.start, w.end]),
    );
  }

  const orderBy = SORTS[q.sort] ?? SORTS.price_asc;
  // v_flight_current (src/db.mjs) picks the preferred quote per cell via a
  // correlated subquery. LEFT JOINing straight against it, once per (origin
  // group x arrival mode) cell, makes SQLite re-run that subquery for every
  // week row x every cell -- with a few hundred weeks and 6 cells that's
  // thousands of tiny per-row sorts, and was the actual source of the
  // multi-second /api/weeks response. Materializing the view into an indexed
  // temp table once per request (cheap: a few hundred flight_price rows)
  // turns each cell join into a flat index lookup instead. Recomputed on
  // every call rather than cached, matching this module's read-fresh
  // approach everywhere else.
  db.exec("DROP TABLE IF EXISTS temp.flight_current_now");
  db.exec("CREATE TEMP TABLE flight_current_now AS SELECT * FROM v_flight_current");
  db.exec(
    "CREATE INDEX flight_current_now_idx ON flight_current_now(outbound_date, return_date, gateway, origin_group)"
  );
  // alias/originGroup/mode are build-time constants from airports.mjs and
  // flights.mjs, never user input -- inlining them is the same deal as
  // gatewayCaseSql's inlined region names.
  const flightSelects = FLIGHT_JOINS.map(({ alias }) =>
    FLIGHT_QUOTE_FIELDS.map((field) => `${alias}.${field} AS ${alias}_${field}`).join(", ")
  ).join(",\n           ");
  const flightJoins = FLIGHT_JOINS.map(({ alias, originGroup, dateExpr }) => `
    LEFT JOIN flight_current_now ${alias}
      ON ${alias}.outbound_date = ${dateExpr} AND ${alias}.return_date = wl.end_date
      AND ${alias}.gateway = ${gatewayCaseSql("wl.region")}
      AND ${alias}.origin_group = '${originGroup}'`
  ).join("");
  const sql = `
    SELECT wl.*, wd.price_prev, wd.delta_eur, wd.seats_prev, wd.seats_delta,
           CASE WHEN wn.code IS NOT NULL THEN 1 ELSE 0 END AS is_new,
           ${flightSelects}
    FROM v_week_listing wl
    LEFT JOIN v_week_delta wd ON wd.code = wl.code AND wd.start_date = wl.start_date
    LEFT JOIN v_week_new wn ON wn.code = wl.code AND wn.start_date = wl.start_date${flightJoins}
    WHERE ${where.join(" AND ")}
    ORDER BY (wl.seats_left <= 0) ASC, ${orderBy}, wl.start_date ASC, wl.code ASC`;
  return db.prepare(sql).all(...params).map((row) => translateListing(row, scope.section));
}
