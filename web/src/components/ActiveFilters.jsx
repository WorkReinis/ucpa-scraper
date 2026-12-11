import { durationLabel, elevationLabel, monthLabel, weekRangeLabel } from "../formatters";

// One row per active filter value, each removable on its own, plus a
// "Clear all". Reads the same `filters` object FilterPanel edits and calls
// the same `onChange` App.jsx already passes it -- this is just another
// view onto that state, not a second source of truth.
const LIST_GROUPS = [
  { key: "month", group: "Month", label: monthLabel },
  { key: "week", group: "Week", label: (value) => weekRangeLabel(value, { includeYear: true }) },
  { key: "duration", group: "Duration", label: durationLabel },
  { key: "resort", group: "Resort" },
  { key: "activity", group: "Activity" },
  { key: "tier", group: "Level" },
  { key: "instructionType", group: "Instruction" },
  { key: "ageGroup", group: "Age", label: (value) => value.replace("-", "–") },
];

export default function ActiveFilters({ filters, onChange, favOnly, onFavOnlyChange, onClearAll }) {
  const chips = [];

  for (const { key, group, label } of LIST_GROUPS) {
    for (const val of filters[key] ?? []) {
      chips.push({
        id: `${key}-${val}`,
        group,
        label: label ? label(val) : val,
        remove: key === "month"
          ? () => onChange({
            ...filters,
            month: filters.month.filter((v) => v !== val),
            week: (filters.week ?? []).filter((w) => !w.startsWith(`${val}-`)),
          })
          : () => onChange({ ...filters, [key]: (filters[key] ?? []).filter((v) => v !== val) }),
      });
    }
  }

  if (filters.minElevation) {
    chips.push({
      id: "elevation",
      group: "Elevation",
      label: elevationLabel(filters.minElevation),
      remove: () => onChange({ ...filters, minElevation: "" }),
    });
  }

  if (filters.minPrice || filters.maxPrice) {
    chips.push({
      id: "price",
      group: "Price",
      label: `€${filters.minPrice || "0"}–${filters.maxPrice || "∞"}`,
      remove: () => onChange({ ...filters, minPrice: "", maxPrice: "" }),
    });
  }

  // The origin gets no chip on purpose: it's a viewing preference, not a
  // filter that narrows results.

  if (favOnly) {
    chips.push({ id: "favorites", group: "View", label: "Favorites", remove: () => onFavOnlyChange(false) });
  }

  if (chips.length === 0) return null;

  return (
    <div className="active-filters">
      <span className="active-filters-label">Active</span>
      {chips.map((chip) => (
        <button type="button" key={chip.id} className="chip-pill" onClick={chip.remove}>
          <span className="chip-pill-group">{chip.group}</span>
          <span>{chip.label}</span>
          <span className="chip-pill-close" aria-hidden="true">×</span>
        </button>
      ))}
      <button type="button" className="clear-all-button" onClick={onClearAll}>Clear all</button>
    </div>
  );
}
