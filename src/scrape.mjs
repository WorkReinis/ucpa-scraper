// node src/scrape.mjs            -> scrape the configured listing URLs
// node src/scrape.mjs --dry      -> parse and print, write nothing
//
// Snapshots the catalogue into ucpa.db. Safe to run daily via cron, or via
// the local API (src/server.mjs's POST /api/scrape calls runScrape() below
// directly) -- both paths share this
// exact logic, nothing is duplicated between CLI and server.
//
// Each run appends rows rather than overwriting: product upserts (keyed on
// code) and week/observation inserts (keyed with observed_at in the
// primary key) both use existing DB conflict handling, so running this
// twice, or fifty times, never produces duplicate listings -- the read-side
// views (v_week_current, v_week_listing) already collapse to the
// latest snapshot per (code, start_date). The history that piles up
// underneath is exactly what v_delta/v_week_delta need to detect a
// genuine price or seat-count change between two runs.

import { fileURLToPath } from "node:url";
import fs from "node:fs";
import {
  open, startRun, upsert, finishRun, upsertWeek, markWeeksChecked, setProductDetails,
  markProductDetailsFailure, insertSourceSnapshot, insertScrapeIssue,
} from "./db.mjs";
import { collectRows, fetchSourceProducts } from "./listing.mjs";
import { CYCLING_ACTIVITIES } from "./activities.mjs";
import { fetchWeeks } from "./weeks.mjs";
import { parseDetails } from "./details.mjs";
import { findUnknownCategories } from "./categories.mjs";
import {
  assertDetailFailureRate, assertWeekCoverage, detailIssues, sourceIssues,
  sourceWarnings as sourceWarningMessages,
} from "./validation.mjs";
import { writeDiagnostic } from "./diagnostics.mjs";

// --- config ----------------------------------------------------------------
// Path shape is /activites/{duree}/{activite}. "semaine" = 7d packages.
// Add rows here to widen the catalogue; the DB dedupes on product code, so
// overlapping lists are harmless -- and they do overlap, since UCPA tags one
// package with several activity labels.
//
// These are still the human-facing listing URLs, but nothing fetches the HTML
// any more: src/listing.mjs turns each one into the {duration, activity_label}
// filter behind the page's own product API, and follows it to the last page.
//
// A source can also be { url, mainActivities }: only products whose *main*
// activity is listed are kept. Hiking needs this -- its listing has no
// duration segment (weekends through three-week treks abroad), and UCPA's
// activity_label filter also matches any trip with a hike in it (diving in
// Martinique, surf in Morocco), about 40% of what it returns.
//
// And { url, alsoUrls, mainActivities } reads several listings as one
// source (src/listing.mjs fetchSourceProducts): cycling is spread over six
// UCPA labels, some with only two or three adult trips -- too few to be
// held to the per-source drop check on their own.
const SOURCES = [
  "https://www.ucpa.com/activites/semaine/sejour-snowboard",
  "https://www.ucpa.com/activites/semaine/sejour-snowboard-hors-piste",
  "https://www.ucpa.com/activites/semaine/sejour-splitboard",
  "https://www.ucpa.com/activites/semaine/sejour-ski-alpin",
  "https://www.ucpa.com/activites/semaine/sejour-ski-hors-piste",
  "https://www.ucpa.com/activites/semaine/sejour-ski-de-randonnee",
  {
    url: "https://www.ucpa.com/activites/sejour-trek-randonnee-pedestre",
    mainActivities: ["Trek-Randonnée pédestre"],
  },
  {
    url: "https://www.ucpa.com/activites/sejour-vtt",
    alsoUrls: [
      "https://www.ucpa.com/activites/sejour-vtt-descente-pilotage",
      "https://www.ucpa.com/activites/sejour-enduro-vtt",
      "https://www.ucpa.com/activites/sejour-vtt-electrique",
      "https://www.ucpa.com/activites/sejour-velo-de-route",
      "https://www.ucpa.com/activites/sejour-velo-de-randonnee",
    ],
    // As with hiking, these labels also match trips that merely include a
    // ride (multi-activity weeks, tours abroad); only bike trips are kept.
    mainActivities: CYCLING_ACTIVITIES,
  },
].map((source) => (typeof source === "string" ? { url: source } : source));

// Between per-product page fetches. The listing itself paginates over JSON in
// src/listing.mjs and throttles itself more lightly.
const DELAY_MS = 1500; // be a good citizen; this is not a load test

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0 Safari/537.36";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function canonicalImageUrl(url) {
  return url?.replace("/image/upload/f_auto/t_UCPA/", "/image/upload/") ?? null;
}

function cardImageUrl(url, width, height) {
  const original = canonicalImageUrl(url);
  if (!original?.includes("/image/upload/")) return original;
  return original.replace(
    "/image/upload/",
    `/image/upload/f_auto,q_auto:good,c_fill,g_auto,w_${width},h_${height}/`
  );
}

// Cloudinary takes a few seconds to generate a never-before-seen crop. Warm
// only newly discovered source images after a scrape, with bounded concurrency,
// so that generation happens here instead of while the user scrolls the app.
export async function warmImageVariants(imageUrls) {
  const jobs = [...new Set(imageUrls.flatMap((url) => [
    cardImageUrl(url, 250, 376),
    cardImageUrl(url, 1200, 256),
  ]).filter(Boolean))];
  let next = 0;
  let warmed = 0;

  async function worker() {
    while (next < jobs.length) {
      const url = jobs[next++];
      try {
        const response = await fetch(url, { headers: { accept: "image/avif,image/webp,image/*,*/*" } });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        await response.arrayBuffer();
        warmed++;
      } catch (error) {
        console.warn(`  ! image warm failed: ${error.message}`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(6, jobs.length) }, worker));
  return { warmed, total: jobs.length };
}

/** Every product for one listing source, straight off UCPA's product API.
 *  See src/listing.mjs for why the listing HTML is no longer read here. */
async function crawl(source, previousProduct) {
  const base = source.url;
  const result = await fetchSourceProducts(source, { ua: UA, previousProduct });
  const skipped = result.excluded.length > 0
    ? `, ${result.excluded.length} out of scope skipped`
    : "";
  console.log(`  ${result.rows.length} products (source reports ${result.candidateCount}${skipped})`);

  for (const item of result.invalid) {
    console.warn(`  ! invalid product: ${item.url} (${item.issues.join("; ")})`);
  }
  if (result.invalid.length > 0) {
    const tag = new URL(base).pathname.split("/").at(-1);
    writeDiagnostic(`${tag}-invalid-products`, result.invalid, "json");
  }
  for (const repair of result.repairs) {
    console.warn(
      `  ! repaired region: ${repair.code} ${repair.rawRegion ?? "missing"} -> ${repair.repairedRegion}`
    );
  }
  if (result.repairs.length > 0) {
    const tag = new URL(base).pathname.split("/").at(-1);
    writeDiagnostic(`${tag}-repaired-products`, result.repairs, "json");
  }

  return {
    rows: result.rows,
    candidateCount: result.candidateCount,
    unparseableCount: result.unparseableCount,
    repairs: result.repairs,
  };
}

/**
 * Run one full scrape: listings -> products, then per-product week
 * calendars + package details. Pass an already-open `db` to reuse a
 * connection (the server does this); otherwise one is opened here.
 * `dry: true` parses and returns rows without touching the DB or fetching
 * per-product weeks.
 */
export async function runScrape({ dry = false, db, strict = false } = {}) {
  const _db = db ?? open();
  const collected = new Map();
  const sourceFailures = [];
  const sourceWarnings = [];
  const sourceSnapshots = [];
  const previousSourceCount = _db.prepare(
    `SELECT product_count FROM source_snapshot
     WHERE source_url = ? ORDER BY run_id DESC LIMIT 1`
  );
  const previousProduct = _db.prepare(
    "SELECT resort, region FROM product WHERE code = ?"
  );
  for (const source of SOURCES) {
    const src = source.url;
    console.log(`\n${src}`);
    try {
      const result = await crawl(source, (code) => previousProduct.get(code));
      const snapshot = {
        source: src,
        count: result.rows.length,
        candidateCount: result.candidateCount,
        unparseableCount: result.unparseableCount,
      };
      sourceSnapshots.push(snapshot);
      const issues = sourceIssues({
        ...snapshot,
        previousCount: previousSourceCount.get(src)?.product_count ?? null,
      });
      if (issues.length > 0) sourceFailures.push({ source: src, error: issues.join("; ") });
      const warnings = sourceWarningMessages(snapshot);
      if (warnings.length > 0) {
        sourceWarnings.push({ source: src, warning: warnings.join("; ") });
      }
      for (const repair of result.repairs) {
        sourceWarnings.push({
          source: src,
          warning: `${repair.code}: repaired region ${repair.rawRegion ?? "missing"} -> ${repair.repairedRegion}`,
        });
      }
      for (const clash of collectRows(collected, result.rows)) {
        console.warn(`  ! code clash: ${clash.code} kept ${clash.kept}, skipped ${clash.skipped}`);
        sourceWarnings.push({
          source: src,
          warning: `${clash.code}: code already taken by ${clash.kept}; skipped ${clash.skipped}`,
        });
      }
    } catch (e) {
      console.error("  ! failed:", e.message);
      sourceFailures.push({ source: src, error: e.message });
    }
  }

  const rows = [...collected.values()];
  console.log(`\n${rows.length} distinct products.`);

  const previousTotal = _db.prepare(
    "SELECT n_products FROM run WHERE n_products IS NOT NULL ORDER BY id DESC LIMIT 1"
  ).get()?.n_products;
  const totalIssues = sourceIssues({
    count: rows.length, previousCount: previousTotal, unparseableCount: 0,
  });
  if (totalIssues.length > 0) {
    sourceFailures.push({ source: "combined catalogue", error: totalIssues.join("; ") });
  }

  if (strict && sourceFailures.length > 0) {
    const error = new Error(
      `strict scrape rejected ${sourceFailures.length} source failure(s): ` +
      sourceFailures.map((failure) => failure.source).join(", ")
    );
    error.summary = {
      products: rows.length, sourceFailures, sourceWarnings, sourceSnapshots, detailFailures: [],
    };
    throw error;
  }

  if (dry) {
    return {
      dry: true, products: rows.length, rows, sourceFailures, sourceWarnings, sourceSnapshots,
    };
  }

  const knownImageUrls = new Set(
    _db.prepare("SELECT image_url FROM product WHERE image_url IS NOT NULL").all()
      .map((row) => canonicalImageUrl(row.image_url))
  );
  // Per-product week calendar + package details: two extra requests each
  // (product page, then its reserve-state JSON), same DELAY_MS between
  // products as the listing crawl above -- this doubles request count but
  // stays sequential and slow, not a load test. Package composition
  // (inclus/hébergement/encadrement) comes free off the same product-page
  // fetch the week calendar already needs -- see src/details.mjs.
  console.log(`\nfetching week calendars for ${rows.length} products...`);
  const weeks = [];
  // Products whose calendar fetch succeeded (even with zero weeks) -- only
  // these get weeks_checked_at advanced, which is what retires weeks UCPA
  // has withdrawn. A failed fetch leaves the last known calendar listed.
  const weeksChecked = new Set();
  const details = new Map();
  const detailFailures = [];
  for (const r of rows) {
    try {
      const { html, weeks: weekRows, bookableOnline } = await fetchWeeks(r.code, r.url, UA);
      console.log(`  ${r.code}: ${weekRows.length} weeks${bookableOnline ? "" : " (not bookable online)"}`);
      weeks.push(...weekRows);
      weeksChecked.add(r.code);
      const parsedDetails = parseDetails(html);
      const issues = detailIssues(parsedDetails);
      if (issues.length > 0) {
        writeDiagnostic(`${r.code}-incomplete-details`, html, "html");
        detailFailures.push({ code: r.code, error: issues.join("; ") });
      }
      // Save every field whose source section was actually present. This
      // preserves useful partial details and, in db.mjs, never overwrites an
      // older known-good field merely because today's layout omitted it.
      details.set(r.code, { values: parsedDetails, issues });
    } catch (e) {
      console.error(`  ! ${r.code} weeks failed:`, e.message);
      detailFailures.push({ code: r.code, error: e.message });
    }
    await sleep(DELAY_MS);
  }

  let detailFailureRate;
  try {
    detailFailureRate = strict
      ? assertDetailFailureRate(detailFailures.length, rows.length)
      : (rows.length === 0 ? 1 : detailFailures.length / rows.length);
    const productsWithWeeks = new Set(weeks.map((w) => w.code)).size;
    console.log(`${productsWithWeeks}/${rows.length} products returned dated weeks (${weeks.length} weeks total).`);
    if (strict) assertWeekCoverage(productsWithWeeks, rows.length);
  } catch (error) {
    error.summary = {
      products: rows.length, sourceFailures, sourceWarnings, sourceSnapshots, detailFailures,
    };
    throw error;
  }

  const newImageUrls = [...new Set(
    [...details.values()]
      .map((detail) => canonicalImageUrl(detail.image_url))
      .filter((url) => url && !knownImageUrls.has(url))
  )];
  if (newImageUrls.length > 0) {
    console.log(`warming card images for ${newImageUrls.length} new product image(s)...`);
    const warmed = await warmImageVariants(newImageUrls);
    console.log(`  ${warmed.warmed}/${warmed.total} image variants ready`);
  }

  let runId;
  _db.exec("BEGIN");
  try {
    runId = startRun(_db, SOURCES.map((source) => source.url).join(" | "));
    for (const r of rows) upsert(_db, runId, r);
    const weeksCheckedAt = new Date().toISOString();
    for (const code of weeksChecked) markWeeksChecked(_db, code, weeksCheckedAt);
    for (const w of weeks) upsertWeek(_db, w);
    for (const [code, detail] of details) {
      setProductDetails(_db, code, detail.values, detail.issues);
    }
    for (const failure of detailFailures) {
      if (!details.has(failure.code)) {
        markProductDetailsFailure(_db, failure.code, failure.error);
      }
      insertScrapeIssue(_db, runId, {
        code: failure.code, stage: "details", severity: "warning", message: failure.error,
      });
    }
    for (const failure of sourceFailures) {
      insertScrapeIssue(_db, runId, {
        stage: "source", severity: "error", source: failure.source, message: failure.error,
      });
    }
    for (const warning of sourceWarnings) {
      insertScrapeIssue(_db, runId, {
        stage: "source", severity: "warning", source: warning.source, message: warning.warning,
      });
    }
    for (const snapshot of sourceSnapshots) insertSourceSnapshot(_db, runId, snapshot);
    finishRun(_db, runId, rows.length);
    _db.exec("COMMIT");
  } catch (error) {
    _db.exec("ROLLBACK");
    throw error;
  }
  console.log(`run #${runId}: ${rows.length} products, ${weeks.length} weeks, ${details.size} detail sets written.`);

  const unknownCategories = findUnknownCategories(_db);

  return {
    dry: false, runId, products: rows.length, weeks: weeks.length,
    details: details.size, detailFailureRate, unknownCategories,
    sourceFailures, sourceWarnings, sourceSnapshots, detailFailures,
  };
}

// CLI entry point -- only runs when this file is executed directly
// (`node src/scrape.mjs`), not when imported by src/server.mjs.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dry = process.argv.includes("--dry");
  const strict = process.argv.includes("--strict");
  try {
    const result = await runScrape({ dry, strict });
    const summary = { ...result };
    delete summary.rows;
    fs.writeFileSync(".scrape-summary.json", `${JSON.stringify(summary, null, 2)}\n`);
    if (result.dry) {
      console.table(
        result.rows.map((r) => ({
          code: r.code, resort: r.resort, activity: r.activity,
          level: r.level, price: r.price, off: r.discount_pct, from: r.first_week_dm,
        }))
      );
    }
  } catch (error) {
    fs.writeFileSync(
      ".scrape-summary.json",
      `${JSON.stringify({ error: error.message, ...error.summary }, null, 2)}\n`
    );
    throw error;
  }
}
