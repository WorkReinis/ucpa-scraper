// Per-date price + availability, the thing the listing cards can't give you.
//
// Since UCPA's November 2026 site update, every product page embeds a
// booking web component instead of the old AMP reserve widget:
//   <panier-wc-one uuid="product_..." partner="1" allotment="1" sales-type="1">
// Its bundle (/panier-reservation/web-components/ucpa-booking-configurator-
// bundle.js) hydrates from one JSON endpoint:
//   /panier-reservation/api/product?uuid=...&partner=1&allotment=1&salesType=1
// whose `product.offers` array *is* the full week calendar: one entry per
// (week, with/without transport), each with its own price and live stock.
// Plain GET, no auth, no cookies -- confirmed live 2026-12-09.
//
// The old <amp-state id="reserve" src="/api/product/{id}"> endpoint is gone
// (it answers HTTP 500). The page still renders an inlined reserve state, but
// it is now just a placeholder: {"noOffersState":"available"} on a page that
// *does* have dates on sale. Treating every inlined state as "zero weeks" is
// exactly what silently emptied the calendar for every product from the
// 2026-11-22 run onwards -- so only a non-"available" state counts as a
// legitimate empty calendar, and only when the booking widget is missing.
// The one other legitimate widget-less page is a product sold offline only
// ("Séjour non réservable en ligne") -- see isNotBookableOnline() below.

import { writeDiagnostic } from "./diagnostics.mjs";

const BOOKING_WIDGET_RE = /<panier-wc-one\b([^>]*)>/;
const BOOKING_API = "https://www.ucpa.com/panier-reservation/api/product";

function attr(attrs, name) {
  const m = attrs.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? m[1].replace(/&amp;/g, "&") : null;
}

/** Pull the booking-API URL out of a product page's raw HTML, or null. */
export function extractBookingApiUrl(html) {
  const m = html.match(BOOKING_WIDGET_RE);
  if (!m) return null;
  const uuid = attr(m[1], "uuid");
  if (!uuid) return null;
  // Same four parameters, same order, the bundle itself sends.
  const params = new URLSearchParams({
    uuid,
    partner: attr(m[1], "partner") ?? "1",
    allotment: attr(m[1], "allotment") ?? "1",
    salesType: attr(m[1], "sales-type") ?? "1",
  });
  return `${BOOKING_API}?${params}`;
}

const NO_OFFERS_RE = /<amp-state\s+id="reserve"[^>]*>\s*<script type="application\/json">\s*\{"noOffersState":"([^"]*)"/;

/** The page's inlined reserve placeholder ("available", "complete",
 *  "soon_available", ...), or null if there is none. */
export function noOffersState(html) {
  return html.match(NO_OFFERS_RE)?.[1] ?? null;
}

/** True only when the page explicitly declares it has nothing on sale.
 *  "available" is the placeholder on pages that DO have offers. */
export function hasNoOffersState(html) {
  const state = noOffersState(html);
  return state != null && state !== "available";
}

// Some products are sold by phone/paper form only -- e.g. the "séjour adapté"
// (adapted, for disabled travellers) packages. Their page carries no booking
// widget at all, just a banner where the widget would be:
//   <span class="bold align-bottom">Séjour non réservable en ligne, voir
//   rubrique &quot;formalités&quot;.</span>
// (confirmed live 2026-12-09 on /sejour/grand-serre-chevalier/47216-...).
// Its reserve placeholder still reads "available", so hasNoOffersState()
// alone doesn't cover it. Match the banner's exact wording -- a generic
// "réserv" or "contact" match would also hit every page's nav/footer and
// hide a real layout change.
const NOT_BOOKABLE_ONLINE_RE = /S[ée]jour non r[ée]servable en ligne\b/i;

/** True when the page explicitly says the product can't be booked online. */
export function isNotBookableOnline(html) {
  return NOT_BOOKABLE_ONLINE_RE.test(html.replace(/&eacute;/g, "é"));
}

const PARIS_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit",
});

/** Unix seconds -> "YYYY-MM-DD", as the calendar day in France (which is how
 *  UCPA's own widget renders it). Offers are stamped at midnight UTC, so this
 *  never changes the day in practice; it just can't drift if that changes. */
function isoFromUnix(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`invalid offer date: ${seconds ?? "null"}`);
  return PARIS_DATE.format(new Date(n * 1000));
}

function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Mirrors the booking bundle's own status logic (AM/MM in the bundle), so the
// tracker shows what ucpa.com shows. Worded exactly like the old API's
// status.message strings already stored in `week.status` -- including the
// "inscrit(s)" spelling -- so history and the status filter stay continuous.
const LOW_STOCK_THRESHOLD = 3;

export function offerStatus(o) {
  if (!o.vendable) return "Complet";
  const minPax = Number(o.minPaxNumberWarrantedDeparture);
  const needed = Number.isFinite(minPax) && minPax > 0 ? minPax - (Number(o.nrReservations) || 0) : 0;
  if (needed > 1) return `Départ garanti à partir de ${minPax} inscrit(s)`;
  if (needed === 1) return "Départ garanti au prochain inscrit";
  const stock = Number(o.availableStock) || 0;
  if (stock > 0 && stock <= LOW_STOCK_THRESHOLD) {
    return stock > 1 ? `Plus que ${stock} places disponibles` : "Plus que 1 place disponible";
  }
  return "Départ garanti";
}

/**
 * Booking-API response -> one week row per date. Deliberately keeps every
 * date, including ones with availableStock 0 or vendable:false -- "this week
 * just sold out" is exactly the signal this tracker exists to catch, not
 * noise to filter.
 *
 * availableStock is the *remaining* seat count, not total capacity;
 * bookedStock is the social-proof "N booked so far", kept alongside.
 *
 * transportIncluded:0 is the one canonical, comparable price per date -- it's
 * also what the listing cards quote. Transport-inclusive offers fan out per
 * pickup city and are deliberately ignored: the app tracks the package's
 * hors-transport price only.
 */
export function parseBookingProduct(json, code) {
  const product = json?.product;
  if (!product || typeof product !== "object" || !Array.isArray(product.offers)) {
    throw new Error("booking response is missing product.offers[]");
  }
  const nights = product.nightsDuration == null ? null : Number(product.nightsDuration);
  if (nights != null && (!Number.isInteger(nights) || nights <= 0)) {
    throw new Error(`invalid product duration: ${product.nightsDuration}`);
  }

  const byDate = new Map();
  for (const o of product.offers) {
    if (!o || o.transportIncluded) continue;
    const start = isoFromUnix(o.date);
    const price = Number(o.price);
    const listPrice = o.prediscountPrice == null ? price : Number(o.prediscountPrice);
    if (!Number.isFinite(price) || price <= 0) throw new Error(`invalid offer price for ${start}`);
    if (!Number.isFinite(listPrice) || listPrice <= 0) throw new Error(`invalid offer list price for ${start}`);
    if (o.availableStock != null && (!Number.isInteger(Number(o.availableStock)) || Number(o.availableStock) < 0)) {
      throw new Error(`invalid available stock for ${start}`);
    }
    byDate.set(start, {
      code,
      start_date: start,
      end_date: nights != null ? addDays(start, nights) : null,
      price: Math.ceil(price),
      list_price: Math.ceil(listPrice),
      // Same formula as the bundle's discountPercentage.
      discount_pct: listPrice > price ? Math.round(100 - (price * 100) / listPrice) : 0,
      status: offerStatus(o),
      seats_left: o.availableStock ?? null,
      booked: o.bookedStock ?? null,
    });
  }
  return { weeks: [...byDate.values()] };
}

async function getText(url, headers) {
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error(`HTTP ${r.status} on ${url}`);
  return r.text();
}

/**
 * Fetch a product page, follow it to the booking API, return both the week
 * rows and the raw page HTML -- callers that also want src/details.mjs's
 * package-composition data can reuse that HTML instead of fetching the same
 * page twice.
 */
export async function fetchWeeks(code, productUrl, ua) {
  const html = await getText(productUrl, {
    "user-agent": ua, "accept-language": "fr-FR,fr;q=0.9,en;q=0.8",
  });

  const apiUrl = extractBookingApiUrl(html);
  if (!apiUrl) {
    // Legitimate zero-week products: nothing on sale right now, or not sold
    // online at all. Anything else without a widget is a layout change.
    if (hasNoOffersState(html)) return { html, weeks: [], bookableOnline: true };
    if (isNotBookableOnline(html)) return { html, weeks: [], bookableOnline: false };
    writeDiagnostic(`${code}-missing-booking-widget`, html, "html");
    throw new Error(`no booking widget on ${productUrl} -- page layout may have changed`);
  }

  const body = await getText(apiUrl, {
    "user-agent": ua,
    accept: "application/json",
    "accept-language": "fr-FR,fr;q=0.9,en;q=0.8",
    referer: productUrl,
  });

  let weeks;
  try {
    ({ weeks } = parseBookingProduct(JSON.parse(body), code));
  } catch (error) {
    writeDiagnostic(`${code}-invalid-booking-response`, body, "json");
    throw error;
  }
  // A page that says it has dates on sale but whose API returns none is a
  // broken scrape, not an empty calendar -- fail it so the run's failure-rate
  // guard can see it.
  if (weeks.length === 0 && !hasNoOffersState(html)) {
    writeDiagnostic(`${code}-empty-booking-response`, body, "json");
    throw new Error(`booking API returned no package-only offers for ${productUrl}`);
  }
  return { html, weeks, bookableOnline: true };
}
