import test from "node:test";
import assert from "node:assert/strict";
import {
  filterCatalog, filterFavoriteWeeks, matchesCatalogFilters,
  resolveFlightQuote, selectFlightQuote, sortCatalogForDisplay, tripTotal, applyFlightEstimates, displayPriceRange, filterByDisplayPrice, flightEstimatesByRegion,
} from "../web/src/staticCatalog.js";

const rows = [
  {
    code: "ski1", resort: "Tignes", activity_groups: ["Ski", "Ski touring"],
    tier: "Advanced", instruction_type: "full-day", start_date: "2026-12-06", price: 945,
    age_min: 18, age_max: 55,
  },
  {
    code: "snow1", resort: "Les Arcs", activity_groups: ["Snowboard"],
    tier: "Beginner", instruction_type: "half-day", start_date: "2027-01-10", price: 700,
    age_min: 18, age_max: 25,
  },
];

test("static filtering matches every hosted filter dimension", () => {
  const filters = {
    resort: ["Tignes"], activity: ["Ski touring"], tier: ["Advanced"],
    instructionType: ["full-day"], month: ["2026-12"], ageGroup: ["18-55"], minPrice: "900", maxPrice: "1000",
  };
  assert.equal(matchesCatalogFilters(rows[0], filters), true);
  assert.equal(matchesCatalogFilters(rows[1], filters), false);
  assert.deepEqual(filterCatalog(rows, filters).map((row) => row.code), ["ski1"]);
});

test("empty filters retain the complete catalogue in stable order", () => {
  assert.deepEqual(filterCatalog(rows, {}).map((row) => row.code), ["ski1", "snow1"]);
});

test("package-price filters do not include flight cost", () => {
  const withFlight = { ...rows[1], flight_price: 500 };
  assert.equal(matchesCatalogFilters(withFlight, { minPrice: "800" }), false);
});

test("age-group filtering matches UCPA's advertised brackets exactly", () => {
  assert.deepEqual(filterCatalog(rows, { ageGroup: ["18-55"] }).map((row) => row.code), ["ski1"]);
  assert.deepEqual(filterCatalog(rows, { ageGroup: ["18-25", "18-55"] }).map((row) => row.code), ["ski1", "snow1"]);
});

test("favorites can reveal a listing beyond the first 20 results", () => {
  const manyRows = Array.from({ length: 25 }, (_, index) => ({
    code: `trip${index}`,
    start_date: "2027-01-10",
  }));
  const result = filterFavoriteWeeks(manyRows, ["trip24-2027-01-10"], true);
  assert.deepEqual(result.map((row) => row.code), ["trip24"]);
});

test("flight quote selection is null-safe and always reads the early-arrival cell", () => {
  const row = {
    price: 700,
    flight_quotes: {
      de: {
        early: {
          price: 224, shuttle_price: 90, pricing_mode: "roundtrip", dep_airport: "BER",
          arr_airport: "GVA", outbound_segments: [],
        },
      },
      nl: { early: null }, // retired origin / unquoted cell
    },
  };
  assert.equal(selectFlightQuote(row).price, 224);              // defaults to "de"
  assert.equal(selectFlightQuote(row, "de").price, 224);
  assert.equal(selectFlightQuote(row, "nl"), null);            // cell not quoted
  assert.equal(selectFlightQuote(row, "uk"), null);            // group absent entirely
  assert.equal(selectFlightQuote({ price: 700 }), null);       // no flight_quotes at all
  // A retired "standard" cell is never consulted, only "early".
  assert.equal(selectFlightQuote({ flight_quotes: { de: { standard: { price: 1 } } } }), null);

  const resolved = resolveFlightQuote(row);
  assert.equal(resolved.flight_price, 224);
  assert.equal(resolved.flight_shuttle_price, 90);
  assert.equal(resolved.flight_pricing_mode, "roundtrip");
  assert.equal(resolved.flight_dep, "BER");
  assert.equal(resolved.flight_arr, "GVA");
  const unquoted = resolveFlightQuote(row, "nl");
  assert.equal(unquoted.flight_price, null);
  assert.equal(unquoted.flight_shuttle_price, null);
  assert.deepEqual(unquoted.flight_outbound_segments, []);
});

test("trip total is package + flight + shuttle, and the price sort follows it", () => {
  const withQuote = (code, start_date, price, flight, shuttle) => resolveFlightQuote({
    code, start_date, price, seats_left: 5,
    flight_quotes: { de: { early: { price: flight, shuttle_price: shuttle } } },
  });
  // a: 500 + 100 + 120 = 720; b: 500 + 150 + 30 = 680 -- b is cheaper overall
  // only once the shuttle is counted in (a is cheaper on package + flight).
  const a = withQuote("a", "2026-12-06", 500, 100, 120);
  const b = withQuote("b", "2026-12-13", 500, 150, 30);
  assert.equal(tripTotal(a), 720);
  assert.equal(tripTotal(b), 680);
  assert.deepEqual(sortCatalogForDisplay([a, b], "price_asc", true).map((row) => row.code), ["b", "a"]);
  assert.deepEqual(sortCatalogForDisplay([a, b], "price_desc", true).map((row) => row.code), ["a", "b"]);
  // Package-only sort ignores flight and shuttle (equal packages stay in order).
  assert.deepEqual(sortCatalogForDisplay([a, b], "price_asc", false).map((row) => row.code), ["a", "b"]);

  // A flight with no shuttle figure (an old quote into a since-cut airport)
  // still totals package + flight; no flight at all is the package alone.
  assert.equal(tripTotal({ price: 500, flight_price: 100, flight_shuttle_price: null }), 600);
  assert.equal(tripTotal({ price: 500, flight_price: null, flight_shuttle_price: null }), 500);
  assert.equal(tripTotal(resolveFlightQuote({ price: 500, flight_quotes: {} })), 500);
});

test("total-price sort order follows the quoted fares", () => {
  const quotes = (price) => ({ de: { early: { price } } });
  const a = { code: "a", start_date: "2026-12-06", price: 500, seats_left: 5, flight_quotes: quotes(100) };
  const b = { code: "b", start_date: "2026-12-13", price: 500, seats_left: 5, flight_quotes: quotes(300) };
  const order = (sort) => sortCatalogForDisplay(
    [b, a].map((row) => resolveFlightQuote(row)), sort, true
  ).map((row) => row.code);
  assert.deepEqual(order("price_asc"), ["a", "b"]);
  assert.deepEqual(order("price_desc"), ["b", "a"]);
});

test("a week with no flight quote yet never outranks a week with a real total, in either price direction", () => {
  const quoted = { code: "quoted", start_date: "2026-12-06", price: 900, seats_left: 5, flight_quotes: { de: { early: { price: 200 } } } };
  const unquoted = { code: "unquoted", start_date: "2026-12-13", price: 300, seats_left: 5, flight_quotes: {} };

  const order = (sort) => sortCatalogForDisplay(
    [unquoted, quoted].map((row) => resolveFlightQuote(row)), sort, true
  ).map((row) => row.code);
  // Package-only, unquoted's 300 beats quoted's 900 either direction -- but
  // with flight costs included, unquoted's real total is simply unknown, so
  // it must never look cheaper (price_asc) or pricier (price_desc) than a
  // week whose total is actually known.
  assert.deepEqual(order("price_asc"), ["quoted", "unquoted"]);
  assert.deepEqual(order("price_desc"), ["quoted", "unquoted"]);
});

test("explicit sold-out listings always sort after bookable listings", () => {
  const bookable = { code: "available", start_date: "2027-02-01", price: 1000, seats_left: 1 };
  const soldOutCheap = { code: "sold-cheap", start_date: "2026-12-01", price: 100, seats_left: 0 };
  const soldOutPricy = { code: "sold-pricy", start_date: "2027-01-01", price: 200, seats_left: 0 };

  for (const sort of ["price_asc", "price_desc", "soonest"]) {
    const result = sortCatalogForDisplay([soldOutCheap, bookable, soldOutPricy], sort, true);
    assert.equal(result[0].code, "available");
    assert.deepEqual(new Set(result.slice(1).map((row) => row.code)), new Set(["sold-cheap", "sold-pricy"]));
  }
});

test("the price filter and its bounds use the price the card shows", () => {
  const quote = (price, shuttle) => ({ de: { early: { price, shuttle_price: shuttle } } });
  const rows = [
    { code: "cheap-package", price: 600, seats_left: 5, flight_quotes: quote(300, 90) },  // total 990
    { code: "dear-package", price: 800, seats_left: 5, flight_quotes: quote(80, 90) },    // total 970
    { code: "no-flight", price: 650, seats_left: 5, flight_quotes: {} },                  // 650 either way
    { code: "sold-out", price: 100, seats_left: 0, flight_quotes: {} },
  ].map((row) => resolveFlightQuote(row));
  const codes = (list) => list.map((row) => row.code);

  // With flights in the total, "up to 980" keeps the dearer package.
  assert.deepEqual(codes(filterByDisplayPrice(rows, { minPrice: "700", maxPrice: "980" }, true)), ["dear-package"]);
  // On a page without flights the same bounds apply to the package price.
  assert.deepEqual(codes(filterByDisplayPrice(rows, { minPrice: "700", maxPrice: "980" }, false)), ["dear-package"]);
  assert.deepEqual(codes(filterByDisplayPrice(rows, { minPrice: "", maxPrice: "700" }, false)), ["cheap-package", "no-flight", "sold-out"]);
  // No bounds: nothing is filtered.
  assert.equal(filterByDisplayPrice(rows, { minPrice: "", maxPrice: "" }, true), rows);

  // Slider bounds ignore sold-out rows.
  assert.deepEqual(displayPriceRange(rows, true), { min: 650, max: 990 });
  assert.deepEqual(displayPriceRange(rows, false), { min: 600, max: 800 });
  assert.equal(displayPriceRange([], true), null);
});

test("a week with no flight quote borrows its region's typical fare", () => {
  const quoted = (code, region, out, price, shuttle) => resolveFlightQuote({
    code, region, price: 700, seats_left: 5,
    flight_quotes: { de: { early: { price, shuttle_price: shuttle, outbound_date: out, return_date: "x" } } },
  });
  const rows = [
    quoted("a", "Northern Alps", "2027-01-02", 100, 90),
    quoted("a2", "Northern Alps", "2027-01-02", 100, 90),  // same date pair: counted once
    quoted("b", "Northern Alps", "2027-01-09", 200, 90),
    quoted("c", "Northern Alps", "2027-01-16", 400, 90),
    quoted("p", "Pyrenees", "2027-01-02", 300, 60),
    resolveFlightQuote({ code: "gap", region: "Northern Alps", price: 500, seats_left: 5, flight_quotes: {} }),
    resolveFlightQuote({ code: "nowhere", region: "Jura", price: 400, seats_left: 5, flight_quotes: {} }),
  ];
  const estimates = flightEstimatesByRegion(rows);
  assert.deepEqual(estimates.get("Northern Alps"), { price: 200, shuttle: 90 });
  assert.deepEqual(estimates.get("Pyrenees"), { price: 300, shuttle: 60 });
  assert.equal(estimates.has("Jura"), false);

  const filled = new Map(applyFlightEstimates(rows, estimates).map((row) => [row.code, row]));
  assert.equal(filled.get("gap").flight_estimated, true);
  assert.equal(tripTotal(filled.get("gap")), 500 + 200 + 90);
  // A real quote is never replaced, and a region with no quotes stays unquoted.
  assert.equal(filled.get("a").flight_estimated, undefined);
  assert.equal(filled.get("nowhere").flight_price, null);
  // The estimated week now ranks by its total, ahead of dearer quoted weeks.
  const order = sortCatalogForDisplay([...filled.values()], "price_asc", true).map((row) => row.code);
  assert.ok(order.indexOf("gap") < order.indexOf("a"));
  assert.equal(order.at(-1), "nowhere");
});
