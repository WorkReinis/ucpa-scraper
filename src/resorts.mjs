// One scalar per winter resort: the length-weighted median elevation (P50,
// rounded to 50 m) of mapped downhill pistes in that UCPA centre's home ski
// bowl, measured from OpenStreetMap `way["piste:type"="downhill"]` polylines
// sampled every 50 m against zoom-12 Terrarium DEM tiles (2026-12).
//
// Why median piste elevation instead of village or summit height:
//   * Village height penalises valley-floor bases whose skiing sits much
//     higher (Argentière is at 1,250 m, but Grands Montets pistes have a
//     2,158 m median) and flatters mid-mountain bases under low ceilings.
//   * Summit height rewards single "flagpole" peak lifts (La Plagne 3,250 m,
//     Les Arcs 3,226 m) even when 70% of the ski area sits below 2,200 m
//     (medians 2,072 m and 2,059 m).
//   * A single meter value gives a clean linear order for filtering and can be
//     read directly against a weather forecast's freezing/rain-snow line.
//
// Each entry's comment records its home-bowl bbox (S, W, N, E), mapped piste
// length, raw P50 in meters, and share of piste length above 2,200 m.
export const RESORT_SKI_ELEVATION_M = {
  "Val d'Isère": 2500,                         // (45.400, 6.955, 45.480, 7.080) · 103 km · P50 2504 m · 71% > 2200 m
  "Val Thorens": 2450,                         // (45.255, 6.535, 45.330, 6.645) · 180 km · P50 2453 m · 81% > 2200 m
  Tignes: 2450,                                // (45.420, 6.845, 45.530, 6.955) · 139 km · P50 2429 m · 76% > 2200 m
  "Deux Alpes Venosc": 2300,                   // (44.960, 6.090, 45.035, 6.215) · 113 km · P50 2324 m · 59% > 2200 m
  "Argentière - Vallée du Mont Blanc": 2150,   // (45.940, 6.925, 45.998, 6.995) ·  33 km · P50 2158 m · 47% > 2200 m
  "La Plagne 1800": 2050,                      // (45.475, 6.625, 45.570, 6.755) · 179 km · P50 2072 m · 29% > 2200 m
  "La Plagne Le France": 2050,                 // same La Plagne home ski domain as above
  "Les Arcs Portes de la Vanoise": 2050,       // (45.530, 6.755, 45.625, 6.885) · 205 km · P50 2059 m · 32% > 2200 m
  Queyras: 2050,                               // (44.640, 6.730, 44.830, 7.010) ·  76 km · P50 2036 m · 26% > 2200 m
  "Grand Serre Chevalier": 2050,               // (44.895, 6.475, 44.990, 6.650) · 150 km · P50 2026 m · 31% > 2200 m
  Valloire: 2000,                              // (45.125, 6.400, 45.210, 6.520) · 133 km · P50 2023 m · 28% > 2200 m
  "Saint-Lary Soulan": 2000,                   // (42.795, 0.230, 42.845, 0.320) ·  49 km · P50 1997 m · 19% > 2200 m
  Chamonix: 1900,                              // (45.915, 6.825, 45.990, 6.920) ·  46 km · P50 1901 m · 16% > 2200 m
  "Les Contamines - Pays du Mont Blanc": 1900, // (45.760, 6.660, 45.825, 6.750) ·  68 km · P50 1880 m ·  6% > 2200 m
  "Flaine les Lindars": 1850,                  // (45.985, 6.665, 46.040, 6.760) · 104 km · P50 1873 m · 13% > 2200 m
  Pralognan: 1800,                             // (45.355, 6.705, 45.402, 6.760) ·  26 km · P50 1790 m · 12% > 2200 m
  Vercors: 1500,                               // (44.990, 5.500, 45.220, 5.620) ·  97 km · P50 1523 m ·  0% > 2200 m
};

export const ELEVATION_STEP_M = 50;

/** Median piste elevation in meters for a known winter resort, or null. */
export function skiElevationFor(resort) {
  return Object.hasOwn(RESORT_SKI_ELEVATION_M, resort) ? RESORT_SKI_ELEVATION_M[resort] : null;
}

/** Resorts whose mapped median piste elevation is at least `minMeters`. */
export function resortsAtOrAboveElevation(minMeters) {
  const floor = Number(minMeters);
  if (!Number.isFinite(floor)) return [];
  return Object.entries(RESORT_SKI_ELEVATION_M)
    .filter(([, meters]) => meters >= floor)
    .map(([resort]) => resort);
}
