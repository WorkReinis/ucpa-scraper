import fs from "node:fs";
import path from "node:path";
import { open } from "./db.mjs";
import { getFiltersData, getWeeksData } from "./catalog.mjs";
import { DEFAULT_SECTION, SECTIONS } from "./activities.mjs";

function arg(name, fallback) {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length) ?? fallback;
}

/** Where a section's static files live: the default (winter) section keeps
 *  the original data/catalog.json + data/filters.json; every other section
 *  gets its own subfolder (data/hiking/...). web/src/api.js mirrors this. */
function sectionDataDir(baseDir, sectionId) {
  return sectionId === DEFAULT_SECTION ? baseDir : path.join(baseDir, sectionId);
}

const outDir = path.resolve(arg("out", "web/public/data"));
const summaryPath = path.resolve(arg("summary-file", ".refresh-summary.json"));
const db = open(arg("db", "ucpa.db"));

const sections = {};
let filtersForSummary;
for (const id of Object.keys(SECTIONS)) {
  const catalog = getWeeksData(db, { section: id });
  const filters = getFiltersData(db, { flightsConfigured: false, section: id });
  const dir = sectionDataDir(outDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "catalog.json"), `${JSON.stringify(catalog)}\n`);
  fs.writeFileSync(path.join(dir, "filters.json"), `${JSON.stringify(filters)}\n`);
  sections[id] = { products: new Set(catalog.map((row) => row.code)).size, listings: catalog.length };
  if (id === DEFAULT_SECTION) filtersForSummary = filters;
}

const summary = {
  products: Object.values(sections).reduce((n, s) => n + s.products, 0),
  listings: Object.values(sections).reduce((n, s) => n + s.listings, 0),
  sections,
  lastScrapedAt: filtersForSummary.lastScrapedAt,
  lastFlightsRefreshAt: filtersForSummary.lastFlightsRefreshAt,
  unknownCategoryGroups: Object.keys(filtersForSummary.unknownCategories ?? {}).length,
  flightQuota: filtersForSummary.flightQuota,
};
fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify(summary));
