const MONTH_NAMES = {
  "01": "Jan", "02": "Feb", "03": "Mar", "04": "Apr", "05": "May", "06": "Jun",
  "07": "Jul", "08": "Aug", "09": "Sep", "10": "Oct", "11": "Nov", "12": "Dec",
};

// Duration band id -> label: "5-6" -> "5–6 days", "17-" -> "17+ days".
export function durationLabel(band) {
  const [min, max] = String(band).split("-");
  return max ? `${min}–${max} days` : `${min}+ days`;
}

export function monthLabel(ym) {
  const [y, m] = ym.split("-");
  return `${MONTH_NAMES[m] ?? m} ${y}`;
}
