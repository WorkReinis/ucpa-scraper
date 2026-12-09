import test from "node:test";
import assert from "node:assert/strict";
import {
  activityFilterFromUrl, isOutOfScope, listingApiUrl, parseApiItem,
  repairRegionFromHistory,
} from "../src/listing.mjs";
import { productIssues } from "../src/validation.mjs";
import { parseCard, productCodeFromUrl } from "../src/parse.mjs";

// Shape copied from a real /api/products item, trimmed to the fields the
// mapping reads.
const item = {
  url: "/sejour/sfavisn37-ski-pack-plein-temps-vacances",
  product_name: "Ski Pack Plein-temps",
  product_age_min: 18,
  product_age_max: 40,
  product_days_duration_including_transportation: 7,
  product_nights_duration: 6,
  expertise_level: "Ski - initié à expert",
  center_or_destination_name: "France - Val d'Isère",
  geographical_landscape: "Alpes du Nord",
  activity_name: "Ski alpin",
  price: 837,
  prediscountPrice: 930,
  discount_percentage: 10,
  transport_included: 0,
  start_date: "29/11",
};

test("a listing URL becomes the duration/activity filter behind it", () => {
  assert.deepEqual(
    activityFilterFromUrl("https://www.ucpa.com/activites/semaine/sejour-ski-alpin"),
    { duration: "semaine", activity: "ski-alpin" }
  );
  const url = listingApiUrl({ duration: "semaine", activity: "ski-alpin", start: 9 });
  const filters = JSON.parse(decodeURIComponent(new URL(url).searchParams.get("filters")));
  assert.deepEqual(filters.duration, ["semaine"]);
  assert.deepEqual(filters.activity_label, ["ski-alpin"]);
  assert.equal(new URL(url).searchParams.get("start"), "9");
  assert.throws(() => activityFilterFromUrl("https://www.ucpa.com/activites"), /cannot derive/);
});

test("a listing URL without a duration filters on activity alone", () => {
  assert.deepEqual(
    activityFilterFromUrl("https://www.ucpa.com/activites/sejour-trek-randonnee-pedestre"),
    { duration: null, activity: "trek-randonnee-pedestre" }
  );
  const url = listingApiUrl({ duration: null, activity: "trek-randonnee-pedestre" });
  const filters = JSON.parse(decodeURIComponent(new URL(url).searchParams.get("filters")));
  assert.equal("duration" in filters, false);
  assert.deepEqual(filters.activity_label, ["trek-randonnee-pedestre"]);
});

test("an API item maps to a product row the catalogue already accepts", () => {
  const row = parseApiItem(item);
  assert.deepEqual(productIssues(row), []);
  assert.equal(row.code, "sfavisn37");
  assert.equal(row.url, "https://www.ucpa.com/sejour/sfavisn37-ski-pack-plein-temps-vacances");
  // Only the country prefix is stripped, and the landscape is its own field.
  assert.equal(row.resort, "Val d'Isère");
  assert.equal(row.region, "Alpes du Nord");
  assert.equal(row.transport_included, false);
});

test("resort names keep the spaced hyphens they contain", () => {
  for (const [destination, resort] of [
    ["France - Argentière - Vallée du Mont Blanc", "Argentière - Vallée du Mont Blanc"],
    ["France - Les Contamines - Pays du Mont Blanc", "Les Contamines - Pays du Mont Blanc"],
    ["Queyras", "Queyras"], // no country prefix at all
  ]) {
    assert.equal(parseApiItem({ ...item, center_or_destination_name: destination }).resort, resort);
  }
});

test("the region-prefixed destination shape (landscape = country) is parsed", () => {
  const cases = [
    ["Alpes du Nord - Val d'Isère", "Alpes du Nord", "Val d'Isère"],
    ["Alpes du Nord - Argentière - Vallée du Mont Blanc", "Alpes du Nord", "Argentière - Vallée du Mont Blanc"],
    ["Pyrénées - Guchen - Vallée de Saint-Lary", "Pyrénées", "Guchen - Vallée de Saint-Lary"],
  ];
  for (const [destination, region, resort] of cases) {
    const row = parseApiItem({ ...item, center_or_destination_name: destination, geographical_landscape: "France" });
    assert.equal(row.region, region);
    assert.equal(row.resort, resort);
    assert.deepEqual(productIssues(row), []);
  }
  // A bare destination nobody has mapped + country-only landscape: no region,
  // so it is quarantined (or repaired from history) rather than stored as
  // region "France".
  const bare = parseApiItem({ ...item, center_or_destination_name: "Morvan", geographical_landscape: "France" });
  assert.equal(bare.region, null);
  assert.equal(bare.resort, "Morvan");
  // A mapped one gets its region.
  const queyras = parseApiItem({ ...item, center_or_destination_name: "Queyras", geographical_landscape: "France" });
  assert.equal(queyras.region, "Alpes du Sud");
  assert.equal(queyras.resort, "Queyras");
});

test("cent-precision fares are rounded to whole euros before storage", () => {
  const row = parseApiItem({ ...item, price: 859.5, prediscountPrice: 955.01 });
  assert.equal(row.price, 860);
  assert.equal(row.list_price, 956);
  assert.deepEqual(productIssues(row), []);
});

test("a product URL separated by a slash still yields its code", () => {
  // /sejour/44103/revival-monoski-vacances -- a hyphen-only pattern drops these.
  const row = parseApiItem({ ...item, url: "/sejour/44103/revival-monoski-vacances" });
  assert.equal(row.code, "44103");
  assert.equal(parseApiItem({ ...item, url: "/about/who-we-are" }), null);
});

test("the product code is the first code-like segment, past any resort folder", () => {
  // Plain /sejour/{code}-{slug}.
  assert.equal(productCodeFromUrl("/sejour/sfaargn53-simplon-vacances"), "sfaargn53");
  assert.equal(
    productCodeFromUrl("https://www.ucpa.com/sejour/sfaargn53-simplon-vacances?x=1#dates"),
    "sfaargn53"
  );
  // /sejour/{resort}/{code}-{slug}: the first segment is a resort folder, and
  // reading it as the code recorded this product as "grand".
  const adapted = "https://www.ucpa.com/sejour/grand-serre-chevalier/47216-sejour-adapte-ski-plein-temps-vacances";
  assert.equal(productCodeFromUrl(adapted), "47216");
  assert.equal(parseApiItem({ ...item, url: adapted.replace("https://www.ucpa.com", "") }).code, "47216");
  assert.equal(parseApiItem({ ...item, url: "/sejour/sfaargn53-simplon-vacances" }).code, "sfaargn53");
  // /sejour/{code}/{slug} still works: the slug segment carries no code.
  assert.equal(productCodeFromUrl("/sejour/44103/revival-monoski-vacances"), "44103");
  // A "/" inside the slug doesn't move the code (both live).
  assert.equal(productCodeFromUrl("/sejour/12909-biathlon-/ski-alpin-vacances"), "12909");
  assert.equal(
    productCodeFromUrl("/sejour/sfavisn09-snowboard-hors-piste-expert-/-splitboard-vacances"),
    "sfavisn09"
  );
  // No code anywhere -> null, never a slug word.
  assert.equal(productCodeFromUrl("/sejour/grand-serre-chevalier/sejour-adapte"), null);
  assert.equal(productCodeFromUrl("/activites/semaine/sejour-ski-alpin"), null);
});

test("listing cards use the same code extraction", () => {
  const text = "Séjour adapté Ski plein temps 18 - 40 ans France Alpes du Sud Grand Serre Chevalier Ski alpin";
  assert.equal(
    parseCard("/sejour/grand-serre-chevalier/47216-sejour-adapte-ski-plein-temps-vacances", text)?.code,
    "47216"
  );
  assert.equal(parseCard("/sejour/sfaargn53-simplon-vacances", text)?.code, "sfaargn53");
});

test("family stays are out of scope, adult stays are not", () => {
  assert.equal(isOutOfScope(parseApiItem({ ...item, product_age_min: 3, product_age_max: 77 })), true);
  assert.equal(isOutOfScope(parseApiItem(item)), false);
  // Out of scope is not the same as malformed: the row itself is still valid.
  const family = parseApiItem({ ...item, product_age_min: 3, product_age_max: 77 });
  assert.deepEqual(productIssues(family), []);
});

test("a generic region is repaired only from an unchanged trusted product", () => {
  const row = parseApiItem({ ...item, geographical_landscape: "FRANCE" });
  const repaired = repairRegionFromHistory(row, {
    resort: row.resort, region: "Alpes du Nord",
  });
  assert.equal(repaired.row.region, "Alpes du Nord");
  assert.equal(repaired.repair.rawRegion, "FRANCE");
  assert.deepEqual(productIssues(repaired.row), []);

  const moved = repairRegionFromHistory(row, {
    resort: "Tignes", region: "Alpes du Nord",
  });
  assert.equal(moved.row.region, "FRANCE");
  assert.equal(moved.repair, null);

  const untrusted = repairRegionFromHistory(row, {
    resort: row.resort, region: "FRANCE",
  });
  assert.equal(untrusted.row.region, "FRANCE");
  assert.equal(untrusted.repair, null);
});

// Shape copied from a real hiking /api/products item.
const trek = {
  url: "/sejour/nepal/paaktmm44-lacs-sacres-du-langtangcopy-circuit",
  product_name: "Lacs sacrés du Langtang - Février à mai 27",
  product_age_min: 18,
  product_age_max: 55,
  product_days_duration_including_transportation: 15,
  product_nights_duration: 12,
  expertise_level: "Randonnée - Niveau 3",
  center_or_destination_name: "Népal",
  geographical_landscape: "Asie",
  activity_name: "Trek-Randonnée pédestre",
  price: 2540,
  prediscountPrice: 2540,
  discount_percentage: 0,
  transport_included: 1,
  start_date: "20/02",
};

test("a destination slug before the code no longer becomes the code", () => {
  // Before: every one of these read as the slug ("nepal", "grand", "cape"),
  // so distinct products collapsed into one.
  for (const [url, code] of [
    ["/sejour/nepal/paaktmm44-lacs-sacres-du-langtangcopy-circuit", "paaktmm44"],
    ["/sejour/grand-serre-chevalier/47216-sejour-adapte-ski-plein-temps-vacances", "47216"],
    ["/sejour/afrique-du-sud-cape-town/paalcpx10-kitesurf-and-decouverte-vie-sauvage-vacances", "paalcpx10"],
    // Shapes that already worked keep exactly the same code (it's the key).
    ["/sejour/sfavisn37-ski-pack-plein-temps-vacances", "sfavisn37"],
    ["/sejour/44103/revival-monoski-vacances", "44103"],
    ["/sejour/sfaslan07-snowboard-4061m-vacances", "sfaslan07"],
  ]) {
    assert.equal(parseApiItem({ ...item, url }).code, code, url);
  }
  // Kids' pages end in /colos; the trailing folder doesn't confuse it.
  assert.equal(parseApiItem({ ...item, url: "/sejour/sfjtig123-ski-summer-camp-vacances/colos" }).code, "sfjtig123");
  // UCPA's CMS publishes some pages with a literal "null" for the code.
  assert.equal(parseApiItem({ ...item, url: "/sejour/null-pyrenees-sauvages-vacances" }), null);
  assert.equal(parseApiItem({ ...item, url: "/sejour/forio/null-farandole-italienne-8j-vacances/colos" }), null);
});

test("a trek abroad maps to its continent and destination", () => {
  const row = parseApiItem(trek);
  assert.deepEqual(productIssues(row), []);
  assert.equal(row.code, "paaktmm44");
  assert.equal(row.region, "Asie");
  assert.equal(row.resort, "Népal");
  assert.equal(row.country, null);
  assert.equal(row.activity, "Trek-Randonnée pédestre");
});

test("French hiking destinations resolve to a region", () => {
  for (const [destination, region, resort] of [
    ["Massif Central  - Les Monts du Cantal", "Massif Central", "Les Monts du Cantal"],
    ["Provence - Côte d'Azur - Sormiou", "Provence - Côte d'Azur", "Sormiou"],
    ["Paris - Ile de France - Bois-le-Roi", "Paris - Ile de France", "Bois-le-Roi"],
    ["Pyrénées", "Pyrénées", "Pyrénées"],
    ["Vercors", "Alpes du Nord", "Vercors"],
    ["Alpes du Sud - Grand Serre Chevalier", "Alpes du Sud", "Grand Serre Chevalier"],
  ]) {
    const row = parseApiItem({
      ...trek, url: "/sejour/43328-rando", center_or_destination_name: destination,
      geographical_landscape: "France",
    });
    assert.equal(row.region, region, destination);
    assert.equal(row.resort, resort, destination);
    assert.equal(row.country, "France");
    assert.deepEqual(productIssues(row), [], destination);
  }
});

test("a scoped source keeps only its main activity", () => {
  const hiking = { mainActivities: ["Trek-Randonnée pédestre"] };
  assert.equal(isOutOfScope(parseApiItem(trek), hiking), false);
  // A diving trip that merely includes a hike day comes back from the same
  // listing; it is out of scope, not malformed.
  const diving = parseApiItem({ ...trek, activity_name: "Plongée" });
  assert.equal(isOutOfScope(diving, hiking), true);
  // Unscoped sources (the ski ones) are unaffected.
  assert.equal(isOutOfScope(diving), false);
  // Adults only still applies.
  assert.equal(isOutOfScope(parseApiItem({ ...trek, product_age_min: 14 }), hiking), true);
});
