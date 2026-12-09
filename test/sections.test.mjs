import test from "node:test";
import assert from "node:assert/strict";

import { getFiltersData, getWeeksData } from "../src/catalog.mjs";
import { finishRun, open, startRun, upsert, upsertWeek } from "../src/db.mjs";
import { sectionById } from "../src/activities.mjs";

function daysFromNow(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const ski = {
  code: "sfavisn37", site_code: "vis", url: "https://www.ucpa.com/sejour/sfavisn37-ski",
  title: "Ski Pack Plein-temps", activity: "Ski alpin", level: "Ski - Initié",
  age_min: 18, age_max: 40, country: "France", resort: "Val d'Isère", region: "Alpes du Nord",
  days: 7, nights: 6, transport_included: false, list_price: 930, price: 837, discount_pct: 10,
  first_week_dm: "06/12",
};

const trek = {
  code: "paaktmm44", site_code: "ktm", url: "https://www.ucpa.com/sejour/nepal/paaktmm44-langtang",
  title: "Lacs sacrés du Langtang, des Alpes du Sud au Népal", activity: "Trek-Randonnée pédestre", level: "Randonnée - Niveau 3",
  age_min: 18, age_max: 55, country: null, resort: "Népal", region: "Asie",
  days: 15, nights: 12, transport_included: true, list_price: 2540, price: 2540, discount_pct: 0,
  first_week_dm: "20/02",
};

const week = (code, startOffset, nights, price) => ({
  code, start_date: daysFromNow(startOffset), end_date: daysFromNow(startOffset + nights),
  price, list_price: price, discount_pct: 0, status: "Départ garanti", seats_left: 6, booked: 2,
});

test("adding hiking changes nothing on the winter page", () => {
  const db = open(":memory:");
  const runId = startRun(db, "fixture");
  upsert(db, runId, ski);
  upsertWeek(db, week(ski.code, 40, 7, 837));
  finishRun(db, runId, 1);

  const winterWeeks = getWeeksData(db);
  const winterFilters = getFiltersData(db);
  assert.equal(winterWeeks.length, 1);

  // The same run also scraped a trek (as the real scrape does).
  upsert(db, runId, trek);
  upsertWeek(db, week(trek.code, 70, 12, 1844));
  finishRun(db, runId, 2);

  assert.deepEqual(getWeeksData(db), winterWeeks);
  assert.deepEqual(getWeeksData(db, { section: "winter" }), winterWeeks);
  // Filters, counts, price range, months, and the changelog's
  // "N products checked" are all as they were.
  assert.deepEqual(getFiltersData(db), winterFilters);
  assert.equal(getFiltersData(db).changelog[0].productCount, 1);
  db.close();
});

test("the hiking page sees only hiking", () => {
  const db = open(":memory:");
  const runId = startRun(db, "fixture");
  upsert(db, runId, ski);
  upsert(db, runId, trek);
  upsertWeek(db, week(ski.code, 40, 7, 837));
  upsertWeek(db, week(trek.code, 70, 12, 1844));
  finishRun(db, runId, 2);

  const weeks = getWeeksData(db, { section: "hiking" });
  assert.deepEqual(weeks.map((row) => row.code), [trek.code]);
  // Ski phrase rules must not half-translate French trek titles.
  assert.equal(weeks[0].title, trek.title);
  assert.deepEqual(weeks[0].activity_groups, ["Hiking & trekking"]);

  const filters = getFiltersData(db, { section: "hiking" });
  assert.deepEqual(filters.activities, ["Hiking & trekking"]);
  assert.deepEqual(filters.resortsByRegion, { Asia: ["Népal"] });
  assert.deepEqual(filters.priceRange, { min: 1844, max: 1844 });
  assert.equal(filters.changelog[0].productCount, 1);
  db.close();
});

test("French regions come before trips abroad in the hiking resort list", () => {
  const db = open(":memory:");
  const runId = startRun(db, "fixture");
  upsert(db, runId, trek);
  upsert(db, runId, { ...trek, code: "43328", resort: "Vercors", region: "Alpes du Nord", country: "France" });
  upsert(db, runId, { ...trek, code: "41380", resort: "Açores", region: "Europe du Sud" });
  finishRun(db, runId, 3);
  assert.deepEqual(Object.keys(getFiltersData(db, { section: "hiking" }).resortsByRegion), [
    "Northern Alps", "Asia", "Southern Europe",
  ]);
  db.close();
});

test("an unknown section is refused, not served as winter", () => {
  assert.throws(() => sectionById("surf"), /unknown section: surf/);
  const db = open(":memory:");
  assert.throws(() => getWeeksData(db, { section: "surf" }), /unknown section/);
  db.close();
});

test("the hiking page filters by trip length; the winter page has no duration filter", async () => {
  const { filterCatalog } = await import("../web/src/staticCatalog.js");
  const db = open(":memory:");
  const runId = startRun(db, "fixture");
  upsert(db, runId, ski);
  upsert(db, runId, trek); // 15 days
  upsert(db, runId, { ...trek, code: "41377", days: 5, nights: 4 });
  upsert(db, runId, { ...trek, code: "41378", days: 20, nights: 17 });
  upsertWeek(db, week(ski.code, 40, 7, 837));
  upsertWeek(db, week(trek.code, 70, 12, 1844));
  upsertWeek(db, week("41377", 50, 4, 500));
  upsertWeek(db, week("41378", 90, 17, 2900));
  finishRun(db, runId, 4);

  const filters = getFiltersData(db, { section: "hiking" });
  assert.deepEqual(filters.durationGroups, ["5-6", "14-16", "17-"]);
  assert.deepEqual(filters.durationCounts, { "5-6": 1, "14-16": 1, "17-": 1 });
  assert.equal("durationGroups" in getFiltersData(db), false);

  const all = getWeeksData(db, { section: "hiking" });
  for (const [duration, codes] of [
    [["5-6"], ["41377"]],
    [["17-"], ["41378"]],
    [["5-6", "14-16"], ["41377", trek.code]],
    [["2-4"], []],
    [["junk"], []],
  ]) {
    const live = getWeeksData(db, { section: "hiking", duration });
    assert.deepEqual(live.map((row) => row.code).sort(), codes.sort(), JSON.stringify(duration));
    // The hosted (static) site filters the same way.
    assert.deepEqual(filterCatalog(all, { duration }), live, `static ${JSON.stringify(duration)}`);
  }
  // A single value arrives from the API as a plain string.
  assert.deepEqual(getWeeksData(db, { section: "hiking", duration: "17-" }).map((row) => row.code), ["41378"]);
  db.close();
});
