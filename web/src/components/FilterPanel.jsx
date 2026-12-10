import { useState } from "react";
import { durationLabel, monthLabel } from "../formatters";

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
const fmtEuro = (n) => `€${n.toLocaleString("en-GB")}`;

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
    const list = value[key];
    set({ [key]: list.includes(opt) ? list.filter((v) => v !== opt) : [...list, opt] });
  };
  const countOf = (counts, key) => counts?.[key] ?? 0;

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

      <Collapsible label="Month" activeCount={value.month.length} fitContent>
        {meta.months.map((m) => (
          <Checkbox key={m} checked={value.month.includes(m)} onChange={() => toggleIn("month", m)}>
            {monthLabel(m)}
          </Checkbox>
        ))}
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
