// Search-shape settings used by SerpApi and fingerprinted into the
// airport policy key. Changing either value intentionally invalidates cached
// quotes so the next refresh cannot mix materially different searches.
// "de" since Berlin became the only origin (2026-12); it was "nl" before.
export const FLIGHT_SEARCH_MARKET = "de";
export const MAX_FLIGHT_STOPS = 1;

// SerpApi encodes "one stop or fewer" as 2.
export const SERPAPI_STOPS_FILTER = String(MAX_FLIGHT_STOPS + 1);
