import { useState } from "react";
import { durationLabel, monthLabel, weekRangeLabel } from "../formatters";

// Collapsed by default -- the panel grows to fit whatever the user opens
// instead of scrolling internally, so starting every group closed keeps it
// short until they actually go looking for something.
function Collapsible({ label, activeCount, defaultOpen = false, fitContent = false, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`filter-group${fitContent ? " filter-group-fit-content" : ""}`}>
      <button type="button" className="filter-group-header" onClick={() => setOpen(!open)}>
        <span className="filter-group-title">
          {label}
          {activeCount > 0 && <span className="filter-group-count">{activeCount}</span>}
        </span>
        <span className={`chevron${open ? " open" : ""}`}>&#9662;</span>
      </button>
      {open && <div className="filter-group-content">{children}</div>}
    </div>
  );
}

function Checkbox({ checked, onChange, count, children }) {
  return (
    <label className="checkbox-row">
      <input type="checkbox" checked={checked} onChange={onChange} />
      <span className="checkbox-label">{children}</span>
      {count != null && <span className="checkbox-count">{count}</span>}
    </label>
  );
}

// A real checkbox underneath, just recolored to look like a switch -- kept
// as a native input on purpose (focusable, spacebar-toggleable, announced
// correctly by screen readers), not a clickable div.
function Toggle({ checked, onChange, children }) {
  return (
    <label className="switch-row">
      <span>{children}</span>
      <input type="checkbox" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

const PRICE_STEP = 50;
const ELEVATION_STEP = 50;
const fmtEuro = (n) => `€${n.toLocaleString("en-GB")}`;
const fmtMeters = (n) => `${n.toLocaleString("en-GB")} m`;

// Two native range inputs stacked on one track: each stays focusable and
// arrow-key adjustable, and only their thumbs take pointer events (App.css
// .price-range-input) so either handle can be grabbed. The bounds are the
// catalogue's own price range widened to whole steps; a handle resting on
// its bound means "no limit" and clears that side of the filter.
function PriceRange({ range, minPrice, maxPrice, onChange }) {
  const floor = Math.floor((range?.min ?? 0) / PRICE_STEP) * PRICE_STEP;
  const ceil = Math.max(Math.ceil((range?.max ?? 0) / PRICE_STEP) * PRICE_STEP, floor + PRICE_STEP);
  const clamp = (n) => Math.min(Math.max(n, floor), ceil);
  const lo = Math.min(minPrice ? clamp(Number(minPrice)) : floor, ceil - PRICE_STEP);
  const hi = Math.max(maxPrice ? clamp(Number(maxPrice)) : ceil, lo + PRICE_STEP);
  const pct = (n) => ((n - floor) / (ceil - floor)) * 100;
  const active = lo > floor || hi < ceil;
  const emit = (nextLo, nextHi) => onChange({
    minPrice: nextLo > floor ? String(nextLo) : "",
    maxPrice: nextHi < ceil ? String(nextHi) : "",
  });
  return (
    <div className="price-range">
      <div className="price-range-head">
        <span className="price-range-readout">{fmtEuro(lo)} – {fmtEuro(hi)}</span>
        {active && <button type="button" className="price-range-reset" onClick={() => emit(floor, ceil)}>Reset</button>}
      </div>
      <div className="price-range-track">
        <div className="price-range-rail" />
        <div className="price-range-fill" style={{ left: `${pct(lo)}%`, width: `${pct(hi) - pct(lo)}%` }} />
        <input
          type="range" className="price-range-input" aria-label="Minimum price in euros"
          min={floor} max={ceil} step={PRICE_STEP} value={lo}
          onChange={(e) => emit(Math.min(Number(e.target.value), hi - PRICE_STEP), hi)}
        />
        <input
          type="range" className="price-range-input" aria-label="Maximum price in euros"
          min={floor} max={ceil} step={PRICE_STEP} value={hi}
          onChange={(e) => emit(lo, Math.max(Number(e.target.value), lo + PRICE_STEP))}
        />
      </div>
      <div className="price-range-bounds"><span>{fmtEuro(floor)}</span><span>{fmtEuro(ceil)}</span></div>
    </div>
  );
}

// Single-handle minimum threshold on each resort's median piste elevation
// (src/resorts.mjs). Resting on the left bound means "any elevation" and
// clears the filter; dragging right keeps only resorts at or above that mark.
function ElevationFloor({ range, minElevation, onChange }) {
  const floor = Math.floor((range?.min ?? 0) / ELEVATION_STEP) * ELEVATION_STEP;
  const ceil = Math.max(Math.ceil((range?.max ?? 0) / ELEVATION_STEP) * ELEVATION_STEP, floor + ELEVATION_STEP);
  const clamp = (n) => Math.min(Math.max(n, floor), ceil);
  const lo = minElevation ? clamp(Number(minElevation)) : floor;
  const pct = (n) => ((n - floor) / (ceil - floor)) * 100;
  const active = lo > floor;
  const emit = (nextLo) => onChange({ minElevation: nextLo > floor ? String(nextLo) : "" });
  return (
    <div className="price-range">
      <div className="price-range-head">
        <span className="price-range-readout">{active ? `${fmtMeters(lo)}+` : "Any"}</span>
        {active
          ? <button type="button" className="price-range-reset" onClick={() => emit(floor)}>Reset</button>
          : <span className="elevation-hint">Median piste height</span>}
      </div>
      <div className="price-range-track">
        <div className="price-range-rail" />
        <div className="price-range-fill" style={{ left: `${pct(lo)}%`, width: `${100 - pct(lo)}%` }} />
        <input
          type="range" className="price-range-input" aria-label="Minimum median piste elevation in meters"
          min={floor} max={ceil} step={ELEVATION_STEP} value={lo}
          onChange={(e) => emit(Number(e.target.value))}
        />
      </div>
      <div className="price-range-bounds"><span>{fmtMeters(floor)}</span><span>{fmtMeters(ceil)}</span></div>
    </div>
  );
}

export default function FilterPanel({
  meta, value, onChange,
  // Bounds for the price slider, in the price the cards show; falls back to
  // the catalogue's package price range until the page has computed it.
  priceRange,
  includeFlightCosts, onIncludeFlightCostsChange,
  showFlightToggle = true,
  // Pages without flight quotes (hiking, cycling) hide "Flying from".
  showFlights = true,
  favOnly, onFavOnlyChange, favCount,
}) {
  const set = (patch) => onChange({ ...value, ...patch });
  const toggleIn = (key, opt) => {
    const list = value[key] ?? [];
    set({ [key]: list.includes(opt) ? list.filter((v) => v !== opt) : [...list, opt] });
  };
  const toggleMonth = (m) => {
    const months = value.month;
    if (months.includes(m)) {
      set({
        month: months.filter((v) => v !== m),
        week: (value.week ?? []).filter((w) => !w.startsWith(`${m}-`)),
      });
    } else {
      set({ month: [...months, m] });
    }
  };
  const countOf = (counts, key) => counts?.[key] ?? 0;
  const hasElevationFilter = meta.elevationRange?.min != null && meta.elevationRange.max > meta.elevationRange.min;

  return (
    <aside className="filter-panel">
      <h2>Filters</h2>

      {/* First control on purpose: where you fly from reprices every card,
          so it's the decision users start with. Berlin is the one kept
          current; the other origins show their last stored quotes. */}
      {showFlights && meta.originGroups?.length > 1 && (
        <div className="filter-group filter-group-fit-content">
          <div className="filter-group-title filter-group-title-static">Flying from</div>
          <div className="seg-control seg-control-block">
            {meta.originGroups.map((group) => (
              <button
                key={group.id}
                type="button"
                className={`seg-button${value.originGroup === group.id ? " active" : ""}`}
                onClick={() => set({ originGroup: group.id })}
              >
                {group.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <Collapsible label="Month" activeCount={value.month.length + (value.week?.length ?? 0)}>
        {meta.months.map((m) => {
          const checked = value.month.includes(m);
          const weeks = meta.weeksByMonth?.[m] ?? [];
          return (
            <div key={m} className="month-option">
              <Checkbox checked={checked} onChange={() => toggleMonth(m)} count={countOf(meta.monthCounts, m)}>
                {monthLabel(m)}
              </Checkbox>
              {checked && weeks.length > 0 && (
                <div className="month-weeks" role="group" aria-label={`Weeks in ${monthLabel(m)}`}>
                  {weeks.map((w) => (
                    <Checkbox
                      key={w}
                      checked={(value.week ?? []).includes(w)}
                      onChange={() => toggleIn("week", w)}
                      count={countOf(meta.weekCounts, w)}
                    >
                      {weekRangeLabel(w)}
                    </Checkbox>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </Collapsible>

      {meta.durationGroups?.length > 0 && <Collapsible label="Duration" activeCount={value.duration.length} fitContent>
        {meta.durationGroups.map((band) => (
          <Checkbox key={band} checked={value.duration.includes(band)} onChange={() => toggleIn("duration", band)} count={countOf(meta.durationCounts, band)}>
            {durationLabel(band)}
          </Checkbox>
        ))}
      </Collapsible>}

      <Collapsible label="Resort" activeCount={value.resort.length}>
        {Object.entries(meta.resortsByRegion).map(([region, resorts]) => (
          <div className="subgroup" key={region}>
            <div className="subgroup-label">{region}</div>
            {resorts.map((r) => (
              <Checkbox key={r} checked={value.resort.includes(r)} onChange={() => toggleIn("resort", r)} count={countOf(meta.resortCounts, r)}>
                {r}
              </Checkbox>
            ))}
          </div>
        ))}
      </Collapsible>

      {hasElevationFilter && (
        <Collapsible label="Elevation" activeCount={value.minElevation ? 1 : 0}>
          <ElevationFloor range={meta.elevationRange} minElevation={value.minElevation} onChange={set} />
        </Collapsible>
      )}

      {/* A page with a single activity (hiking) has nothing to choose here. */}
      {meta.activities.length > 1 && <Collapsible label="Activity" activeCount={value.activity.length}>
        {meta.activities.map((a) => (
          <Checkbox key={a} checked={value.activity.includes(a)} onChange={() => toggleIn("activity", a)} count={countOf(meta.activityCounts, a)}>
            {a}
          </Checkbox>
        ))}
      </Collapsible>}

      <Collapsible label="Level" activeCount={value.tier.length}>
        {meta.tiers.map((t) => (
          <Checkbox key={t} checked={value.tier.includes(t)} onChange={() => toggleIn("tier", t)} count={countOf(meta.tierCounts, t)}>
            {t}
          </Checkbox>
        ))}
      </Collapsible>

      {/* Coaching hours are a ski-school notion; hiking products carry none. */}
      {meta.instructionTypes.length > 0 && <Collapsible label="Instruction" activeCount={value.instructionType.length}>
        {meta.instructionTypes.map((t) => (
          <Checkbox key={t} checked={value.instructionType.includes(t)} onChange={() => toggleIn("instructionType", t)} count={countOf(meta.instructionTypeCounts, t)}>
            {t}
          </Checkbox>
        ))}
      </Collapsible>}

      <Collapsible label="Age" activeCount={value.ageGroup.length} fitContent>
        {meta.ageGroups.map((group) => (
          <Checkbox key={group} checked={value.ageGroup.includes(group)} onChange={() => toggleIn("ageGroup", group)} count={countOf(meta.ageGroupCounts, group)}>
            {group.replace("-", "–")}
          </Checkbox>
        ))}
      </Collapsible>

      <Collapsible label="Price" activeCount={value.minPrice || value.maxPrice ? 1 : 0}>
        <PriceRange range={priceRange ?? meta.priceRange} minPrice={value.minPrice} maxPrice={value.maxPrice} onChange={set} />
      </Collapsible>

      <div className="filter-panel-switches">
        {showFlightToggle && <Toggle checked={includeFlightCosts} onChange={onIncludeFlightCostsChange}>
          Include flight costs
        </Toggle>}
        <Toggle checked={favOnly} onChange={onFavOnlyChange}>
          Favorites{favCount > 0 && <span className="switch-count">{favCount}</span>}
        </Toggle>
      </div>
    </aside>
  );
}
