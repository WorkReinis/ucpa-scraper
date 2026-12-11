import test from "node:test";
import assert from "node:assert/strict";

import { getFiltersData, getWeeksData } from "../src/catalog.mjs";
import { finishRun, open, startRun, upsert, upsertWeek } from "../src/db.mjs";
import { parseWeekRange, resolveDateFilter, weekRangeOf } from "../src/month-weeks.mjs";
import { ELEVATION_STEP_M, RESORT_SKI_ELEVATION_M, resortsAtOrAboveElevation, skiElevationFor } from "../src/resorts.mjs";
import { filterCatalog } from "../web/src/staticCatalog.js";
import { elevationLabel, weekRangeLabel } from "../web/src/formatters.js";

const baseProduct = {
  code: "vis1", site_code: "vis", url: "https://www.ucpa.com/sejour/vis1-ski",
  title: "Ski Pack Plein-temps", activity: "Ski alpin", level: "Ski - Initié",
  age_min: 18, age_max: 40, country: "France", resort: "Val d'Isère", region: "Alpes du Nord",
  days: 7, nights: 6, transport_included: false, list_price: 900, price: 900, discount_pct: 0,
  first_week_dm: "07/03",
};

const mkWeek = (code, start_date, end_date, price, seats_left = 5) => ({
  code, start_date, end_date, price, list_price: price, discount_pct: 0,
  status: seats_left > 0 ? "Départ garanti" : null, seats_left, booked: 2,
});

test("calendar-week buckets clip to month bounds and keep Sat+Sun departures together", () => {
  // Saturday 27 Mar and Sunday 28 Mar 2027 share one Mon..Sun bucket.
  assert.equal(weekRangeOf("2027-03-27"), "2027-03-22..2027-03-28");
  assert.equal(weekRangeOf("2027-03-28"), "2027-03-22..2027-03-28");
  // Saturday 3 Apr and Sunday 4 Apr 2027 clip cleanly to 1..4 Apr (never March).
  assert.equal(weekRangeOf("2027-04-03"), "2027-04-01..2027-04-04");
  assert.equal(weekRangeOf("2027-04-04"), "2027-04-01..2027-04-04");
  // Single-day edge bucket: Sunday 1 Aug 2027 -> "2027-08-01..2027-08-01".
  assert.equal(weekRangeOf("2027-08-01"), "2027-08-01..2027-08-01");
  // End-of-month clip: Wednesday 31 Mar 2027 -> "2027-03-29..2027-03-31".
  assert.equal(weekRangeOf("2027-03-31"), "2027-03-29..2027-03-31");
  // Invalid calendar dates are rejected.
  assert.equal(weekRangeOf("2027-02-29"), null);
  assert.equal(parseWeekRange("2027-03-29..2027-04-04"), null);

  assert.equal(weekRangeLabel("2027-03-22..2027-03-28"), "22–28 Mar");
  assert.equal(weekRangeLabel("2027-03-22..2027-03-28", { includeYear: true }), "22–28 Mar 2027");
  assert.equal(weekRangeLabel("2027-08-01..2027-08-01"), "1 Aug");
  assert.equal(elevationLabel("2150"), "2,150 m+");
});

test("resort ski elevations are 50m-rounded scalars with clean threshold lookup", () => {
  for (const [resort, meters] of Object.entries(RESORT_SKI_ELEVATION_M)) {
    assert.ok(Number.isInteger(meters) && meters >= 1500 && meters <= 3000, resort);
    assert.equal(meters % ELEVATION_STEP_M, 0, resort);
    assert.equal(skiElevationFor(resort), meters);
  }
  assert.equal(skiElevationFor("Népal"), null);
  const above2300 = new Set(resortsAtOrAboveElevation(2300));
  assert.equal(above2300.has("Val d'Isère"), true);
  assert.equal(above2300.has("Tignes"), true);
  assert.equal(above2300.has("Val Thorens"), true);
  assert.equal(above2300.has("Deux Alpes Venosc"), true);
  assert.equal(above2300.has("Les Arcs Portes de la Vanoise"), false);
  assert.equal(above2300.has("Les Contamines - Pays du Mont Blanc"), false);
});

test("week subfilters and ski elevation filter maintain live/static parity and stay scoped by section", () => {
  const db = open(":memory:");
  const runId = startRun(db, "fixture");

  upsert(db, runId, baseProduct); // Val d'Isère: 2500 m
  upsert(db, runId, { ...baseProduct, code: "arg1", resort: "Argentière - Vallée du Mont Blanc" }); // 2150 m
  upsert(db, runId, { ...baseProduct, code: "arc1", resort: "Les Arcs Portes de la Vanoise" }); // 2050 m
  upsert(db, runId, { ...baseProduct, code: "con1", resort: "Les Contamines - Pays du Mont Blanc" }); // 1900 m
  upsert(db, runId, {
    ...baseProduct, code: "trk1", activity: "Trek-Randonnée pédestre", level: "Randonnée - Niveau 3",
    resort: "Chamonix",
  });

  // Future dates so v_week_current (start_date > date('now')) keeps them.
  upsertWeek(db, mkWeek("vis1", "2028-03-05", "2028-03-11", 1150));      // 2028-03-01..2028-03-05
  upsertWeek(db, mkWeek("arg1", "2028-03-25", "2028-03-31", 1200));      // Sat -> 2028-03-20..2028-03-26
  upsertWeek(db, mkWeek("vis1", "2028-03-26", "2028-04-01", 950));       // Sun -> 2028-03-20..2028-03-26
  upsertWeek(db, mkWeek("arc1", "2028-04-02", "2028-04-08", 760));       // 2028-04-01..2028-04-02
  upsertWeek(db, mkWeek("con1", "2028-04-09", "2028-04-15", 630));       // 2028-04-03..2028-04-09
  upsertWeek(db, mkWeek("vis1", "2028-04-16", "2028-04-22", 780, 0));    // sold out: excluded from facet counts
  upsertWeek(db, mkWeek("trk1", "2028-04-09", "2028-04-15", 690));
  finishRun(db, runId, 5);

  const winterMeta = getFiltersData(db);
  assert.deepEqual(winterMeta.elevationRange, { min: 1900, max: 2500 });
  assert.equal(winterMeta.resortElevations["Val d'Isère"], 2500);
  assert.equal(winterMeta.resortElevations["Les Contamines - Pays du Mont Blanc"], 1900);
  assert.deepEqual(winterMeta.monthCounts, { "2028-03": 3, "2028-04": 2 });
  assert.deepEqual(winterMeta.weeksByMonth, {
    "2028-03": ["2028-03-01..2028-03-05", "2028-03-20..2028-03-26"],
    "2028-04": ["2028-04-01..2028-04-02", "2028-04-03..2028-04-09"],
  });
  assert.deepEqual(winterMeta.weekCounts, {
    "2028-03-01..2028-03-05": 1,
    "2028-03-20..2028-03-26": 2,
    "2028-04-01..2028-04-02": 1,
    "2028-04-03..2028-04-09": 1,
  });

  // Hiking gets week subfilters too, but never ski-piste elevation metadata.
  const hikingMeta = getFiltersData(db, { section: "hiking" });
  assert.equal("elevationRange" in hikingMeta, false);
  assert.equal("resortElevations" in hikingMeta, false);
  const hikingRows = getWeeksData(db, { section: "hiking" });
  assert.equal("ski_elevation_m" in hikingRows[0], false);

  const allWinter = getWeeksData(db);
  assert.equal(allWinter.find((r) => r.code === "vis1").ski_elevation_m, 2500);

  const cases = [
    // Whole month when no week subfilter is ticked for that month.
    { q: { month: ["2028-03"] }, expected: ["vis1:2028-03-26", "vis1:2028-03-05", "arg1:2028-03-25"] },
    // Specific week inside March narrows March (catching both Sat 25 & Sun 26).
    { q: { month: ["2028-03"], week: ["2028-03-20..2028-03-26"] }, expected: ["vis1:2028-03-26", "arg1:2028-03-25"] },
    // Narrowed March + whole April (April has no week subfilters ticked).
    {
      q: { month: ["2028-03", "2028-04"], week: ["2028-03-20..2028-03-26"] },
      expected: ["con1:2028-04-09", "arc1:2028-04-02", "vis1:2028-03-26", "arg1:2028-03-25", "vis1:2028-04-16"],
    },
    // Narrowed March + narrowed April.
    {
      q: { month: ["2028-03", "2028-04"], week: ["2028-03-20..2028-03-26", "2028-04-01..2028-04-02"] },
      expected: ["arc1:2028-04-02", "vis1:2028-03-26", "arg1:2028-03-25"],
    },
    // Elevation floor 2150 m+ keeps Argentière (2150) & Val d'Isère (2500), drops Les Arcs (2050) & Contamines (1900).
    {
      q: { minElevation: "2150" },
      expected: ["vis1:2028-03-26", "vis1:2028-03-05", "arg1:2028-03-25", "vis1:2028-04-16"],
    },
    // Combined: April + 2150 m+ keeps only the Val d'Isère April row.
    { q: { month: ["2028-04"], minElevation: "2150" }, expected: ["vis1:2028-04-16"] },
    // Out-of-bounds or malformed inputs match nothing rather than everything.
    { q: { minElevation: "2900" }, expected: [] },
    { q: { minElevation: "not-a-number" }, expected: [] },
    { q: { week: ["bogus"] }, expected: [] },
  ];

  for (const { q, expected } of cases) {
    const live = getWeeksData(db, q);
    assert.deepEqual(live.map((r) => `${r.code}:${r.start_date}`), expected, JSON.stringify(q));
    assert.deepEqual(filterCatalog(allWinter, q), live, `static parity ${JSON.stringify(q)}`);
  }

  assert.equal(resolveDateFilter([], []), null);
  db.close();
});
