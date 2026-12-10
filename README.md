# ucpa-tracker

Scrapes the UCPA catalogue into SQLite so you can filter it like an adult,
watch prices move over the season, and see it all in a small React app.

## What the site actually is

| Layer | Rendering | Scrapable? |
|---|---|---|
| Listing products (title, resort, level, age, "from" price, discount, first bookable week, duration) | **JSON API** | Yes — `src/listing.mjs` |
| Product page prose (includes/excludes, instructor hours, accommodation, transfer info) | **Server-rendered HTML** | Yes — `src/details.mjs` |
| Per-date week prices + availability | **Client-side XHR** | Yes — `src/weeks.mjs` |
| "Voir plus de séjours" pagination | **JSON API** | Yes — `src/listing.mjs` |

The per-date calendar (the thing that actually makes this app useful — exact
price and real remaining seats for each week, Nov through April) comes from
the booking web component every product page embeds (since UCPA's November
2026 site update):

```
<panier-wc-one uuid="product_..." partner="1" allotment="1" sales-type="1">
  -> GET /panier-reservation/api/product?uuid=...&partner=1&allotment=1&salesType=1
```

Plain unauthenticated GET, no cookies. `src/weeks.mjs` fetches the
product page, reads those attributes, and fetches `product.offers` — no
per-product DevTools work needed, it's fully automatic. `availableStock` is
the live remaining-seats count; the status text ("Complet", "Plus que 2
places disponibles", "Départ garanti…") is derived from the offer the same
way UCPA's own widget does it.

The page also still inlines `<amp-state id="reserve">{"noOffersState":"available"}`.
That is a placeholder, **not** an empty calendar — reading it as "no offers"
silently recorded zero weeks for every product from 2026-11-22 until
2026-12-09. Strict scrapes now fail if fewer than 25% of products return any
dated weeks (`assertWeekCoverage` in `src/validation.mjs`).

Listing pagination (`?page=2`) is inert — it returns page 1 again. The
listing pages server-render only their first **9** products; "voir plus de
séjours" fetches the rest from the same family of endpoint:

```
/api/products?filters={"context":"1-1-1","duration":["semaine"],
                       "activity_label":["ski-alpin"]}&start=9&workspace=speedboat
```

Also a plain unauthenticated GET. `src/listing.mjs` turns each configured
listing URL into that `{duration, activity_label}` filter and follows `start`
to the end (the server ignores any page-size parameter and always returns 9;
`count` appears only on the first page). Products come back as structured
fields, so the card-text parsing in `src/parse.mjs` isn't used on this path —
`parseCard` stays for `src/probe.mjs`.

This matters more than it sounds: while the only sources were snowboard /
hors-piste / splitboard, each genuinely fitted on one page and the 9-product
cap was invisible. Adding `sejour-ski-alpin` (128 products) made the scraper
silently store 9 of them. The catalogue went from 49 products / 10 resorts to
313 / 16 once pagination was followed.

## Hiking and trekking

Besides the six winter listings, the scraper reads UCPA's hiking listing,
`/activites/sejour-trek-randonnee-pedestre`, all year: weekends through
three-week treks, in France and abroad (about 270 adult products). Three
things differ from the ski sources:

- **Scoped by main activity.** UCPA's `activity_label` filter also matches
  any trip that merely includes a hike (diving in Martinique, surf in
  Morocco) -- about 40% of what that listing returns. The source is declared
  as `{ url, mainActivities: ["Trek-Randonnée pédestre"] }` in
  `src/scrape.mjs`; anything else is counted as out of scope, like family
  stays, never as a parse failure.
- **Locations go beyond the Alps.** French treks resolve to a region from
  the destination's prefix ("Massif Central - Les Monts du Cantal") or from
  `BARE_DESTINATION_REGIONS` ("Vercors" -> Northern Alps); trips abroad use
  UCPA's continent grouping as the region ("Asie") and the country or
  itinerary as the destination ("Népal"). Lists live in
  `src/categories.mjs`; an unmapped bare French destination is quarantined,
  not guessed.
- **No flight searches.** Hiking runs on irregular dates all year, so its
  weeks are kept out of the flight planner and the strict coverage gate
  (`FLIGHTLESS_ACTIVITIES` in `src/activities.mjs`) -- the 225/month
  SerpApi quota stays on the ski weeks. Trips abroad are sold either
  land-only or with a flight from Paris; as everywhere else here, the
  stored per-date price is the land-only ("hors transport") one.

### A page of its own

Hiking has its own page, reached from the navbar ("Winter sports" |
"Hiking & trekking", `#/hiking`), so the winter page is exactly what it was
before hiking was scraped. Pages are declared as `SECTIONS` in
`src/activities.mjs`: a section lists its activities, and the winter section
is everything no other section claims. Every catalogue query takes a
`section` (the API reads `?section=hiking`; no parameter means winter), and
the static export writes winter to `web/public/data/` as before and each
other section to its own folder (`web/public/data/hiking/`). The hiking page
has no flight controls, says "Starts" and "Duration" rather than "Week of" and
"Stay", drops the ski-only Coaching fact, keeps UCPA's French titles (the
ski phrase rules only half-translated them), and adds a Duration filter
(2-4, 5-6, 7-8, 9-13, 14-16, 17+ days; bands in `src/durations.mjs`, opted
into per section with `durationFilter`).

Trips abroad also exposed a product-code bug: URLs like
`/sejour/nepal/paaktmm44-...` used to be read as code `nepal`, merging
eleven Nepal treks into one product. `src/listing.mjs` now recognises a
destination slug in front of the code. The only existing product whose code
changed is the adaptive-ski package at Serre Chevalier (`grand` -> `47216`).

## Cycling

A third page, "Cycling" (`#/cycling`), covers UCPA's bike trips: about 70
adult products, May to September, 2 to 22 days, mostly in the Alps and
Pyrenees plus a few abroad (Scotland, Belgium, Morocco, Cambodia). It works
like hiking: its own `SECTIONS` entry in `src/activities.mjs`, its own
static data folder (`web/public/data/cycling/`), no flight searches
(`FLIGHTLESS_ACTIVITIES`), UCPA's French titles, and the Duration filter.
The activity filter offers four disciplines, folded from UCPA's labels:

| Discipline | UCPA activities |
|---|---|
| Mountain biking | VTT, VTT électrique |
| Downhill & enduro | VTT Descente-Pilotage, Enduro VTT |
| Road cycling | Vélo de route |
| Bike touring | Vélo de randonnée |

Things specific to cycling:

- **One source, six listings.** UCPA spreads bikes over six activity
  labels (`sejour-vtt`, `-vtt-descente-pilotage`, `-enduro-vtt`,
  `-vtt-electrique`, `-velo-de-route`, `-velo-de-randonnee`), and some carry
  only two or three adult trips. Each source must not drop more than 15% or
  return nothing, so as separate sources one sold-out touring trip would
  reject the whole nightly refresh. They are declared as one source, `{ url,
  alsoUrls, mainActivities }`, read by `fetchSourceProducts` in
  `src/listing.mjs` and judged as one (~70 products). (Asking the API for
  several labels at once does not return their union, so each listing is
  still read separately.) As with hiking, `mainActivities` drops the trips
  that merely include a ride (multi-activity weeks, tours abroad), and the
  enduro listing currently holds only teen camps, which the adults-only rule
  drops.
- **Levels.** UCPA grades bikes on three-rung ladders (Débutant < Initié <
  Expert) for all-mountain, downhill/enduro and road. They map to Beginner,
  Intermediate and Expert: Initié already means riding regularly.
- **Regions.** "Jura" and "Gironde" (both listed bare) became French
  regions; "Ecrins" maps to the Southern Alps.
- **Translations** of the new activity and level names are anchored to the
  whole string, because "VTT" and "Initié" also occur in ski titles and
  level names that must not change.

One adult road trip ("Les plus beaux cols de Serre-Ponçon") is published
with a literal `null` product code, so it has no key to store under. It is
quarantined as an unparseable card, within the source's tolerance, and
shows up as a warning in each run's summary until UCPA fixes the page.

Cycling also surfaced a code clash. UCPA publishes the Dévoluy hike at
`/sejour/46018-...` although its own package code is 46017, and 46018 is
really a Mont Ventoux road trip. The product code is read from the URL, so
both claim 46018. When two sources returned one code, the later one used to
overwrite the earlier silently. Now the first holder keeps it
(`collectRows` in `src/listing.mjs`): the hike, which has held 46018 since
hiking was added, stays on the hiking page, and the Ventoux trip is skipped
with a source warning until UCPA fixes the URL. The same product reached
through several listings (same URL) still merges as before.

## Quickstart

```bash
npm install
node seed.mjs           # loads 9 real cards I captured, no network — sanity check
node src/report.mjs     # see the filtering work
rm ucpa.db              # then go live:
node src/scrape.mjs --dry
node src/scrape.mjs     # writes a run into ucpa.db, incl. weeks + package details
```

Then daily:

```bash
0 7 * * *  cd /path/to/ucpa-tracker && node src/scrape.mjs >> scrape.log 2>&1
```

`node src/report.mjs --moves` shows what changed since the previous run.

To update a development checkout from the rolling `data` branch without
overwriting newer local scrape history:

```bash
npm run data:pull
```

The command fetches and validates the remote database, checkpoints the local
WAL, compares latest scrape timestamps, and keeps the replaced file as
`ucpa.db.bak-data-pull-*`. Stop the local server first so Windows can replace
the database file safely.

## Frontend

```bash
npm run server           # API on http://localhost:8787, reads ucpa.db directly
npm run web               # Vite dev server, proxies /api to the server above
```

Filter by resort, activity, level, age, price (hors transport), start
month, "has an open week", "has a Lyon transport option". Each result expands
into its full week calendar (price/seats per week) and what's actually
included (equipment, meals, instructor hours, accommodation).

For a single deployable process: `npm run build --prefix web`, then
`npm run server` alone serves both the API and the built site.

## GitHub Pages hosting

The hosted app is a static snapshot: GitHub Actions runs the same SQLite
scraper, exports `catalog.json` and `filters.json` (one pair per page:
`data/` for winter, `data/hiking/` and `data/cycling/` for the others), then
deploys the React build to GitHub Pages. Filtering, sorting, favorites, and
the 20-row load-more pagination happen in the browser. The SQLite database itself is never
published.

One-time setup after creating a public GitHub repository:

1. Push the application to the repository's `main` branch.
2. Run `npm run data:init` locally to seed the rolling `data` branch from the
   current `ucpa.db` history. This only works once: it refuses to run again
   once `data` already exists, so it can never be reused later to
   accidentally overwrite scrapes CI has since published.
3. Add `SERPAPI_KEY` under repository **Settings > Secrets and variables > Actions**.
4. Under **Settings > Pages**, choose **GitHub Actions** as the source and run
   the **Deploy GitHub Pages** workflow once.

After bootstrap, every catalogue refresh commits its `ucpa.db` onto `data`
on top of the exact `data` commit it restored at job start, and pushes
normally (no `--force`) -- `data` carries real history now, not a single
force-pushed snapshot, so a bad publish is a `git revert` away from being
undone. If anything was pushed to `data` while the refresh ran, git rejects
the publish as a non-fast-forward push and the workflow fails with a "Data
branch not published" error instead of overwriting that newer commit; the
run's database is still kept as a workflow artifact.

`refresh.yml` runs daily at 07:15 Europe/Riga all year. The UCPA catalogue is
refreshed on every scheduled run; flight requests are made only when the last
quote for a date pair is eight calendar days old. Its manual menu supports
catalogue-only, flight-only, both, and a non-publishing dry run. A failed scrape
never replaces the last deployed site or the rolling database. A database that
passed every check is published to `data` (and retained as a workflow artifact
for 14 days) even if the site build or Pages deploy then fails; the run goes red
and its summary says to run **Deploy GitHub Pages** to bring the site up to
date. Flight refreshes have a three-hour job allowance; partial provider runs
do not block a fresh catalogue deployment, but are explicitly marked partial
with completed/missing cell counts in the Actions summary.

### Import safety

Hosted catalogue refreshes validate all remote data before writing anything:

- every product card must produce a known activity, level, region, resort, title, and whole-euro price;
- each source is compared with its previous successful count, and a drop above 15% is rejected;
- any unparseable product card rejects the refresh;
- availability JSON must contain valid `offersInfo` dates, stock, duration, and whole-euro prices;
- missing images, included-item lists, or accommodation count as detail failures, with a maximum tolerated rate of 10%;
- anomalous public HTML/JSON and a scrape summary are retained as private workflow artifacts for 14 days;
- validated catalogue, week, detail, and source-count rows commit in one SQLite transaction.

Flight-provider responses from SerpApi are schema-checked too.
Outbound and return are searched independently, and every segment and carrier
from both selected one-way itineraries is retained.

For a local preview of the exact hosted data path:

```bash
npm run export:static
npm run verify:static
$env:VITE_STATIC_DATA="1"; npm run build --prefix web
```

### Flight prices

Ticket prices combine the UCPA package with the cheapest viable flight pair
from Berlin (BER) to the resort's validated gateway airports, plus an
assumed shuttle cost. Flights always go out the day before the package
starts (Saturday), for UCPA's paid early-arrival service and a whole extra
riding day; the Sunday-arrival variant is no longer quoted.

The shuttle figure is an assumption, not a quote: €30 per hour of the
airport-to-resort transfer time, both ways, rounded to €5
(`src/airports.mjs` `shuttleCostFor`) — €90 from Geneva or Lyon to the
Northern Alps, €60 from Toulouse to the Pyrenees. It is added to the total
and to the price sort, and shown as "+ ~€90 shuttle".

Berlin replaced the Netherlands (AMS/RTM) and London (LHR/LGW/LTN/STN)
origins in 2026-12, and Grenoble (GNB) was cut from both Alpine gateways at
the same time: Google Flights lists no Berlin–Grenoble option. The
Netherlands and London stay selectable under "Flying from" and show their
last stored quotes, frozen as fetched; only Berlin is refreshed.

A third origin, Basel (`ch`, single airport BSL), was retired (2026-07):
half its stored quotes came back with no viable fare at all, the ones that
did price needed a disproportionate share of recovery searches for one thin
market, and Basel sits close enough to the Alps that rail may just be the
better answer for that traveller anyway. See `src/airports.mjs` for the
full writeup; historical Basel quotes remain in `flight_price` (nothing was
deleted) but are no longer served. CMF (Chambéry) and LDE (Lourdes/Tarbes)
were cut from their gateways the same day for the same reason — 0 real wins
across their whole quote history — and London City (LCY) was cut from the
London origin group for the same reason on the departure side.

Quotes come from Google Flights through [SerpApi](https://serpapi.com). Put
the key in `.env` at the repo root (gitignored; Node loads it natively via
`--env-file-if-exists`, no dotenv package — needs Node ≥ 22.9):

```
SERPAPI_KEY=your-key-here
```

Run `npm run flights` locally for a manual refresh. Hosted refreshes run from
the scheduled workflow; there are no public scrape or flight buttons.

Each date pair fires one genuine round-trip search covering every
gateway airport at once; the provider prices it as a single bundled fare
(real round-trip discounts included, often cheaper than two separate
one-ways on the same route) and the result is stored as `roundtrip`. The
provider exposes full schedule detail for the outbound leg only — the
return leg's own departure time is never returned, only the bundled total —
so the return leg's fit within the shuttle-transfer window is not verified;
that's an accepted risk, not an oversight. A full season is therefore about
30 base searches, refreshed every 10 days (`FLIGHT_REFRESH_DAYS`). Each date pair queries only airports serving packages on
those dates. If Google omits one
origin x resort-gateway cell—or returns candidates but none survive the
date, stop, and transfer-window filters—one deeper retry searches exactly
that cell. SerpApi enables hidden/deep price-sorted results. The same
feasibility rules are applied again, then the
cheapest surviving itinerary is used. Every product sharing that week shares
the resulting quote.

Searches use the German Google market, EUR prices, and at most one
connection. An outbound is rejected when it departs or arrives after the
searched calendar day, preventing an overnight itinerary from masquerading
as a valid same-day or early-arrival flight. Candidate and rejection counts
are stored with every quote so sparse broad-search results remain auditable.

The outbound leg is only counted when its landing time fits the estimated
resort-transfer duration per (gateway, airport), mapped through shared bands
(`src/airports.mjs` `TRANSFER_BANDS`) to a latest viable landing time (21:00
for ≤1.5 h transfers down to an 18:30 floor). The equivalent earliest-viable
return-departure check (10:00 up to 12:30) exists in the same bands and still
applies to any one-way return leg fetched independently, but the round-trip
search's return leg has no schedule data to check it against. Availability of
a transfer service is assumed; no provider/day-of-week timetable is enforced.
Editing a duration or the band policy re-quotes automatically on the next
refresh.

Quotes are append-only in `flight_price` (price history for free, like
everything else here) and stay fresh for eight calendar days. Retry attempts
in that rolling window are uncapped (an earlier two-attempt cap was removed
for blocking legitimate coverage recovery). SerpApi enforces a real cap of
225 searches/month. Without a current quote, the ticket keeps its package
price and links to a manual Google Flights search.

`npm run validate:airports` reports current-policy coverage without failing
an ordinary catalogue-only deploy. `npm run validate:flights` is the strict
post-refresh gate: every expected current cell must exist and no stored
itinerary may cross the outbound date or exceed the stop policy.

## Why the schema looks like that

**`product` vs `observation` vs `week` is the whole design.** UCPA
reuses product codes across seasons — `sfavisn03` is the same Val d'Isère
full-time snowboard week it was last winter. Keep the code as the primary key
and you get year-over-year comparison for free, which is the one thing the
website will never give you. (A "week" here is a specific bookable date
range of a product -- deliberately not called a "departure" anymore, since
that word now also means a literal flight departure in the ticket data.)

`observation` (one row per product per scrape) and `week` (one row per
product **per specific week** per scrape) are both **append-only**. Never
`UPDATE` a price. Storage is trivial and you get the whole price curve, per
week, as a side effect. That's what makes "is -10% Early Booking actually
good, or does it go to -25% in January, and did that specific week ever sell
out?" an answerable question — the real reason to build this. `v_current` and
`v_week_current` give you the latest snapshot of each without thinking
about it; `v_week_listing` is the flattened product-and-week dataset exported
to the frontend.

The code itself decomposes: `sfa` + 3-letter site + variant. `sfa`**`vis`**`n03`
= Val d'Isère, `sfa`**`sla`**`n07` = Saint-Lary, `sfa`**`vth`**`ne5` = Val
Thorens. That's inferred from ~12 samples, not documented — `site_code` is stored
but treat it as a hint. `se`/`ne` in the variant seems to mark the discounted
"Happy Winter" / special-offer SKUs.

`flight_price` is separate and append-only. It is keyed by outbound and return
dates because every package sharing the same week can reuse one flight quote.

## Parsing

`parse.mjs` deliberately ignores CSS classes and anchors on the href plus stable
French label text (`à partir de`, `dès le`, `hors transport`, `France`). UCPA's
class names are machine-generated and will churn; the copy won't. Tested
against real captured cards (`src/fixture.mjs`) and handles the traps:

- `dès le 29/117 jours` — no separator between date and duration, so a naive
  `/(\d+) jours/` reads the duration as **117**.
- `Ski - initié à experti Ski - ...` — the tooltip marker is a bare `i`, and
  "Ski" itself ends in `i `. Needs a backreference to find the real boundary.
- `France - Saint-Lary Soulan - Pyrénées` — split on spaced hyphens only.
- Two different card layouts exist: "Pack" cards read TITLE, age, TITLE
  (again), location; hors-piste/Découverte cards read age, TITLE (once),
  location — no repeated title at all. Anchoring on the literal `France`
  breadcrumb instead of the (sometimes absent) repeated title handles both.

If the site redesigns, `probe.mjs` prints a parsed card next to its real DOM so
you can see what broke in one look.

## Two things the filters already caught

**The loud discounts are age-gated.** The -43% and -39% headline offers at Val
d'Isère are `18-25 ans` ("Happy Winter"). At 33 you're not eligible, so the real
menu is the `18-40` products at a flat -10% Early Booking. The report prints this
as a footnote rather than silently dropping them.

**Rankings by package price are fiction.** Every UCPA price is *hors transport*.
Saint-Lary at 499 € looks like it beats Val d'Isère at 837 € by a mile; add a
Pyrenees transfer from Den Haag (~420 €) against rail-to-Bourg-St-Maurice
(~260 €) and it's 960 vs 998 — a rounding error. Fill in `TRAVEL_FROM_NL` in
`report.mjs` with real quotes and the sort order starts meaning something.
The tickets add the current Google Flights quote separately, while package
price filters remain based on the UCPA price alone.

Also note `Ski ou snowboard Pack Mini` is filed under `activity = Ski alpin` but
takes boarders — filtering on the activity column alone loses it. The filter
matches on title too.

## Manners

Rate limited to 1 req/1.5s. A full run is ~150 listing API requests plus 2
requests per product (page + booking JSON) -- around 1,500 requests for the
current ~670-product ski + hiking + cycling catalogue, spread over about half an hour.
Slow and sequential by design. Keep
it there: don't parallelise, don't poll more than daily, don't redistribute
the data. This is personal price monitoring of public pages, but UCPA's CGI
are the CGI — worth a skim if you ever plan to make it public.
