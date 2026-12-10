import test from "node:test";
import assert from "node:assert/strict";
import { open, insertFlightPrice } from "../src/db.mjs";
import { AIRPORT_CONFIG_KEY } from "../src/airports.mjs";
import { flightCoverageReport } from "../src/validate-airports.mjs";
import { getWeeksData } from "../src/catalog.mjs";

function daysFromNow(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

test("coverage report distinguishes current cells, legacy fallbacks, and missing cells", () => {
  const db = open(":memory:");
  // Three weeks of one Alpes du Nord resort. Berlin ("de") is the only origin
  // and "early" the only arrival mode, so each week is exactly one expected
  // cell: one quoted under the current policy, one only with a legacy
  // fallback, one with nothing at all.
  const weeks = [60, 67, 74].map((offset) => ({
    start: daysFromNow(offset), early: daysFromNow(offset - 1), end: daysFromNow(offset + 6),
  }));
  const [current, legacy] = weeks;
  db.prepare(
    `INSERT INTO product (code, resort, region, first_seen, last_seen)
     VALUES ('fixture', 'Valloire', 'Alpes du Nord', datetime('now'), datetime('now'))`
  ).run();
  for (const { start, end } of weeks) {
    db.prepare(
      `INSERT INTO week
         (code, start_date, end_date, price, status, seats_left, booked, observed_at)
       VALUES ('fixture', ?, ?, 700, 'Available', 5, 0, datetime('now'))`
    ).run(start, end);
  }

  insertFlightPrice(db, {
    origins: "BER", dests: "GVA,LYS", gateway: "northern-alps",
    origin_group: "de", arrival_mode: "early", provider: "serpapi",
    config_key: AIRPORT_CONFIG_KEY, outbound_date: current.early, return_date: current.end,
    price: 180, pricing_mode: "roundtrip", dep_airport: "BER", arr_airport: "LYS",
    airline: "Fixture Air", stops: 0, duration_min: 95, details_scope: "both",
    outbound_segments: [{ departure_at: `${current.early} 08:00`, arrival_at: `${current.early} 09:35` }],
    return_dep_airport: "LYS", return_arr_airport: "BER", return_airline: "Fixture Air",
    return_stops: 0, return_duration_min: 95,
    return_segments: [{ departure_at: `${current.end} 14:00`, arrival_at: `${current.end} 15:35` }],
    candidate_count: 3, window_dropped: 0, date_dropped: 0, stops_dropped: 0,
    return_candidate_count: 2, return_window_dropped: 0, return_date_dropped: 0,
    return_stops_dropped: 0,
  });
  insertFlightPrice(db, {
    origins: "BER", dests: "GVA,LYS", gateway: "northern-alps",
    origin_group: "de", arrival_mode: "early", provider: "serpapi",
    config_key: "legacy", outbound_date: legacy.early, return_date: legacy.end,
    price: 190, pricing_mode: "legacy", dep_airport: "BER", arr_airport: "LYS",
    airline: "Fixture Air", stops: 0, duration_min: 95, details_scope: "outbound",
    outbound_segments: [{ departure_at: `${legacy.early} 08:00`, arrival_at: `${legacy.early} 09:35` }],
  });
  // A quote from the retired Netherlands origin / standard arrival mode must
  // not count towards (or inflate) Berlin's coverage of the first week.
  insertFlightPrice(db, {
    origins: "AMS,RTM", dests: "GVA,LYS", gateway: "northern-alps",
    origin_group: "nl", arrival_mode: "standard", provider: "serpapi",
    config_key: AIRPORT_CONFIG_KEY, outbound_date: current.start, return_date: current.end,
    price: 150, pricing_mode: "roundtrip", dep_airport: "AMS", arr_airport: "LYS",
    airline: "Fixture Air", stops: 0, duration_min: 95, details_scope: "both",
    outbound_segments: [{ departure_at: `${current.start} 08:00`, arrival_at: `${current.start} 09:35` }],
    return_dep_airport: "LYS", return_arr_airport: "AMS",
  });

  const report = flightCoverageReport(db);
  assert.deepEqual(report.originGroups, ["de"]);
  // 3 weeks x 1 gateway x 1 origin group x 1 arrival mode.
  assert.equal(report.expected, 3);
  assert.equal(report.current, 1);
  assert.equal(report.priced, 1);
  assert.equal(report.missing, 2);
  assert.equal(report.legacyFallbacks, 1);
  assert.equal(report.invalidDateCells, 0);
  assert.equal(report.excessiveStopCells, 0);
  assert.equal(report.complete, false);
  db.close();
});

test("catalogue quotes carry the assumed shuttle cost for the airport they land at", () => {
  const db = open(":memory:");
  const insertWeek = (code, resort, region, offset) => {
    db.prepare(
      `INSERT INTO product (code, resort, region, first_seen, last_seen)
       VALUES (?, ?, ?, datetime('now'), datetime('now'))`
    ).run(code, resort, region);
    db.prepare(
      `INSERT INTO week
         (code, start_date, end_date, price, status, seats_left, booked, observed_at)
       VALUES (?, ?, ?, 700, 'Available', 5, 0, datetime('now'))`
    ).run(code, daysFromNow(offset), daysFromNow(offset + 6));
    return { early: daysFromNow(offset - 1), end: daysFromNow(offset + 6) };
  };
  const quote = (dates, gateway, dests, arr, price) => insertFlightPrice(db, {
    origins: "BER", dests, gateway, origin_group: "de", arrival_mode: "early",
    provider: "serpapi", config_key: AIRPORT_CONFIG_KEY,
    outbound_date: dates.early, return_date: dates.end,
    price, pricing_mode: "roundtrip", dep_airport: price == null ? null : "BER",
    arr_airport: arr, airline: null, stops: null, duration_min: null, details_scope: "both",
    return_dep_airport: arr, return_arr_airport: price == null ? null : "BER",
  });
  const north = insertWeek("north", "Valloire", "Alpes du Nord", 60);
  const south = insertWeek("south", "Serre Chevalier", "Alpes du Sud", 67);
  const pyr = insertWeek("pyr", "Saint-Lary Soulan", "Pyrénées", 74);
  const none = insertWeek("none", "Tignes", "Alpes du Nord", 81);
  quote(north, "northern-alps", "GVA,LYS", "GVA", 250);   // 3.0h -> 90
  quote(south, "southern-alps", "TRN,MRS,GVA,LYS", "MRS", 260); // 3.25h -> 100
  quote(pyr, "pyrenees", "TLS", "TLS", 210);              // 2.0h -> 60
  quote(none, "northern-alps", "GVA,LYS", null, null);    // searched, nothing viable
  // An archived origin's quote, fetched under an older policy and landing at
  // an airport since cut from the gateway: still displayed, frozen as stored.
  insertFlightPrice(db, {
    origins: "LHR,LGW,LTN,STN", dests: "GNB,GVA,LYS", gateway: "northern-alps", origin_group: "uk",
    arrival_mode: "early", provider: "serpapi", config_key: "an-older-policy",
    outbound_date: north.early, return_date: north.end,
    price: 110, pricing_mode: "roundtrip", dep_airport: "LGW", arr_airport: "GNB",
    airline: null, stops: null, duration_min: null, details_scope: "both",
    return_dep_airport: "GNB", return_arr_airport: "LGW",
  });

  const weeks = new Map(getWeeksData(db).map((row) => [row.code, row]));
  const early = (code) => weeks.get(code).flight_quotes.de.early;
  // Berlin first, then the archived origins that are displayed but not refreshed.
  assert.deepEqual(Object.keys(weeks.get("north").flight_quotes), ["de", "nl", "uk"]);
  assert.deepEqual(Object.keys(weeks.get("north").flight_quotes.de), ["early"]);
  assert.equal(weeks.get("north").flight_quotes.uk.early.price, 110);
  assert.equal(weeks.get("north").flight_quotes.uk.early.shuttle_price, 70);
  assert.equal(weeks.get("north").flight_quotes.nl.early, null);
  assert.equal(early("north").shuttle_price, 90);
  assert.equal(early("south").shuttle_price, 100);
  assert.equal(early("pyr").shuttle_price, 60);
  // No priced flight means no landing airport, so no shuttle either.
  assert.equal(early("none").price, null);
  assert.equal(early("none").shuttle_price, null);
  db.close();
});

test("hiking weeks never count toward expected flight coverage", () => {
  const db = open(":memory:");
  const start = daysFromNow(120);
  const end = daysFromNow(124);
  // A trek in a gateway-mapped region on dates no ski week uses: if hiking
  // reached the planner, this would add expected cells (and searches).
  db.prepare(
    `INSERT INTO product (code, resort, region, activity, first_seen, last_seen)
     VALUES ('trekfixture', 'Vercors', 'Alpes du Nord', 'Trek-Randonnée pédestre',
             datetime('now'), datetime('now'))`
  ).run();
  db.prepare(
    `INSERT INTO week
       (code, start_date, end_date, price, status, seats_left, booked, observed_at)
     VALUES ('trekfixture', ?, ?, 600, 'Available', 5, 0, datetime('now'))`
  ).run(start, end);

  const report = flightCoverageReport(db);
  assert.equal(report.expected, 0);
  db.close();
});
