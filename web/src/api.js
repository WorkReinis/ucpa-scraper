import { filterCatalog } from "./staticCatalog";

const BASE = "/api";
const STATIC_DATA = import.meta.env.VITE_STATIC_DATA === "1";
const STATIC_BASE = `${import.meta.env.BASE_URL}data`;
// One cache per page section. The winter page keeps the original data/
// files; every other section lives in data/{section}/ (src/export-static.mjs).
const staticCatalogPromises = new Map();
const staticFiltersPromises = new Map();
const DEFAULT_SECTION = "winter";

function staticDir(section) {
  return section === DEFAULT_SECTION ? STATIC_BASE : `${STATIC_BASE}/${section}`;
}

function cachedJson(cache, section, file) {
  if (!cache.has(section)) {
    cache.set(section, fetch(`${staticDir(section)}/${file}`).then((res) => {
      if (!res.ok) throw new Error(`GET static ${section} ${file} -> ${res.status}`);
      return res.json();
    }));
  }
  return cache.get(section);
}

function qs(params) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    // false is a real, meaningful "not set" for checkbox filters.
    // -- skip it like the other empty values, and stringify true as "1" to
    // match what the server actually checks for (src/server.mjs). Without
    // this, URLSearchParams.set() stringifies a JS `true` as the literal
    // text "true", which the server's `=== "1"` check silently never matches.
    if (v == null || v === "" || v === false || (Array.isArray(v) && v.length === 0)) continue;
    if (Array.isArray(v)) v.forEach((x) => s.append(k, x));
    else s.set(k, v === true ? "1" : v);
  }
  return s.toString();
}

export async function getFilters(section = DEFAULT_SECTION) {
  if (STATIC_DATA) return cachedJson(staticFiltersPromises, section, "filters.json");
  const res = await fetch(`${BASE}/filters?${qs({ section: section === DEFAULT_SECTION ? null : section })}`);
  if (!res.ok) throw new Error(`GET /filters -> ${res.status}`);
  return res.json();
}

export async function getWeeks(filters, section = DEFAULT_SECTION) {
  if (STATIC_DATA) {
    return filterCatalog(await cachedJson(staticCatalogPromises, section, "catalog.json"), filters);
  }
  const res = await fetch(`${BASE}/weeks?${qs({ ...filters, section: section === DEFAULT_SECTION ? null : section })}`);
  if (!res.ok) throw new Error(`GET /weeks -> ${res.status}`);
  return res.json();
}
