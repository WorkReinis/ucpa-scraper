import test from "node:test";
import assert from "node:assert/strict";

import { collectRows, fetchSourceProducts, isOutOfScope, parseApiItem } from "../src/listing.mjs";
import { productIssues } from "../src/validation.mjs";
import { CYCLING_ACTIVITIES, groupsOf, sectionById } from "../src/activities.mjs";
import { tierOf } from "../src/levels.mjs";
import { translate } from "../src/translate.mjs";
import { getChangelogData, getFiltersData, getWeeksData } from "../src/catalog.mjs";
import { finishRun, open, startRun, upsert, upsertWeek } from "../src/db.mjs";
import { flightCoverageReport } from "../src/validate-airports.mjs";

// Shapes copied from real /api/products items (2026-12-09), trimmed to the
// fields the mapping reads.
const mtb = {
  url: "/sejour/sfascgr15-vtt-all-mountain-vacances",
  product_name: "VTT All Mountain",
  product_age_min: 18,
  product_age_max: 40,
  product_days_duration_including_transportation: 7,
  product_nights_duration: 6,
  expertise_level: "Initié VTT All Mountain",
  center_or_destination_name: "Alpes du Sud - Grand Serre Chevalier",
  geographical_landscape: "France",
  activity_name: "VTT",
  price: 693,
  prediscountPrice: 693,
  discount_percentage: 0,
  transport_included: 0,
  start_date: "20/06",
};
const road = {
  ...mtb,
  url: "/sejour/46392-les-grands-cols-des-alpes-vacances",
  product_name: "Les grands cols des Alpes",
  product_age_max: 55,
  expertise_level: "Expert Vélo / Vélo de route",
  activity_name: "Vélo de route",
  price: 657,
  prediscountPrice: 657,
};

test("cycling products parse into rows the catalogue accepts", () => {
  for (const [item, activity, tier] of [
    [mtb, "VTT", "Intermediate"],
    [road, "Vélo de route", "Expert"],
    [{ ...mtb, activity_name: "VTT Descente-Pilotage", expertise_level: "Débutant - VTT DH et Enduro" }, "VTT Descente-Pilotage", "Beginner"],
    [{ ...mtb, activity_name: "Vélo de randonnée", expertise_level: "Initié Vélo / Vélo de route" }, "Vélo de randonnée", "Intermediate"],
    [{ ...mtb, expertise_level: "Jamais fait" }, "VTT", "Beginner"],
  ]) {
    const row = parseApiItem(item);
    assert.deepEqual(productIssues(row), [], `${activity} / ${item.expertise_level}`);
    assert.equal(row.activity, activity);
    assert.equal(tierOf(row.level), tier, item.expertise_level);
  }
});

test("bare cycling destinations resolve to a region", () => {
  for (const [destination, region] of [
    ["Jura", "Jura"],
    ["Gironde", "Gironde"],
    ["Ecrins", "Alpes du Sud"],
  ]) {
    const row = parseApiItem({ ...mtb, url: "/sejour/40289-vtt", center_or_destination_name: destination });
    assert.equal(row.region, region, destination);
    assert.equal(row.resort, destination);
    assert.deepEqual(productIssues(row), [], destination);
  }
  // Abroad keeps UCPA's continent grouping, as for treks.
  const scotland = parseApiItem({
    ...road, url: "/sejour/46643-ecosse", center_or_destination_name: "Ecosse",
    geographical_landscape: "Europe du Nord",
  });
  assert.equal(scotland.region, "Europe du Nord");
  assert.equal(scotland.country, null);
});

test("the cycling source keeps bike trips and drops trips that only include a ride", () => {
  const cycling = { mainActivities: CYCLING_ACTIVITIES };
  assert.equal(isOutOfScope(parseApiItem(mtb), cycling), false);
  assert.equal(isOutOfScope(parseApiItem({ ...mtb, activity_name: "Multi activités Montagne" }), cycling), true);
  assert.equal(isOutOfScope(parseApiItem({ ...mtb, activity_name: "Trek-Randonnée pédestre" }), cycling), true);
  // Teen bike-park camps share the listings; adults only still applies.
  assert.equal(isOutOfScope(parseApiItem({ ...mtb, product_age_min: 14 }), cycling), true);
});

/** A fake /api/products: `pages[activity_label]` is the list of items. */
function fakeApi(pages) {
  const calls = [];
  const fetchImpl = async (url) => {
    const filters = JSON.parse(new URL(url).searchParams.get("filters"));
    const label = filters.activity_label[0];
    calls.push(label);
    const items = pages[label] ?? [];
    const start = Number(new URL(url).searchParams.get("start"));
    return {
      ok: true,
      json: async () => ({
        productsGlobalSearch: { items: items.slice(start, start + 9), ...(start === 0 ? { count: items.length } : {}) },
      }),
    };
  };
  return { fetchImpl, calls };
}

test("a source with alsoUrls reads every listing and judges them as one", async () => {
  const { fetchImpl, calls } = fakeApi({
    vtt: [mtb, { ...mtb, activity_name: "Multi activités Montagne", url: "/sejour/40000-multi" }],
    // The same MTB trip is also filed under e-MTB; it must be kept once.
    "vtt-electrique": [mtb],
    "velo-de-route": [road, { ...road, url: "/sejour/null-objectif-izoard-vacances" }],
    "velo-de-randonnee": [],
  });
  const result = await fetchSourceProducts({
    url: "https://www.ucpa.com/activites/sejour-vtt",
    alsoUrls: [
      "https://www.ucpa.com/activites/sejour-vtt-electrique",
      "https://www.ucpa.com/activites/sejour-velo-de-route",
      "https://www.ucpa.com/activites/sejour-velo-de-randonnee",
    ],
    mainActivities: CYCLING_ACTIVITIES,
  }, { fetchImpl, delayMs: 0 });

  assert.deepEqual(calls, ["vtt", "vtt-electrique", "velo-de-route", "velo-de-randonnee"]);
  assert.deepEqual(result.rows.map((row) => row.code), ["sfascgr15", "46392"]);
  assert.equal(result.excluded.length, 1);
  // UCPA's literal-"null" code page is in scope (an adult road trip), so it is
  // an unparseable card, counted once for the whole source.
  assert.equal(result.unparseableCount, 1);
  // Per listing: the MTB trip filed under two labels counts in both.
  assert.equal(result.candidateCount, 5);
});

test("a single-listing source is read exactly as before", async () => {
  const { fetchImpl, calls } = fakeApi({ vtt: [mtb] });
  const result = await fetchSourceProducts({ url: "https://www.ucpa.com/activites/sejour-vtt" }, { fetchImpl, delayMs: 0 });
  assert.deepEqual(calls, ["vtt"]);
  assert.deepEqual(result.rows.map((row) => row.code), ["sfascgr15"]);
});

test("a code two different pages claim stays with the first; the same page merges", () => {
  const collected = new Map();
  const hike = { code: "46018", url: "https://www.ucpa.com/sejour/46018-tour-du-devoluy-en-5-jours-vacances", activity: "Trek-Randonnée pédestre" };
  const bike = { code: "46018", url: "https://www.ucpa.com/sejour/46018-les-plus-beaux-cols-de-provence/objectif-mont-ventoux", activity: "Vélo de route" };
  assert.deepEqual(collectRows(collected, [hike]), []);
  assert.deepEqual(collectRows(collected, [bike]), [{ code: "46018", kept: hike.url, skipped: bike.url }]);
  assert.equal(collected.get("46018").activity, "Trek-Randonnée pédestre");
  // A ski week listed under two activity labels is one product, as before:
  // the later listing's copy replaces the earlier one.
  const ski = { code: "sfavisn37", url: "https://www.ucpa.com/sejour/sfavisn37-ski", price: 837 };
  collectRows(collected, [ski]);
  assert.deepEqual(collectRows(collected, [{ ...ski, price: 820 }]), []);
  assert.equal(collected.get("sfavisn37").price, 820);
});

test("cycling labels translate, without touching ski text that shares their words", () => {
  assert.equal(translate("VTT"), "Mountain biking");
  assert.equal(translate("VTT Descente-Pilotage"), "Downhill MTB");
  assert.equal(translate("Vélo de route"), "Road cycling");
  assert.equal(translate("Initié VTT All Mountain"), "All-mountain MTB - Intermediate");
  assert.equal(translate("Expert Vélo / Vélo de route"), "Road cycling - Expert");
  // A winter product title and the generic level word are as they were.
  assert.equal(
    translate("Ski ou snowboard Pack Mini et VTT All Mountain"),
    "Ski or Snowboard Mini Package et VTT All Mountain"
  );
  assert.equal(translate("Ski - Initié"), "Ski - Novice");
});

test("cycling activities fold into four disciplines", () => {
  assert.deepEqual(groupsOf("VTT"), ["Mountain biking"]);
  assert.deepEqual(groupsOf("VTT électrique"), ["Mountain biking"]);
  assert.deepEqual(groupsOf("VTT Descente-Pilotage"), ["Downhill & enduro"]);
  assert.deepEqual(groupsOf("Enduro VTT"), ["Downhill & enduro"]);
  assert.deepEqual(groupsOf("Vélo de route"), ["Road cycling"]);
  assert.deepEqual(groupsOf("Vélo de randonnée"), ["Bike touring"]);
  assert.equal(sectionById("cycling").durationFilter, true);
});

function daysFromNow(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
const week = (code, startOffset, nights, price) => ({
  code, start_date: daysFromNow(startOffset), end_date: daysFromNow(startOffset + nights),
  price, list_price: price, discount_pct: 0, status: "Départ garanti", seats_left: 6, booked: 2,
});
const ski = {
  code: "sfavisn37", site_code: "vis", url: "https://www.ucpa.com/sejour/sfavisn37-ski",
  title: "Ski Pack Plein-temps", activity: "Ski alpin", level: "Ski - Initié",
  age_min: 18, age_max: 40, country: "France", resort: "Val d'Isère", region: "Alpes du Nord",
  days: 7, nights: 6, transport_included: false, list_price: 930, price: 837, discount_pct: 10,
  first_week_dm: "06/12",
};
const trek = {
  code: "paaktmm44", site_code: "ktm", url: "https://www.ucpa.com/sejour/nepal/paaktmm44-langtang",
  title: "Lacs sacrés du Langtang", activity: "Trek-Randonnée pédestre", level: "Randonnée - Niveau 3",
  age_min: 18, age_max: 55, country: null, resort: "Népal", region: "Asie",
  days: 15, nights: 12, transport_included: true, list_price: 2540, price: 2540, discount_pct: 0,
  first_week_dm: "20/02",
};

test("adding cycling changes nothing on the winter or hiking pages", () => {
  const db = open(":memory:");
  const runId = startRun(db, "fixture");
  upsert(db, runId, ski);
  upsert(db, runId, trek);
  upsertWeek(db, week(ski.code, 40, 7, 837));
  upsertWeek(db, week(trek.code, 70, 12, 1844));
  finishRun(db, runId, 2);
  const before = Object.fromEntries(["winter", "hiking"].map((section) => [section, {
    weeks: getWeeksData(db, { section }),
    filters: getFiltersData(db, { section }),
  }]));

  upsert(db, runId, parseApiItem(mtb));
  upsertWeek(db, week("sfascgr15", 200, 6, 693));
  finishRun(db, runId, 3);

  for (const section of ["winter", "hiking"]) {
    assert.deepEqual(getWeeksData(db, { section }), before[section].weeks, section);
    assert.deepEqual(getFiltersData(db, { section }), before[section].filters, section);
  }
  db.close();
});

test("the cycling page sees only cycling, with French titles and four disciplines", () => {
  const db = open(":memory:");
  const runId = startRun(db, "fixture");
  upsert(db, runId, ski);
  upsert(db, runId, trek);
  upsert(db, runId, parseApiItem(mtb));
  upsert(db, runId, parseApiItem(road));
  upsert(db, runId, parseApiItem({
    ...mtb, url: "/sejour/38012-vtt-descente", activity_name: "VTT Descente-Pilotage",
    expertise_level: "Initié VTT DH et Enduro",
    center_or_destination_name: "Alpes du Nord - Les Arcs Portes de la Vanoise",
  }));
  upsertWeek(db, week(ski.code, 40, 7, 837));
  upsertWeek(db, week(trek.code, 70, 12, 1844));
  upsertWeek(db, week("sfascgr15", 200, 6, 693));
  upsertWeek(db, week("46392", 210, 6, 657));
  upsertWeek(db, week("38012", 220, 6, 671));
  finishRun(db, runId, 5);

  const weeks = getWeeksData(db, { section: "cycling" });
  assert.deepEqual(weeks.map((row) => row.code).sort(), ["38012", "46392", "sfascgr15"]);
  assert.equal(weeks.find((row) => row.code === "46392").title, "Les grands cols des Alpes");
  assert.equal(weeks.find((row) => row.code === "46392").level, "Road cycling - Expert");

  const filters = getFiltersData(db, { section: "cycling" });
  assert.deepEqual(filters.activities, ["Mountain biking", "Downhill & enduro", "Road cycling"]);
  assert.deepEqual(filters.durationGroups, ["7-8"]);
  assert.deepEqual(Object.keys(filters.resortsByRegion), ["Northern Alps", "Southern Alps"]);
  assert.equal(getChangelogData(db, { section: "cycling" }).length, 1);
  db.close();
});

test("cycling weeks never count toward expected flight coverage", () => {
  const db = open(":memory:");
  // A road trip at a ski resort with a gateway, on dates no ski week uses.
  db.prepare(
    `INSERT INTO product (code, resort, region, activity, first_seen, last_seen)
     VALUES ('cyclefixture', 'Grand Serre Chevalier', 'Alpes du Sud', 'Vélo de route',
             datetime('now'), datetime('now'))`
  ).run();
  db.prepare(
    `INSERT INTO week
       (code, start_date, end_date, price, status, seats_left, booked, observed_at)
     VALUES ('cyclefixture', ?, ?, 600, 'Available', 5, 0, datetime('now'))`
  ).run(daysFromNow(200), daysFromNow(206));
  assert.equal(flightCoverageReport(db).expected, 0);
  db.close();
});
