// Same band ids as src/durations.mjs: "5-6" is 5 to 6 days, "17-" is 17 or more.
function inDurationBand(days, band) {
  const match = /^(\d+)-(\d*)$/.exec(band);
  if (!match || !Number.isFinite(days)) return false;
  return days >= Number(match[1]) && (match[2] === "" || days <= Number(match[2]));
}

// Same week range ids as src/month-weeks.mjs: "2027-03-22..2027-03-28".
function parseWeekRange(id) {
  const match = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(String(id ?? ""));
  if (!match) return null;
  const [, start, end] = match;
  if (start > end || start.slice(0, 7) !== end.slice(0, 7)) return null;
  const checkDate = (iso) => {
    const [y, m, d] = iso.split("-").map(Number);
    if (m < 1 || m > 12) return false;
    const maxDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return d >= 1 && d <= maxDay;
  };
  if (!checkDate(start) || !checkDate(end)) return null;
  return { month: start.slice(0, 7), start, end };
}

function matchesDateFilter(startDate, monthList, weekList) {
  const rawMonths = monthList?.length ? monthList : [];
  const rawWeeks = weekList?.length ? weekList : [];
  if (rawMonths.length === 0 && rawWeeks.length === 0) return true;
  if (!startDate) return false;
  const weeks = rawWeeks.map(parseWeekRange).filter(Boolean);
  const narrowedMonths = new Set(weeks.map((w) => w.month));
  const wholeMonths = rawMonths.filter((m) => !narrowedMonths.has(m));
  if (wholeMonths.length === 0 && weeks.length === 0) return false;
  return wholeMonths.includes(startDate.slice(0, 7)) ||
    weeks.some((w) => startDate >= w.start && startDate <= w.end);
}

export function matchesCatalogFilters(row, filters) {
  if (filters.resort?.length && !filters.resort.includes(row.resort)) return false;
  if (filters.activity?.length && !filters.activity.some((group) => row.activity_groups?.includes(group))) return false;
  if (filters.tier?.length && !filters.tier.includes(row.tier)) return false;
  if (filters.instructionType?.length && !filters.instructionType.includes(row.instruction_type)) return false;
  if (!matchesDateFilter(row.start_date, filters.month, filters.week)) return false;
  if (filters.ageGroup?.length && !filters.ageGroup.includes(`${row.age_min}-${row.age_max}`)) return false;
  if (filters.duration?.length && !filters.duration.some((band) => inDurationBand(row.days, band))) return false;
  if (filters.minElevation) {
    const floor = Number(filters.minElevation);
    if (!Number.isFinite(floor) || row.ski_elevation_m == null || row.ski_elevation_m < floor) return false;
  }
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

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** Typical flight + shuttle per region, from the quotes the selected origin
 *  does have: the median over distinct date pairs, so a week with many
 *  packages doesn't count many times. Takes rows already through
 *  resolveFlightQuote. Regions with no quote at all get no entry. */
export function flightEstimatesByRegion(rows) {
  const byRegion = new Map();
  for (const row of rows) {
    if (!Number.isFinite(row.flight_price) || row.flight_estimated) continue;
    const pairs = byRegion.get(row.region) ?? new Map();
    pairs.set(`${row.flight_depart_date}|${row.flight_return_date}`, {
      price: row.flight_price,
      shuttle: Number.isFinite(row.flight_shuttle_price) ? row.flight_shuttle_price : null,
    });
    byRegion.set(row.region, pairs);
  }
  const estimates = new Map();
  for (const [region, pairs] of byRegion) {
    const quotes = [...pairs.values()];
    const shuttles = quotes.map((q) => q.shuttle).filter((s) => s != null);
    estimates.set(region, {
      price: median(quotes.map((q) => q.price)),
      shuttle: shuttles.length ? median(shuttles) : null,
    });
  }
  return estimates;
}

/** A week whose dates were never quoted (or found nothing) would otherwise
 *  show its package price alone: it sorted after every quoted week and
 *  slipped under a total-price filter as if the travel were free. Give it
 *  its region's typical fare instead, flagged flight_estimated so the card
 *  says so. A region with no quotes for this origin is left as it was. */
export function applyFlightEstimates(rows, estimates) {
  return rows.map((row) => {
    if (Number.isFinite(row.flight_price)) return row;
    const estimate = estimates.get(row.region);
    if (!estimate) return row;
    return { ...row, flight_price: estimate.price, flight_shuttle_price: estimate.shuttle, flight_estimated: true };
  });
}

/** Package + flight + assumed shuttle: the figure the cards show and the
 *  price sort uses. Without a flight quote it is the package alone. */
export function tripTotal(row) {
  if (!Number.isFinite(row.flight_price)) return row.price;
  return row.price + row.flight_price + (Number.isFinite(row.flight_shuttle_price) ? row.flight_shuttle_price : 0);
}

/** The price a card shows: the trip total on a page with flights, the
 *  package price elsewhere. */
export function displayPrice(row, includeFlightCosts) {
  return includeFlightCosts ? tripTotal(row) : row.price;
}

/** The price filter, applied to what the cards show (so a "max 900" means a
 *  900 total, flight and shuttle included). Empty bounds are no limit. */
export function filterByDisplayPrice(rows, { minPrice, maxPrice }, includeFlightCosts) {
  if (!minPrice && !maxPrice) return rows;
  const min = minPrice ? Number(minPrice) : -Infinity;
  const max = maxPrice ? Number(maxPrice) : Infinity;
  return rows.filter((row) => {
    const price = displayPrice(row, includeFlightCosts);
    return price >= min && price <= max;
  });
}

/** Lowest and highest displayed price among bookable rows, or null. */
export function displayPriceRange(rows, includeFlightCosts) {
  let min = Infinity;
  let max = -Infinity;
  for (const row of rows) {
    if (isSoldOut(row)) continue;
    const price = displayPrice(row, includeFlightCosts);
    if (!Number.isFinite(price)) continue;
    if (price < min) min = price;
    if (price > max) max = price;
  }
  return min <= max ? { min, max } : null;
}

export function isSoldOut(row) {
  return Number.isFinite(Number(row.seats_left)) && Number(row.seats_left) <= 0;
}

// Sold-out weeks remain visible evidence, but never outrank a bookable week,
// regardless of the selected price/date sort.
export function sortCatalogForDisplay(rows, sort, includeFlightCosts) {
  const priceOf = (row) => displayPrice(row, includeFlightCosts);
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
