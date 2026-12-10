import test from "node:test";
import assert from "node:assert/strict";
import { open } from "../src/db.mjs";
import { AIRPORT_CONFIG_KEY } from "../src/airports.mjs";
import { CHECK_THIN_AIRPORTS, runFlightRefresh, THIN_AIRPORT_EMPTY_LIMIT } from "../src/flights.mjs";

// The provider's round-trip price is already the whole bundled fare -- these
// fixtures use `price` directly as that bundle total, not a one-way half.
function itinerary(from, to, price, date, departure, arrival) {
  return {
    price,
    total_duration: 95,
    flights: [{
      departure_airport: { id: from, time: `${date} ${departure}` },
      arrival_airport: { id: to, time: `${date} ${arrival}` },
      airline: "Fixture Air",
      duration: 95,
    }],
  };
}

function daysFromNow(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function fixtureDb() {
  const db = open(":memory:");
  db.prepare(
    `INSERT INTO product (code, resort, region, first_seen, last_seen)
     VALUES ('fixture', 'Val d''Isère', 'Alpes du Nord', datetime('now'), datetime('now'))`
  ).run();
  db.prepare(
    `INSERT INTO week
       (code, start_date, end_date, price, status, seats_left, booked, observed_at)
     VALUES ('fixture', ?, ?, 700, 'Available', 5, 0, datetime('now'))`
  ).run(daysFromNow(60), daysFromNow(66));
  return db;
}

// A second gateway (pyrenees: TLS) on the same dates, so one date pair has two
// (origin group x gateway) cells and the per-cell isolation can be observed.
function addPyreneesWeek(db) {
  db.prepare(
    `INSERT INTO product (code, resort, region, first_seen, last_seen)
     VALUES ('fixture-pyr', 'Saint-Lary Soulan', 'Pyrénées', datetime('now'), datetime('now'))`
  ).run();
  db.prepare(
    `INSERT INTO week
       (code, start_date, end_date, price, status, seats_left, booked, observed_at)
     VALUES ('fixture-pyr', ?, ?, 700, 'Available', 5, 0, datetime('now'))`
  ).run(daysFromNow(60), daysFromNow(66));
}

const serpApiRaw = (best_flights) => ({
  provider: "serpapi",
  secrets: [],
  raw: { search_parameters: { engine: "google_flights" }, best_flights, other_flights: [] },
});

test("refresh recovers a cell the broad flight search omitted entirely", async () => {
  const db = fixtureDb();
  const endDate = daysFromNow(66);

  const calls = [];
  const searchProvider = async ({ originIds, destIds, outboundDate, returnDate, exhaustive }) => {
    calls.push({ originIds, destIds, outboundDate, returnDate, exhaustive });
    // The broad search comes back with flights, but none from Berlin; only
    // the deeper retry for exactly this cell finds one.
    return serpApiRaw([exhaustive
      ? itinerary("BER", "LYS", 130, outboundDate, "07:15", "08:50")
      : itinerary("AMS", "LYS", 170, outboundDate, "07:00", "08:35")]);
  };

  const summary = await runFlightRefresh({
    db,
    providerNames: ["serpapi"],
    searchProvider,
    delay: async () => {},
    // This test is about whole-cell recovery, not the separate
    // thinnest-gateway-airport pass -- the fixture's mock only ever routes
    // through LYS, which would otherwise trip that unrelated check too.
    checkThinAirports: false,
  });

  assert.equal(summary.failed, 0);
  assert.equal(summary.status, "success");
  assert.equal(summary.complete, true);
  assert.deepEqual(summary.originGroups, ["de"]);
  assert.equal(summary.modesDue, 1);
  assert.equal(summary.modesCompleted, 1);
  // 1 origin group (de) x 1 gateway x 1 arrival mode (early).
  assert.equal(summary.cellsDue, 1);
  assert.equal(summary.cellsStored, 1);
  assert.equal(summary.cellsMissing, 0);
  // One broad search, then one narrow retry for the omitted cell.
  assert.equal(summary.broadSearches, 1);
  assert.equal(summary.targetedRetries, 1);
  assert.equal(summary.recoverySearches, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((call) => call.exhaustive), [false, true]);
  assert.ok(calls.every((call) => call.originIds === "BER" && call.destIds === "GVA,LYS"));
  assert.ok(calls.every((call) => !call.originIds.includes("TLS") && !call.destIds.includes("TLS")));
  // Early arrival only: out the day before the package starts.
  assert.ok(calls.every((call) => call.outboundDate === daysFromNow(59)));
  // Every search is a genuine round trip -- returnDate always the package's
  // end date, never omitted.
  assert.ok(calls.every((call) => call.returnDate === endDate));

  const rows = db.prepare(
    `SELECT origin_group, arrival_mode, price, price_outbound, price_return, pricing_mode, config_key
     FROM v_flight_current ORDER BY origin_group, arrival_mode`
  ).all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].origin_group, "de");
  assert.equal(rows[0].arrival_mode, "early");
  assert.equal(rows[0].price, 130);
  assert.equal(rows[0].pricing_mode, "roundtrip");
  assert.ok(rows[0].price_outbound == null && rows[0].price_return == null);
  assert.equal(rows[0].config_key, AIRPORT_CONFIG_KEY);
  const freshSummary = await runFlightRefresh({
    db,
    providerNames: ["serpapi"],
    searchProvider: async () => { throw new Error("fresh quotes must not search"); },
    delay: async () => {},
  });
  assert.equal(freshSummary.status, "fresh");
  assert.equal(freshSummary.modesDue, 0);
  assert.equal(freshSummary.searched, 0);
  db.close();
});
test("one cell's failed recovery search doesn't cost every other cell in the same leg", async () => {
  // Two gateways share one date pair. The pyrenees cell is entirely absent
  // from the broad response and its own recovery search always fails -- the
  // northern-alps cell is fully healthy throughout. recoverMissingCoverage()
  // used to re-throw on any single cell's retry failure, which unwound the
  // whole function before `return covered`, discarding the healthy cell's
  // already-good price along with the failed one's. Fixed to catch per cell:
  // only pyrenees ends up unresolved, northern-alps still gets stored.
  const db = fixtureDb();
  addPyreneesWeek(db);
  let calls = 0;
  const searchProvider = async ({ destIds, outboundDate }) => {
    calls++;
    if (destIds === "TLS") throw new Error("fixture provider failure");
    return serpApiRaw([itinerary("BER", "LYS", 170, outboundDate, "07:00", "08:35")]);
  };

  const summary = await runFlightRefresh({
    db,
    providerNames: ["serpapi"],
    searchProvider,
    delay: async () => {},
    // About leg-level failure isolation, not the separate
    // thinnest-gateway-airport pass -- this fixture's LYS-only mock would
    // otherwise also trip that unrelated check for GVA.
    checkThinAirports: false,
  });

  // 1 broad round-trip search (early) + one pyrenees-only retry, which fails
  // and is isolated to pyrenees' own cell rather than aborting anything else.
  assert.equal(calls, 2);
  assert.equal(summary.failed, 1);
  assert.equal(summary.status, "partial");
  assert.equal(summary.complete, false); // failed > 0 keeps this honest, even though every cell got attempted
  assert.equal(summary.modesDue, 1);
  assert.equal(summary.modesCompleted, 1); // the leg wasn't aborted -- it ran to completion
  assert.equal(summary.cellsDue, 2);
  assert.equal(summary.cellsStored, 2); // every cell got a row, priced or not
  assert.equal(summary.cellsUnpriced, 1); // exactly the pyrenees cell
  assert.equal(summary.cellsMissing, 0); // nothing was ever abandoned outright
  assert.ok(summary.errors.every((error) => /fixture provider failure/.test(error)));

  const rows = db.prepare(
    "SELECT gateway, price FROM v_flight_current ORDER BY gateway"
  ).all();
  assert.deepEqual(rows.map((row) => [row.gateway, row.price]), [["northern-alps", 170], ["pyrenees", null]]);
  db.close();
});

test("refresh can target the Berlin origin explicitly, and rejects an unknown or retired origin id", async () => {
  const db = fixtureDb();
  const calls = [];
  const searchProvider = async ({ originIds, destIds, outboundDate, returnDate }) => {
    calls.push({ originIds, destIds, outboundDate, returnDate });
    return serpApiRaw([itinerary("BER", "LYS", 240, outboundDate, "07:30", "09:05")]);
  };

  // Retired origins (nl, uk) and an unknown id are refused before any search
  // is made, rather than quietly searching nothing or the wrong market.
  for (const id of ["uk", "nl", "nope"]) {
    await assert.rejects(
      runFlightRefresh({
        db, providerNames: ["serpapi"], originGroupIds: [id], searchProvider, delay: async () => {},
      }),
      new RegExp(`unknown flight origin group: ${id}`)
    );
  }
  assert.equal(calls.length, 0);

  const summary = await runFlightRefresh({
    db,
    providerNames: ["serpapi"],
    originGroupIds: ["de"],
    searchProvider,
    delay: async () => {},
    // About origin targeting, not the thinnest-gateway-airport pass -- this
    // fixture's minimal one-itinerary mock would otherwise trip it too.
    checkThinAirports: false,
  });

  assert.equal(summary.complete, true);
  assert.deepEqual(summary.originGroups, ["de"]);
  assert.equal(summary.cellsDue, 1);
  assert.equal(summary.cellsStored, 1);
  // One round-trip search for the one arrival mode; the broad search already
  // covers the cell, so no narrow retry is needed.
  assert.equal(calls.length, 1);
  assert.equal(summary.broadSearches, 1);
  assert.equal(summary.targetedRetries, 0);
  assert.ok(calls.every((call) => call.originIds === "BER"));
  assert.ok(calls.every((call) => !call.originIds.includes("TLS") && !call.destIds.includes("TLS")));
  const rows = db.prepare(
    "SELECT origin_group, arrival_mode, price FROM v_flight_current ORDER BY arrival_mode"
  ).all();
  assert.deepEqual(rows.map((row) => [row.origin_group, row.arrival_mode, row.price]), [["de", "early", 240]]);
  db.close();
});

test("refresh retries a deeper exact route when broad flights all miss the window", async () => {
  const db = fixtureDb();
  const calls = [];
  const searchProvider = async ({ originIds, outboundDate, exhaustive }) => {
    calls.push({ originIds, outboundDate, exhaustive });
    return serpApiRaw([exhaustive
      ? itinerary("BER", "LYS", 170, outboundDate, "07:00", "08:35")
      : itinerary("BER", "LYS", 260, outboundDate, "20:30", "22:05")]);
  };

  const summary = await runFlightRefresh({
    db,
    providerNames: ["serpapi"],
    originGroupIds: ["de"],
    searchProvider,
    delay: async () => {},
    // About the deep-window targeted retry, not the separate
    // thinnest-gateway-airport pass -- this fixture's single-itinerary mock
    // would otherwise trip that unrelated check too.
    checkThinAirports: false,
  });

  assert.equal(summary.complete, true);
  assert.equal(summary.broadSearches, 1);
  assert.equal(summary.targetedRetries, 1);
  assert.equal(summary.recoverySearches, 1);
  assert.equal(calls.filter((call) => call.exhaustive).length, 1);
  assert.equal(calls.filter((call) => !call.exhaustive).length, 1);
  const rows = db.prepare(
    "SELECT price, price_outbound, price_return, pricing_mode FROM v_flight_current ORDER BY arrival_mode"
  ).all();
  assert.deepEqual(rows.map((row) => row.price), [170]);
  assert.ok(rows.every((row) => row.price_outbound == null && row.price_return == null));
  assert.ok(rows.every((row) => row.pricing_mode === "roundtrip"));
  db.close();
});

test("a thin gateway airport recovers a real, cheaper fare the broad search dropped", async () => {
  // Mirrors the shape of the real 2026-07 measurement for Val d'Isere's
  // gateway (northern-alps: GVA, LYS): a broad multi-airport search comes back
  // dominated by one airport (LYS here), with the other (GVA) entirely absent
  // even though a real, cheaper fare exists -- confirmed live via an isolated
  // single-airport search that removed the dominant airport from competition.
  const db = fixtureDb();
  const calls = [];
  const searchProvider = async ({ originIds, destIds, outboundDate }) => {
    calls.push({ originIds, destIds, outboundDate });
    // The narrow single-airport retry this test is about: GVA, isolated.
    if (destIds === "GVA") {
      return serpApiRaw([itinerary("BER", "GVA", 230, outboundDate, "07:00", "08:35")]);
    }
    // Broad round-trip search: LYS-dominant, GVA entirely absent.
    return serpApiRaw([
      itinerary("BER", "LYS", 280, outboundDate, "08:00", "09:35"),
      itinerary("BER", "LYS", 290, outboundDate, "10:00", "11:35"),
      itinerary("BER", "LYS", 300, outboundDate, "09:00", "10:35"),
    ]);
  };

  const summary = await runFlightRefresh({
    db, providerNames: ["serpapi"], originGroupIds: ["de"], searchProvider, delay: async () => {},
    checkThinAirports: true,
  });

  assert.equal(summary.complete, true);
  // One narrow GVA retry for the one arrival mode (early).
  const narrowCalls = calls.filter((call) => call.destIds === "GVA");
  assert.equal(narrowCalls.length, 1);
  assert.equal(summary.recoverySearches, 1);

  const rows = db.prepare(
    "SELECT price, dep_airport, arr_airport, price_outbound, price_return, pricing_mode FROM v_flight_current ORDER BY arrival_mode"
  ).all();
  assert.equal(rows.length, 1);
  // 230 (recovered GVA round trip), not 280+ from the LYS-dominant broad
  // response the thin-airport pass corrected.
  assert.ok(rows.every((row) => row.price === 230));
  assert.ok(rows.every((row) => row.dep_airport === "BER" && row.arr_airport === "GVA"));
  assert.ok(rows.every((row) => row.price_outbound == null && row.price_return == null));
  assert.ok(rows.every((row) => row.pricing_mode === "roundtrip"));
  db.close();
});

test("a thin airport that keeps answering 'no flights' stops being retried for the rest of the run", async () => {
  // Five more weeks on top of the fixture's one: six date pairs, one arrival
  // mode each. Geneva has no service from this market on any of them.
  const db = fixtureDb();
  for (let week = 1; week <= 5; week++) {
    db.prepare(
      `INSERT INTO week
         (code, start_date, end_date, price, status, seats_left, booked, observed_at)
       VALUES ('fixture', ?, ?, 700, 'Available', 5, 0, datetime('now'))`
    ).run(daysFromNow(60 + 7 * week), daysFromNow(66 + 7 * week));
  }
  const calls = [];
  const searchProvider = async ({ destIds, outboundDate }) => {
    calls.push({ destIds, outboundDate });
    if (destIds === "GVA") throw new Error("Google Flights hasn't returned any results for this query.");
    return serpApiRaw([
      itinerary("BER", "LYS", 280, outboundDate, "08:00", "09:35"),
      itinerary("BER", "LYS", 290, outboundDate, "10:00", "11:35"),
      itinerary("BER", "LYS", 300, outboundDate, "09:00", "10:35"),
      itinerary("BER", "LYS", 310, outboundDate, "11:00", "12:35"),
    ]);
  };

  const summary = await runFlightRefresh({
    db, providerNames: ["serpapi"], originGroupIds: ["de"], searchProvider, delay: async () => {},
    checkThinAirports: true,
  });

  // THIN_AIRPORT_EMPTY_LIMIT empty answers, then no more: 2 Geneva searches
  // instead of 6.
  assert.equal(calls.filter((call) => call.destIds === "GVA").length, THIN_AIRPORT_EMPTY_LIMIT);
  assert.equal(summary.thinAirportRetriesSkipped, 6 - THIN_AIRPORT_EMPTY_LIMIT);
  // Every cell still got its broad-search price.
  assert.equal(summary.cellsStored, 6);
  assert.equal(summary.cellsUnpriced, 0);
  db.close();
});

test("the thin-airport pass is off unless asked for", async () => {
  const db = fixtureDb();
  const calls = [];
  const searchProvider = async ({ destIds, outboundDate }) => {
    calls.push({ destIds });
    return serpApiRaw([itinerary("BER", "GVA", 280, outboundDate, "08:00", "09:35")]);
  };

  const summary = await runFlightRefresh({
    db, providerNames: ["serpapi"], originGroupIds: ["de"], searchProvider, delay: async () => {},
    // No checkThinAirports: the default (CHECK_THIN_AIRPORTS) is off.
  });

  assert.equal(CHECK_THIN_AIRPORTS, false);
  assert.equal(summary.complete, true);
  assert.equal(summary.recoverySearches, 0);
  // LYS is absent from the response, so the pass would have retried it alone.
  assert.deepEqual(calls.map((call) => call.destIds), ["GVA,LYS"]);
  db.close();
});

test("the provider's own count of searches left overrides a full ledger", async () => {
  const db = fixtureDb();
  // A ledger that looks spent: 225 attempts this month, most never billed.
  const month = new Date().toISOString().slice(0, 7);
  const insert = db.prepare(
    `INSERT INTO flight_search (outbound_date, return_date, attempted_at, week_key, billing_month, status, provider, config_key)
     VALUES ('2000-01-01', '2000-01-08', datetime('now'), 'old', ?, 'failed', 'serpapi', 'old')`
  );
  for (let i = 0; i < 225; i++) insert.run(month);
  const calls = [];
  const searchProvider = async ({ destIds, outboundDate }) => {
    calls.push(destIds);
    return {
      provider: "serpapi",
      secrets: [],
      raw: {
        search_parameters: { engine: "google_flights" },
        best_flights: [itinerary("BER", "GVA", 280, outboundDate, "08:00", "09:35")],
        other_flights: [],
      },
    };
  };
  const run = (accountStatus) => runFlightRefresh({
    db, providerNames: ["serpapi"], searchProvider, delay: async () => {}, checkThinAirports: false, accountStatus,
  });

  // Ledger only: nothing may be searched.
  const blocked = await run(undefined);
  assert.equal(calls.length, 0);
  assert.equal(blocked.quotaSource, "ledger");

  // The account has only the reserve left: still nothing.
  const reserved = await run(async () => ({ searchesLeft: 10 }));
  assert.equal(calls.length, 0);
  assert.equal(reserved.quotaSource, "account");

  // The account endpoint failing falls back to the ledger.
  const failed = await run(async () => { throw new Error("HTTP 500"); });
  assert.equal(calls.length, 0);
  assert.equal(failed.quotaSource, "ledger");

  // 62 really left: the search goes ahead.
  const allowed = await run(async () => ({ searchesLeft: 62 }));
  assert.equal(calls.length, 1);
  assert.equal(allowed.quotaSource, "account");
  assert.equal(allowed.cellsStored, 1);
  db.close();
});

test("SerpApi's own exhaustion response suppresses retries for the billing month", async () => {
  const db = fixtureDb();
  let calls = 0;
  await runFlightRefresh({
    db,
    providerNames: ["serpapi"],
    originGroupIds: ["de"],
    searchProvider: async () => {
      calls++;
      throw new Error("Your account has run out of searches.");
    },
    delay: async () => {},
  });
  assert.equal(calls, 1);

  const second = await runFlightRefresh({
    db,
    providerNames: ["serpapi"],
    originGroupIds: ["de"],
    searchProvider: async () => {
      calls++;
      throw new Error("exhausted provider must not be retried");
    },
    delay: async () => {},
  });
  assert.equal(calls, 1);
  assert.equal(second.quotaUsed, 225);
  assert.equal(second.quotaRemaining, 0);
  db.close();
});
