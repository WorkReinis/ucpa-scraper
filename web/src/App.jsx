import { useEffect, useRef, useState } from "react";
import { getFilters, getWeeks } from "./api";
import FilterPanel from "./components/FilterPanel";
import ActiveFilters from "./components/ActiveFilters";
import WeekListing from "./components/WeekListing";
import TicketWeekListing from "./components/TicketWeekListing";
import ChangelogPanel from "./components/ChangelogPanel";
import FilterSheet from "./components/FilterSheet";
import useFavorites from "./useFavorites";
import {
  applyFlightEstimates, displayPriceRange, filterByDisplayPrice, filterFavoriteWeeks, flightEstimatesByRegion,
  resolveFlightQuote, sortCatalogForDisplay,
} from "./staticCatalog";
import { IconLayoutCompact, IconLayoutDetailed, IconPeak, IconPlane, IconSearch } from "./icons";
import "./App.css";

function fmtTimestamp(iso) {
  if (!iso) return "never";
  return new Date(iso).toLocaleString(undefined, {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function localClockParts(value, timeZone) {
  return Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    }).formatToParts(value).filter(({ type }) => type !== "literal").map(({ type, value: part }) => [type, Number(part)])
  );
}

function formatScheduledDay(day, time) {
  const date = new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(day));
  return `${date}, ${time}`;
}

function nextDailyRefresh(now = new Date(), time = "07:15", timeZone = "Europe/Riga") {
  const parts = localClockParts(now, timeZone);
  const [runHour, runMinute] = time.split(":").map(Number);
  const localDay = Date.UTC(parts.year, parts.month - 1, parts.day);
  const hasRunToday = parts.hour > runHour || (parts.hour === runHour && parts.minute >= runMinute);
  return formatScheduledDay(localDay + (hasRunToday ? 86_400_000 : 0), time);
}

function nextFlightRefresh(lastRefresh, now = new Date(), cadenceDays = 6, time = "07:15", timeZone = "Europe/Riga") {
  if (!lastRefresh) return nextDailyRefresh(now, time, timeZone);

  const current = localClockParts(now, timeZone);
  const latest = localClockParts(new Date(lastRefresh), timeZone);
  const [runHour, runMinute] = time.split(":").map(Number);
  const today = Date.UTC(current.year, current.month - 1, current.day);
  const dueDay = Date.UTC(latest.year, latest.month - 1, latest.day) + cadenceDays * 86_400_000;
  const hasRunToday = current.hour > runHour || (current.hour === runHour && current.minute >= runMinute);
  const nextDay = dueDay > today ? dueDay : (!hasRunToday ? today : today + 86_400_000);
  return formatScheduledDay(nextDay, time);
}

function weekKey(d) {
  return `${d.code}-${d.start_date}`;
}

const DEFAULT_FILTERS = {
  resort: [],
  activity: [],
  tier: [],
  instructionType: [],
  ageGroup: [],
  duration: [],
  minElevation: "",
  minPrice: "",
  maxPrice: "",
  month: [],
  week: [],
  sort: "price_asc",
  // Flight-quote selection, not a data filter: every row carries its quotes,
  // so this never triggers a re-fetch -- deliberately excluded from
  // dataFilterKey below.
  originGroup: "de",
};

const SORTS = [
  { value: "price_asc", label: "Price ↑" },
  { value: "price_desc", label: "Price ↓" },
  { value: "soonest", label: "Soonest" },
];

// The app's pages, one per catalogue section (src/activities.mjs SECTIONS).
// Winter is the original page: flights (always a day early), coaching.
// Hiking and cycling run on their own dates in France and abroad with no
// flight quotes, so their pages drop everything flight-related and word
// their cards for trips, not weeks.
const PAGES = {
  winter: {
    section: "winter",
    href: "#/",
    navLabel: "Winter sports",
    title: "UCPA Tracker",
    logo: (
      <svg width="18" height="18" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path d="M3.5 24.5 12.7 9.8l4.7 7.1 3.1-4.3 8 11.9h-25Z" fill="#fff" fillOpacity="0.96" />
        <path d="m9.8 14.4 2.9-4.6 3.1 4.7-3-1.6-3 1.5Z" fill="#b8d7ff" />
        <path d="m17.4 16.9 3.1-4.3 3 4.5-3-1.5-3.1 1.3Z" fill="#b8d7ff" />
      </svg>
    ),
    flights: true,
    footerLine: "Your next mountain week, made simpler.",
    emptyTitle: "No weeks match",
    emptyBody: "Try loosening a filter or two to see more of the season.",
  },
  hiking: {
    section: "hiking",
    href: "#/hiking",
    navLabel: "Hiking & trekking",
    title: "UCPA Tracker · Hiking & trekking",
    logo: (
      <svg width="18" height="18" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path d="M16 4 9.5 13.5h3.2L7.5 21h6.7v6h3.6v-6h6.7l-5.2-7.5h3.2L16 4Z" fill="#fff" fillOpacity="0.96" />
      </svg>
    ),
    flights: false,
    footerLine: "Your next trail, made simpler.",
    emptyTitle: "No trips match",
    emptyBody: "Try loosening a filter or two to see more trips.",
  },
  cycling: {
    section: "cycling",
    href: "#/cycling",
    navLabel: "Cycling",
    title: "UCPA Tracker · Cycling",
    logo: (
      <svg width="19" height="19" viewBox="0 0 32 32" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="8" cy="21" r="5" />
        <circle cx="24" cy="21" r="5" />
        <path d="M8 21l5-10h8l3 10M13 11l5 10M11 8h4M21 11l1-3h3" />
      </svg>
    ),
    flights: false,
    footerLine: "Your next ride, made simpler.",
    emptyTitle: "No trips match",
    emptyBody: "Try loosening a filter or two to see more trips.",
  },
};

// Hash routing (#/hiking, #/cycling) so the static GitHub Pages build needs no server
// rewrites, and the bare URL -- every existing bookmark -- stays the ski page.
function pageFromHash() {
  const id = window.location.hash.replace(/^#\/?/, "");
  return Object.hasOwn(PAGES, id) ? id : "winter";
}

const LISTINGS_PER_PAGE = 20;
// Ticket cards are now the product UI. The legacy card and its selector stay
// wired behind this flag so the comparison view can be restored without
// reconstructing it.
const SHOW_CARD_VIEW_SWITCH = false;
const SHOW_FLIGHT_COST_TOGGLE = false;

function hasActiveFilters(filters, favOnly) {
  return (
    filters.resort.length > 0 ||
    filters.activity.length > 0 ||
    filters.tier.length > 0 ||
    filters.instructionType.length > 0 ||
    filters.month.length > 0 ||
    filters.week.length > 0 ||
    filters.ageGroup.length > 0 ||
    filters.duration.length > 0 ||
    Boolean(filters.minElevation) ||
    Boolean(filters.minPrice) ||
    Boolean(filters.maxPrice) ||
    favOnly
  );
}

export default function App() {
  const [pageId, setPageId] = useState(pageFromHash);
  useEffect(() => {
    const onHashChange = () => {
      setPageId(pageFromHash());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);
  useEffect(() => {
    document.title = PAGES[pageId].title;
  }, [pageId]);
  // Keyed by page: each page starts with its own filters, data and changelog.
  return <CatalogPage key={pageId} page={PAGES[pageId]} />;
}

// The logo is the page switch: each click goes to the next section (winter
// -> hiking -> cycling -> winter). Deliberately unlabelled as a control --
// the owner's choice (2026-12), for a tool only they use. It is a real link
// to the next page's hash, so it also works from the keyboard and names its
// destination to a screen reader. The page remounts on every switch (App
// keys it by page), which is what replays the fade-in on the tile and name.
function ModeSwitch({ page }) {
  const pages = Object.values(PAGES);
  const next = pages[(pages.indexOf(page) + 1) % pages.length];
  return (
    <a className="brand brand-switch" href={next.href} aria-label={`${page.navLabel}. Switch to ${next.navLabel}`}>
      <span className={`logo-mark logo-mark-${page.section}`}>{page.logo}</span>
      <span className="brand-copy">
        <span className="brand-kicker">UCPA Tracker</span>
        <span className="brand-text">{page.navLabel}</span>
      </span>
    </a>
  );
}

function CatalogPage({ page }) {
  const [meta, setMeta] = useState(null);
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [weeks, setWeeks] = useState([]);
  // The section's whole catalogue, loaded once: the price slider's bounds
  // come from it so they don't move as other filters narrow the list.
  const [allWeeks, setAllWeeks] = useState([]);
  const [visibleWeeks, setVisibleWeeks] = useState(LISTINGS_PER_PAGE);
  const [includeFlightCosts, setIncludeFlightCosts] = useState(page.flights);
  const [favorites, toggleFavorite] = useFavorites();
  const [favOnly, setFavOnly] = useState(false);
  const [layout, setLayout] = useState("compact");
  const [cardView, setCardView] = useState("ticket");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [showChangelog, setShowChangelog] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const requestId = useRef(0);

  useEffect(() => {
    getFilters(page.section).then(setMeta).catch((e) => setError(e.message));
  }, [page.section]);

  const dataFilterKey = JSON.stringify({
    resort: filters.resort,
    activity: filters.activity,
    tier: filters.tier,
    instructionType: filters.instructionType,
    ageGroup: filters.ageGroup,
    duration: filters.duration,
    minElevation: filters.minElevation,
    month: filters.month,
    week: filters.week,
  });
  // The price range is not in that key on purpose: it is applied here, to
  // the price each card shows (the trip total where flights are quoted),
  // which depends on the origin picked and so can't be filtered at the source.

  useEffect(() => {
    let current = true;
    getWeeks({}, page.section).then((data) => { if (current) setAllWeeks(data); }).catch(() => {});
    return () => { current = false; };
  }, [page.section]);

  useEffect(() => {
    const id = ++requestId.current;
    // Debounced so a burst of changes (typing a price, clicking several
    // checkboxes in a row) settles into one request instead of one per
    // keystroke/click -- that spam of quick requests landing out of order
    // was the actual source of the flicker, not the loading indicator itself.
    const t = setTimeout(() => {
      setLoading(true);
      getWeeks({ ...JSON.parse(dataFilterKey), sort: "price_asc" }, page.section)
        .then((data) => {
          if (id === requestId.current) setWeeks(data);
        })
        .catch((e) => {
          if (id === requestId.current) setError(e.message);
        })
        .finally(() => {
          if (id === requestId.current) setLoading(false);
        });
    }, 200);
    return () => clearTimeout(t);
  }, [dataFilterKey, page.section]);

  // A changed filter, sort, or the favorites-only view starts the listing
  // from the top again. This avoids carrying a previously expanded result
  // count into a new search.
  useEffect(() => {
    setVisibleWeeks(LISTINGS_PER_PAGE);
  }, [filters, favOnly]);

  function handleClearAll() {
    // Where you fly from is a viewing preference, not a filter -- clearing
    // filters shouldn't teleport the user back to the default origin.
    setFilters({ ...DEFAULT_FILTERS, originGroup: filters.originGroup });
    setFavOnly(false);
  }

  // Weeks with no quote for their dates borrow the region's typical fare
  // (flights pages only), so they rank and filter by a realistic total.
  const allResolved = allWeeks.map((row) => resolveFlightQuote(row, filters.originGroup));
  const estimates = page.flights ? flightEstimatesByRegion(allResolved) : new Map();
  const resolvedWeeks = applyFlightEstimates(
    weeks.map((row) => resolveFlightQuote(row, filters.originGroup)), estimates
  );
  const pricedWeeks = filterByDisplayPrice(resolvedWeeks, filters, includeFlightCosts);
  const sortedWeeks = sortCatalogForDisplay(pricedWeeks, filters.sort, includeFlightCosts);
  const priceRange = displayPriceRange(applyFlightEstimates(allResolved, estimates), includeFlightCosts)
    ?? meta?.priceRange;
  const favFilteredWeeks = filterFavoriteWeeks(sortedWeeks, favorites, favOnly);
  const displayedWeeks = favFilteredWeeks.slice(0, visibleWeeks);
  const remainingWeeks = Math.max(favFilteredWeeks.length - displayedWeeks.length, 0);
  const showSkeleton = loading && weeks.length === 0;
  const showEmpty = !loading && favFilteredWeeks.length === 0;
  const filtersActive = hasActiveFilters(filters, favOnly);
  // Matches the chip count ActiveFilters renders: one per selected value, plus
  // one each for a set price range and the favorites view.
  const activeFilterCount =
    filters.resort.length +
    filters.activity.length +
    filters.tier.length +
    filters.instructionType.length +
    filters.month.length +
    filters.week.length +
    filters.ageGroup.length +
    filters.duration.length +
    (filters.minElevation ? 1 : 0) +
    (filters.minPrice || filters.maxPrice ? 1 : 0) +
    (favOnly ? 1 : 0);
  const refreshSchedule = meta?.refreshSchedule ?? {
    time: "07:15",
    timeZone: "Europe/Riga",
    catalogueDays: 1,
    flightDays: 7,
  };

  if (error) return <div className="error">Failed to load: {error}</div>;

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header-row">
          <ModeSwitch page={page} />
          <button type="button" className="changelog-nav-button" onClick={() => setShowChangelog(true)}>
            <span className="changelog-nav-icon" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                <path d="M8 2.25a5.75 5.75 0 1 1-5.3 3.52" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                <path d="M2.2 2.5v3.7h3.7M8 4.8v3.45l2.25 1.35" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span>What&apos;s new</span>
            {(meta?.changelog?.[0]?.summary.total ?? 0) > 0 && (
              <span className="changelog-nav-badge">{meta.changelog[0].summary.total}</span>
            )}
          </button>
        </div>
      </header>

      <div className="app">
        {meta?.unknownCategories && Object.keys(meta.unknownCategories).length > 0 && (
          <p className="notice-banner">
            UCPA catalogue has values this tracker doesn&apos;t classify yet:{" "}
            {Object.entries(meta.unknownCategories)
              .map(([col, vals]) => `${col} — ${vals.join(", ")}`)
              .join(" · ")}
            . Shown as-is (untranslated / grouped under &quot;Unrated&quot;) until added to{" "}
            <code>src/levels.mjs</code> / <code>src/categories.mjs</code>.
          </p>
        )}

        {meta && (
          <ActiveFilters
            filters={filters}
            onChange={setFilters}
            favOnly={favOnly}
            onFavOnlyChange={setFavOnly}
            onClearAll={handleClearAll}
          />
        )}

        <div className="app-body">
          {meta ? (
            <FilterPanel
              meta={meta}
              priceRange={priceRange}
              value={filters}
              onChange={setFilters}
              showFlights={page.flights}
              includeFlightCosts={includeFlightCosts}
              onIncludeFlightCostsChange={setIncludeFlightCosts}
              showFlightToggle={SHOW_FLIGHT_COST_TOGGLE}
              favOnly={favOnly}
              onFavOnlyChange={setFavOnly}
              favCount={favorites.length}
            />
          ) : (
            // Reserve the sidebar's grid column from the very first paint.
            // Without this the skeleton `main` auto-places into column 1 and
            // then jumps to column 2 the moment filters.json lands and the real
            // panel appears -- the double-flash of skeletons users noticed.
            <aside className="filter-panel filter-panel--loading" aria-hidden="true">
              <div className="fp-skel fp-skel-title" />
              <div className="fp-skel fp-skel-row" />
              <div className="fp-skel fp-skel-row" />
              <div className="fp-skel fp-skel-row" />
              <div className="fp-skel fp-skel-row" />
              <div className="fp-skel fp-skel-row" />
            </aside>
          )}

          <main className={`results${loading ? " results-loading" : ""}`}>
            {/* Old results stay on screen (just dimmed) while a new request is
                in flight -- only show a skeleton/empty state when there's truly
                nothing to show yet, so results never flash to empty and back. */}
            <div className="results-toolbar">
              <div className="results-toolbar-left">
                {SHOW_CARD_VIEW_SWITCH && <div className="results-view-tabs" role="tablist" aria-label="Card design">
                  <button type="button" role="tab" aria-selected={cardView === "standard"} className={cardView === "standard" ? "active" : ""} onClick={() => setCardView("standard")}>Standard</button>
                  <button type="button" role="tab" aria-selected={cardView === "ticket"} className={cardView === "ticket" ? "active" : ""} onClick={() => setCardView("ticket")}>Tickets</button>
                </div>}
                <div className="muted small">
                  {meta
                    ? <>{displayedWeeks.length} of {favFilteredWeeks.length}<span className="count-unit"> listings</span></>
                    : "Loading…"}
                </div>
              </div>
              <div className="toolbar-controls">
                {/* Phone-only: filter controls live in a bottom sheet instead
                    of the sidebar/rail. Hidden by CSS above 720px. */}
                <button type="button" className="filters-trigger" onClick={() => setShowFilters(true)}>
                  Filters{activeFilterCount > 0 && <span className="filters-trigger-count">{activeFilterCount}</span>}
                </button>
                {cardView === "standard" && <div className="seg-control seg-control-icons">
                  <button type="button" className={`seg-icon-button${layout === "compact" ? " active" : ""}`} onClick={() => setLayout("compact")} title="Compact rows">
                    {IconLayoutCompact}
                  </button>
                  <button type="button" className={`seg-icon-button${layout === "detailed" ? " active" : ""}`} onClick={() => setLayout("detailed")} title="Detailed cards">
                    {IconLayoutDetailed}
                  </button>
                </div>}
                <div className="seg-control">
                  {SORTS.map((s) => (
                    <button
                      key={s.value}
                      type="button"
                      className={`seg-button${filters.sort === s.value ? " active" : ""}`}
                      onClick={() => setFilters({ ...filters, sort: s.value })}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {showSkeleton && (
              <div className="skeleton-list">
                {Array.from({ length: 5 }).map((_, i) => <div className="skeleton-card" key={i} />)}
              </div>
            )}

            {showEmpty && (
              <div className="empty-state">
                <div className="empty-state-icon">{IconSearch}</div>
                <div className="empty-state-title">
                  {favOnly && favorites.length === 0 ? "No favorites yet" : page.emptyTitle}
                </div>
                <div className="empty-state-body">
                  {favOnly && favorites.length === 0
                    ? "Tap the heart on any listing to save it here for later."
                    : page.emptyBody}
                </div>
                {filtersActive && (
                  <button type="button" className="clear-all-button" onClick={handleClearAll}>Clear filters</button>
                )}
              </div>
            )}

            {!showSkeleton && !showEmpty && displayedWeeks.map((d) => {
              const sharedProps = {
                d,
                includeFlightCosts,
                showFlights: page.flights,
                tripWording: !page.flights,
                favorited: favorites.includes(weekKey(d)),
                onToggleFavorite: () => toggleFavorite(weekKey(d)),
              };
              return cardView === "ticket"
                ? <TicketWeekListing key={weekKey(d)} {...sharedProps} />
                : <WeekListing key={weekKey(d)} {...sharedProps} compact={layout === "compact"} />;
            })}
            {remainingWeeks > 0 && (
              <button
                type="button"
                className="load-more-button"
                onClick={() => setVisibleWeeks((count) => count + LISTINGS_PER_PAGE)}
              >
                Load more ({Math.min(remainingWeeks, LISTINGS_PER_PAGE)} more)
              </button>
            )}
          </main>
        </div>
      </div>

      <footer className="app-footer">
        <div className="app-footer-row">
          <section className="refresh-tracker" aria-label="UCPA package refresh schedule">
            <span className="refresh-tracker-icon">{IconPeak}</span>
            <div className="refresh-tracker-copy">
              <div className="refresh-tracker-head">
                <strong>UCPA packages</strong>
                <span className="refresh-cadence">Daily</span>
              </div>
              <div className="refresh-tracker-times">
                <span>Updated <b>{fmtTimestamp(meta?.lastScrapedAt)}</b></span>
                <span>Next <b>{nextDailyRefresh(new Date(), refreshSchedule.time, refreshSchedule.timeZone)}</b></span>
              </div>
            </div>
          </section>
          {page.flights && <section className="refresh-tracker" aria-label="Flight price refresh schedule">
            <span className="refresh-tracker-icon refresh-tracker-icon-flight">{IconPlane}</span>
            <div className="refresh-tracker-copy">
              <div className="refresh-tracker-head">
                <strong>Flight prices</strong>
                <span className="refresh-cadence">Every {refreshSchedule.flightDays} days</span>
              </div>
              <div className="refresh-tracker-times">
                <span>Checked <b>{fmtTimestamp(meta?.lastFlightsRefreshAt)}</b></span>
                <span>Next <b>{nextFlightRefresh(meta?.lastFlightsRefreshAt, new Date(), refreshSchedule.flightDays, refreshSchedule.time, refreshSchedule.timeZone)}</b></span>
              </div>
            </div>
          </section>}
          <div className="footer-brand">
            <div className="footer-brand-copy">
              <strong>{page.footerLine}</strong>
              <span>
                Independent planner · Data from <a href="https://www.ucpa.com/" target="_blank" rel="noreferrer">UCPA</a> · Flights via Google Flights
              </span>
              <span className="footer-brand-attribution">
                Independent project by Reinis <i aria-hidden="true">·</i> Data from <a href="https://www.ucpa.com/" target="_blank" rel="noreferrer">UCPA</a> and flight partners <i aria-hidden="true">·</i> Figures by <a href="https://fontawesome.com/" target="_blank" rel="noreferrer">Font Awesome</a>
              </span>
            </div>
          </div>
        </div>
      </footer>

      <ChangelogPanel
        open={showChangelog}
        onClose={() => setShowChangelog(false)}
        days={meta?.changelog ?? []}
      />

      <FilterSheet
        open={showFilters}
        onClose={() => setShowFilters(false)}
        count={activeFilterCount}
        resultCount={favFilteredWeeks.length}
        onClearAll={handleClearAll}
      >
        {meta && (
          <FilterPanel
            meta={meta}
            priceRange={priceRange}
            value={filters}
            onChange={setFilters}
            showFlights={page.flights}
            includeFlightCosts={includeFlightCosts}
            onIncludeFlightCostsChange={setIncludeFlightCosts}
            showFlightToggle={SHOW_FLIGHT_COST_TOGGLE}
            favOnly={favOnly}
            onFavOnlyChange={setFavOnly}
            favCount={favorites.length}
          />
        )}
      </FilterSheet>

    </div>
  );
}
