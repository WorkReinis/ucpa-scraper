import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { open } from "./db.mjs";
import { getFiltersData, getWeeksData } from "./catalog.mjs";
import { filterCatalog } from "../web/src/staticCatalog.js";
import { DEFAULT_SECTION, SECTIONS } from "./activities.mjs";

const baseDir = path.resolve(process.argv[2] ?? "web/public/data");
const db = open(process.argv[3] ?? "ucpa.db");

// Same per-section layout as src/export-static.mjs.
const sectionDataDir = (id) => (id === DEFAULT_SECTION ? baseDir : path.join(baseDir, id));

const winterFilterCases = [
  { activity: ["Ski touring"] },
  { tier: ["Advanced"] },
  { resort: ["Tignes"] },
  { instructionType: ["Full coaching"] },
  { ageGroup: ["18-25"] },
  { month: ["2027-01"] },
  { month: ["2027-03"], week: ["2027-03-22..2027-03-28"] },
  { month: ["2027-03", "2027-04"], week: ["2027-03-22..2027-03-28"] },
  { minElevation: "2150" },
  { minElevation: "2450", month: ["2027-04"] },
  { minPrice: "700", maxPrice: "900" },
  { activity: ["Snowboard"], tier: ["Beginner"], month: ["2026-12"] },
];
const sectionFilterCases = {
  winter: winterFilterCases,
  hiking: [
    { tier: ["Intermediate"] },
    { resort: ["Népal"] },
    { month: ["2027-07"] },
    { minPrice: "300", maxPrice: "800" },
    { ageGroup: ["18-55"] },
    { duration: ["5-6", "17-"] },
    { duration: ["7-8"], month: ["2027-07"] },
  ],
  cycling: [
    { activity: ["Road cycling"] },
    { activity: ["Mountain biking", "Downhill & enduro"] },
    { tier: ["Expert"] },
    { resort: ["Grand Serre Chevalier"] },
    { month: ["2027-07"] },
    { minPrice: "500", maxPrice: "700" },
    { duration: ["2-4", "5-6"] },
    { activity: ["Mountain biking"], tier: ["Intermediate"], duration: ["7-8"] },
  ],
};

for (const id of Object.keys(SECTIONS)) {
  const dir = sectionDataDir(id);
  const staticCatalog = JSON.parse(fs.readFileSync(path.join(dir, "catalog.json"), "utf8"));
  const staticFilters = JSON.parse(fs.readFileSync(path.join(dir, "filters.json"), "utf8"));
  assert.deepEqual(staticCatalog, getWeeksData(db, { section: id }), `${id} catalog.json differs from the live API query`);
  assert.deepEqual(
    staticFilters,
    getFiltersData(db, { flightsConfigured: false, section: id }),
    `${id} filters.json differs from the live API query`
  );
  for (const filters of sectionFilterCases[id] ?? []) {
    assert.deepEqual(
      filterCatalog(staticCatalog, filters),
      getWeeksData(db, { ...filters, section: id }),
      `${id}: static filtering differs for ${JSON.stringify(filters)}`
    );
  }
  console.log(`static parity verified (${id}): ${staticCatalog.length} listings`);
}
