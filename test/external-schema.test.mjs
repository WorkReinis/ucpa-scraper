import test from "node:test";
import assert from "node:assert/strict";
import {
  cellNeedsTargetedRetry, combineDirections, mergeOriginCoverage,
  originGroupsMissingCoverage, parseFlightResponse, thinnestGatewayAirport,
} from "../src/flights.mjs";
import { AIRPORT_GATEWAYS, ORIGIN_GROUPS } from "../src/airports.mjs";

test("flight parser preserves every segment and airline of the chosen one-way", () => {
  const row = parseFlightResponse({
    search_parameters: { engine: "google_flights" },
    best_flights: [{
      price: 174.2,
      total_duration: 155,
      flights: [
        {
          departure_airport: { id: "BER", time: "2026-12-05 08:00" },
          arrival_airport: { id: "CDG", time: "2026-12-05 09:20" },
          airline: "Lufthansa", flight_number: "LH123", duration: 80,
        },
        {
          departure_airport: { id: "CDG", time: "2026-12-05 10:00" },
          arrival_airport: { id: "LYS", time: "2026-12-05 11:15" },
          airline: "Air France", flight_number: "AF456", duration: 75,
        },
      ],
    }],
  }, { outboundDate: "2026-12-05", returnDate: "2026-12-12" });

  assert.equal(row.price, 175);
  assert.equal(row.airline, "Lufthansa + Air France");
  assert.equal(row.segments.length, 2);
  assert.equal(row.direction, "outbound");
  assert.equal(row.candidate_count, 1);
});

test("flight parser rejects overnight arrivals and itineraries with more than one stop", () => {
  const response = {
    search_parameters: { engine: "google_flights" },
    best_flights: [
      itineraryFor("BER", "LYS", 90, "2026-12-05 14:30", "2026-12-06 09:10"),
      {
        price: 100,
        total_duration: 300,
        flights: [
          ...itineraryFor("BER", "CDG", 100, "2026-12-05 07:00", "2026-12-05 08:00").flights,
          ...itineraryFor("CDG", "FRA", 100, "2026-12-05 09:00", "2026-12-05 10:00").flights,
          ...itineraryFor("FRA", "LYS", 100, "2026-12-05 11:00", "2026-12-05 12:00").flights,
        ],
      },
      itineraryFor("BER", "LYS", 130, "2026-12-05 08:00", "2026-12-05 09:35"),
    ],
  };
  const row = parseFlightResponse(response, {
    outboundDate: "2026-12-05", returnDate: "2026-12-12",
    gateway: "northern-alps", dests: ["GVA", "LYS"],
  });
  assert.equal(row.price, 130);
  assert.equal(row.candidate_count, 3);
  assert.equal(row.date_dropped, 1);
  assert.equal(row.stops_dropped, 1);
  assert.equal(row.window_dropped, 0);
});

test("missing origin markets are identified and recovered without replacing covered cells", () => {
  // originGroupsMissingCoverage/mergeOriginCoverage take their groups as
  // arguments, so this keeps exercising multi-market recovery with synthetic
  // groups even though only Berlin ("de") is configured now.
  const gateways = [{ id: "northern-alps" }, { id: "pyrenees" }];
  const groups = [
    { id: "nl" },
    { id: "uk" },
    { id: "ch" },
  ];
  const broad = new Map([
    ["nl|northern-alps", { candidate_count: 2, price: 90 }],
    ["nl|pyrenees", { candidate_count: 1, price: 120 }],
    ["uk|northern-alps", { candidate_count: 3, price: 70 }],
    ["uk|pyrenees", { candidate_count: 1, price: 110 }],
    ["ch|northern-alps", { candidate_count: 0, price: null }],
    ["ch|pyrenees", { candidate_count: 0, price: null }],
  ]);

  assert.deepEqual(originGroupsMissingCoverage(broad, gateways, groups).map((g) => g.id), ["ch"]);

  const recovered = new Map([
    ["ch|northern-alps", { candidate_count: 2, price: 64 }],
    ["ch|pyrenees", { candidate_count: 1, price: 98 }],
  ]);
  const merged = mergeOriginCoverage(broad, recovered, groups[2], gateways);
  assert.equal(merged.get("ch|northern-alps").price, 64);
  assert.equal(merged.get("nl|northern-alps").price, 90);
  assert.deepEqual(originGroupsMissingCoverage(merged, gateways, groups), []);
});

test("a cell with candidates but no viable fare earns one focused retry", () => {
  assert.equal(cellNeedsTargetedRetry({ candidate_count: 4, price: null, window_dropped: 4 }), true);
  assert.equal(cellNeedsTargetedRetry({ candidate_count: 0, price: null }), true);
  assert.equal(cellNeedsTargetedRetry({ candidate_count: 4, price: 190, window_dropped: 3 }), false);
});

test("the single most under-represented gateway airport is flagged, not every thin one", () => {
  const de = ORIGIN_GROUPS.find((group) => group.id === "de");
  // southern-alps has four airports. Mirrors the shape of the real 2026-07
  // measurement: one airport (GVA) dominates the response cap, TRN gets one
  // lonely itinerary, MRS gets none at all, LYS is healthy.
  const gateway = AIRPORT_GATEWAYS.find((g) => g.id === "southern-alps");
  const raw = {
    best_flights: [
      itineraryFor("BER", "GVA", 166, "2026-12-19 08:00", "2026-12-19 09:35"),
      itineraryFor("BER", "GVA", 174, "2026-12-19 10:00", "2026-12-19 11:35"),
      itineraryFor("BER", "LYS", 201, "2026-12-19 09:00", "2026-12-19 10:35"),
      itineraryFor("BER", "LYS", 205, "2026-12-19 11:00", "2026-12-19 12:35"),
      itineraryFor("BER", "TRN", 190, "2026-12-19 07:00", "2026-12-19 08:35"),
    ],
    other_flights: [],
  };
  // MRS: 0 itineraries, TRN: 1 -- MRS is strictly thinner, so it's the one
  // flagged even though TRN is also below the default threshold of 2.
  assert.equal(
    thinnestGatewayAirport(raw, { gateway, originGroup: de, direction: "outbound" }),
    "MRS"
  );
  // An origin airport outside the group does not count towards an airport.
  assert.equal(
    thinnestGatewayAirport(raw, { gateway, originGroup: { id: "x", airports: ["AMS"] }, direction: "outbound" }),
    "TRN" // everything is 0 for this group; the first of the tied airports wins
  );
  // The threshold is a real, adjustable parameter, not hardcoded: nothing
  // can ever be "below zero" candidates, so a floor of 0 flags nothing.
  assert.equal(
    thinnestGatewayAirport(raw, { gateway, originGroup: de, direction: "outbound", minCandidates: 0 }),
    null
  );
  // A healthy response (every airport well represented) flags nothing.
  const healthy = {
    best_flights: gateway.airports.flatMap((airport) => [
      itineraryFor("BER", airport, 200, "2026-12-19 08:00", "2026-12-19 09:35"),
      itineraryFor("BER", airport, 210, "2026-12-19 10:00", "2026-12-19 11:35"),
    ]),
    other_flights: [],
  };
  assert.equal(thinnestGatewayAirport(healthy, { gateway, originGroup: de, direction: "outbound" }), null);
  // A single-airport gateway has nothing else to be crowded out by.
  assert.equal(
    thinnestGatewayAirport(raw, { gateway: { id: "pyrenees", airports: ["TLS"] }, originGroup: de, direction: "outbound" }),
    null
  );
  // Direction flips which side of the itinerary is the "gateway" airport --
  // a return search departs the gateway and lands in the origin group.
  const returnRaw = {
    best_flights: [
      itineraryFor("GVA", "BER", 166, "2026-12-26 08:00", "2026-12-26 09:35"),
      itineraryFor("GVA", "BER", 174, "2026-12-26 10:00", "2026-12-26 11:35"),
      itineraryFor("LYS", "BER", 201, "2026-12-26 09:00", "2026-12-26 10:35"),
      itineraryFor("LYS", "BER", 205, "2026-12-26 11:00", "2026-12-26 12:35"),
      itineraryFor("TRN", "BER", 190, "2026-12-26 07:00", "2026-12-26 08:35"),
    ],
    other_flights: [],
  };
  assert.equal(
    thinnestGatewayAirport(returnRaw, { gateway, originGroup: de, direction: "return" }),
    "MRS"
  );
});

test("separate one-way fares are added only when both exact schedules exist", () => {
  const outbound = parseFlightResponse({
    search_parameters: { engine: "google_flights" },
    best_flights: [itineraryFor("BER", "LYS", 214, "2026-12-05 09:00", "2026-12-05 10:35")],
  }, {
    outboundDate: "2026-12-05", returnDate: "2026-12-12",
    gateway: "northern-alps", dests: ["GVA", "LYS"],
  });
  const ret = parseFlightResponse({
    search_parameters: { engine: "google_flights" },
    best_flights: [itineraryFor("LYS", "BER", 124, "2026-12-12 12:10", "2026-12-12 13:45")],
  }, {
    outboundDate: "2026-12-12", returnDate: "2026-12-12", direction: "return",
    gateway: "northern-alps", dests: ["GVA", "LYS"],
  });

  const combined = combineDirections(outbound, ret, { pricingMode: "separate" });
  assert.equal(combined.price, 338);
  assert.equal(combined.price_outbound, 214);
  assert.equal(combined.price_return, 124);
  assert.equal(combined.pricing_mode, "separate");
  assert.equal(combined.dep_airport, "BER");
  assert.equal(combined.return_dep_airport, "LYS");
  assert.equal(combined.return_arr_airport, "BER");
  assert.equal(combined.details_scope, "both");
  assert.equal(combined.outbound_segments.length, 1);
  assert.equal(combined.return_segments.length, 1);

  // A viable outbound with no viable return is not a bookable trip.
  const noReturn = { ...ret, price: null, segments: [] };
  assert.equal(combineDirections(outbound, noReturn, { pricingMode: "separate" }).price, null);
  assert.equal(combineDirections(outbound, noReturn, { pricingMode: "separate" }).price_outbound, 214);

  // Token-confirmed legacy/imported round trips can still preserve their
  // single total, but production never uses this with an independent return.
  const confirmed = combineDirections(outbound, ret, { pricingMode: "roundtrip" });
  assert.equal(confirmed.price, 214);
  assert.equal(confirmed.price_outbound, null);
  assert.equal(confirmed.price_return, null);
  assert.equal(confirmed.pricing_mode, "roundtrip");
});

function itineraryFor(from, to, price, departAt, arriveAt) {
  return {
    price,
    total_duration: 95,
    flights: [{
      departure_airport: { id: from, time: departAt },
      arrival_airport: { id: to, time: arriveAt },
      airline: "Example Air",
      duration: 95,
    }],
  };
}

test("flight parser rejects an unrecognized or structurally broken response", () => {
  assert.throws(
    () => parseFlightResponse({}, { outboundDate: "2026-12-05", returnDate: "2026-12-12" }),
    /not recognizable/
  );
  assert.throws(
    () => parseFlightResponse({ best_flights: {} }, {
      outboundDate: "2026-12-05", returnDate: "2026-12-12",
    }),
    /not an array/
  );
  assert.throws(
    () => parseFlightResponse({ best_flights: [{ price: 100, flights: [{}] }] }, {
      outboundDate: "2026-12-05", returnDate: "2026-12-12",
    }),
    /expected schema/
  );
});
