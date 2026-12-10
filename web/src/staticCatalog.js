// Same band ids as src/durations.mjs: "5-6" is 5 to 6 days, "17-" is 17 or more.
function inDurationBand(days, band) {
  const match = /^(\d+)-(\d*)$/.exec(band);
  if (!match || !Number.isFinite(days)) return false;
  return days >= Number(match[1]) && (match[2] === "" || days <= Number(match[2]));
}

export function matchesCatalogFilters(row, filters) {
  if (filters.resort?.length && !filters.resort.includes(row.resort)) return false;
  if (filters.activity?.length && !filters.activity.some((group) => row.activity_groups?.includes(group))) return false;
  if (filters.tier?.length && !filters.tier.includes(row.tier)) return false;
  if (filters.instructionType?.length && !filters.instructionType.includes(row.instruction_type)) return false;
  if (filters.month?.length && !filters.month.includes(row.start_date?.slice(0, 7))) return false;
  if (filters.ageGroup?.length && !filters.ageGroup.includes(`${row.age_min}-${row.age_max}`)) return false;
  if (filters.duration?.length && !filters.duration.some((band) => inDurationBand(row.days, band))) return false;
  if (filters.minPrice && row.price < Number(filters.minPrice)) return false;
  if (filters.maxPrice && row.price > Number(filters.maxPrice)) return false;
  return true;
}

export function filterCatalog(rows, filters) {
  return rows.filter((row) => matchesCatalogFilters(row, filters));
}

export function filterFavoriteWeeks(rows, favorites, enabled) {
  if (!enabled) return rows;
  const wanted = new Set(favorites);
  return rows.filter((row) => wanted.has(`${row.code}-${row.start_date}`));
}

/** The flight_quotes cell for an origin group. Null when it hasn't been
 *  quoted (or found nothing). Flights are always the early-arrival ones: out
 *  the day before the package starts (src/flights.mjs ARRIVAL_MODES). */
export function selectFlightQuote(row, originGroup = "de") {
  return row.flight_quotes?.[originGroup]?.early ?? null;
}

/** Flatten the selected quote back onto the row as the flight_* fields the
 *  card components read. Selection is pure client-side -- every row already
 *  carries its quotes nested in flight_quotes, so it never re-fetches. */
export function resolveFlightQuote(row, originGroup = "de") {
  const quote = selectFlightQuote(row, originGroup);
  return {
    ...row,
    flight_price: quote?.price ?? null,
    // Assumed airport <-> resort shuttle, both ways (src/airports.mjs
    // shuttleCostFor). Only ever set alongside a priced flight.
    flight_shuttle_price: quote?.shuttle_price ?? null,
    flight_price_outbound: quote?.price_outbound ?? null,
    flight_price_return: quote?.price_return ?? null,
    flight_pricing_mode: quote?.pricing_mode ?? null,
    flight_dep: quote?.dep_airport ?? null,
    flight_arr: quote?.arr_airport ?? null,
    flight_gateway: quote?.gateway ?? null,
    flight_airline: quote?.airline ?? null,
    flight_stops: quote?.stops ?? null,
    flight_duration_min: quote?.duration_min ?? null,
    flight_fetched_at: quote?.fetched_at ?? null,
    flight_outbound_segments: quote?.outbound_segments ?? [],
    flight_return_dep: quote?.return_dep_airport ?? null,
    flight_return_arr: quote?.return_arr_airport ?? null,
    flight_return_airline: quote?.return_airline ?? null,
    flight_return_stops: quote?.return_stops ?? null,
    flight_return_duration_min: quote?.return_duration_min ?? null,
    flight_return_segments: quote?.return_segments ?? [],
    flight_details_scope: quote?.details_scope ?? null,
    flight_depart_date: quote?.outbound_date ?? null,
    flight_return_date: quote?.return_date ?? null,
  };
}

/** Package + flight + assumed shuttle: the figure the cards show and the
 *  price sort uses. Without a flight quote it is the package alone. */
export function tripTotal(row) {
  if (!Number.isFinite(row.flight_price)) return row.price;
  return row.price + row.flight_price + (Number.isFinite(row.flight_shuttle_price) ? row.flight_shuttle_price : 0);
}

export function isSoldOut(row) {
  return Number.isFinite(Number(row.seats_left)) && Number(row.seats_left) <= 0;
}

// Sold-out weeks remain visible evidence, but never outrank a bookable week,
// regardless of the selected price/date sort.
export function sortCatalogForDisplay(rows, sort, includeFlightCosts) {
  const priceOf = includeFlightCosts ? tripTotal : (row) => row.price;
  const direction = sort === "price_desc" ? -1 : 1;
  const byPrice = sort === "price_asc" || sort === "price_desc";

  return [...rows].sort((a, b) => {
    const availabilityOrder = Number(isSoldOut(a)) - Number(isSoldOut(b));
    if (availabilityOrder !== 0) return availabilityOrder;
    // A week with no flight quote yet isn't a €0 flight -- treating it as one
    // made unquoted weeks look like the cheapest trips in the catalogue and
    // flood the top of "Price ↑". Unknown cost sorts after every known total,
    // in both price directions, the same way sold-out already outranks nothing.
    if (byPrice && includeFlightCosts) {
      const missingOrder = Number(!Number.isFinite(a.flight_price)) - Number(!Number.isFinite(b.flight_price));
      if (missingOrder !== 0) return missingOrder;
    }
    if (sort === "soonest") return a.start_date.localeCompare(b.start_date);
    if (byPrice) return direction * (priceOf(a) - priceOf(b));
    return 0;
  });
}
