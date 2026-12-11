import { useId, useState } from "react";
import { IconBed, IconBus, IconHeart, IconPlane, IconPeak } from "../icons";
import ActivityArtwork from "./ActivityArtwork";
import { tripTotal } from "../staticCatalog";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fmtDate(iso) {
  if (!iso) return "";
  const [year, month, day] = iso.split("-");
  return `${day} ${MONTHS[Number(month) - 1]} ${year}`;
}

function fmtShortDate(iso, includeYear = false) {
  if (!iso) return "";
  const [year, month, day] = iso.split("-");
  return `${day} ${MONTHS[Number(month) - 1]}${includeYear ? ` ${year}` : ""}`;
}

function fmtPrice(price) {
  return `€${Math.ceil(price)}`;
}

function fmtMinutes(minutes) {
  if (minutes == null) return null;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return mins ? `${hours}h${String(mins).padStart(2, "0")}` : `${hours}h`;
}

function levelTier(level) {
  if (!level) return "—";
  const parts = level.split(" - ");
  const value = parts.length > 1 ? parts.at(-1) : level;
  return value.replace(/^intermediate to expert$/i, "Intermediate–expert");
}

function coachingLabel(value) {
  if (value === "Full coaching") return "Full";
  if (value === "Half-day coaching") return "Half-day";
  if (value === "Individual (no coaching)") return "None";
  return value || "None";
}

function googleFlightsUrl(d) {
  if (!Number.isFinite(d.flight_price)) return null;
  const query = `Flights from ${d.flight_dep} to ${d.flight_arr} on ${d.flight_depart_date} returning ${d.flight_return_date}`;
  return `https://www.google.com/travel/flights?q=${encodeURIComponent(query)}`;
}

function outboundRoute(d) {
  const segments = d.flight_outbound_segments ?? [];
  if (segments.length > 0) return [segments[0].from, ...segments.map((segment) => segment.to)].join(" → ");
  return d.flight_dep && d.flight_arr ? `${d.flight_dep} → ${d.flight_arr}` : null;
}

// One carrier both ways (or a legacy round-trip row with no separate
// return leg) reads as just "KLM"; only a genuine split trip names both.
function airlineLabel(d) {
  if (!d.flight_airline) return null;
  if (d.flight_pricing_mode === "separate" && d.flight_return_airline && d.flight_return_airline !== d.flight_airline) {
    return `${d.flight_airline} / ${d.flight_return_airline}`;
  }
  return d.flight_airline;
}

// A separately searched return is only a viability/schedule signal for a
// round-trip fare; it is not guaranteed to be the return bundled into that
// fare. Only expose a differing return route for an explicitly separate-ticket
// strategy where both one-ways are the priced itinerary.
function returnRouteLabel(d) {
  if (d.flight_pricing_mode !== "separate") return null;
  if (!d.flight_return_dep || !d.flight_return_arr) return null;
  if (d.flight_return_dep === d.flight_arr && d.flight_return_arr === d.flight_dep) return null;
  return `back ${d.flight_return_dep} → ${d.flight_return_arr}`;
}

function barcodeCode(d) {
  const resort = (d.resort || d.code || "UCPA").replace(/[^a-z0-9]/gi, "").slice(0, 3).toUpperCase();
  const [year = "", month = "", day = ""] = (d.start_date || "").split("-");
  return `${resort} · ${day}${MONTHS[Number(month) - 1]?.toUpperCase() || ""}${year.slice(-2)}`;
}

// showFlights=false (hiking, cycling) drops the Google Flights link even when a
// same-date ski quote happens to join onto a trek; tripWording swaps the
// week-and-coaching vocabulary of ski packages for trip wording.
export default function TicketWeekListing({
  d, includeFlightCosts = false, favorited = false, onToggleFavorite,
  showFlights = true, tripWording = false,
}) {
  const [open, setOpen] = useState(false);
  const [pulse, setPulse] = useState(false);
  const detailsId = useId();
  const hasFlight = Number.isFinite(d.flight_price);
  // Three states behind the same null price: never quoted, quoted before
  // this shuttle-window feature existed (details_scope 'outbound' -- no
  // window was ever applied), or quoted under current rules with nothing
  // viable. Only the last one earns the specific message; the first two
  // are indistinguishable from "we haven't properly checked yet".
  const flightUnavailableCopy = d.flight_fetched_at != null && d.flight_details_scope === "both"
    ? "No flight fits the transfer window"
    : "Flight price unavailable";
  const soldOut = Number(d.seats_left) <= 0;
  // Package + flight + the assumed shuttle (src/airports.mjs shuttleCostFor).
  const hasShuttle = hasFlight && Number.isFinite(d.flight_shuttle_price);
  const totalPrice = tripTotal(d);
  const seatsTier = soldOut ? "sold-out" : d.seats_left <= 2 ? "critical" : d.seats_left <= 5 ? "low" : "ok";
  // No quote for these dates: the figure is the region's typical fare
  // (staticCatalog applyFlightEstimates), so there is no itinerary to show
  // or link to.
  const estimated = Boolean(d.flight_estimated);
  const googleFlights = showFlights && !estimated ? googleFlightsUrl(d) : null;
  const compactFlightLine = [
    `${fmtShortDate(d.flight_depart_date)} – ${fmtShortDate(d.flight_return_date, true)}`,
    outboundRoute(d),
    airlineLabel(d),
    d.flight_stops > 0 ? `${d.flight_stops} stop${d.flight_stops === 1 ? "" : "s"}` : null,
    fmtMinutes(d.flight_duration_min),
    returnRouteLabel(d),
  ].filter(Boolean).join(" · ");

  function toggle() {
    setOpen((value) => !value);
  }

  function handleFavoriteClick(event) {
    event.stopPropagation();
    if (!favorited) {
      setPulse(true);
      setTimeout(() => setPulse(false), 400);
    }
    onToggleFavorite();
  }

  return (
    <article className={`ticket-week-card${open ? " open" : ""}${favorited ? " favorited" : ""}${soldOut ? " sold-out" : ""}`}>
      <div className="ticket-main" role="button" tabIndex={0} aria-expanded={open} aria-controls={detailsId} onClick={toggle}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggle();
          }
        }}>
        <div className="ticket-image-wrap">
          <ActivityArtwork listing={d} />
          <button type="button" className={`ticket-fav${favorited ? " active" : ""}${pulse ? " pulse" : ""}`}
            onClick={handleFavoriteClick} aria-pressed={favorited} title={favorited ? "Remove from favorites" : "Save to favorites"}>
            {IconHeart(favorited)}
          </button>
        </div>
        <div className="ticket-perf-v ticket-perf-image" aria-hidden="true"><span className="ticket-notch ticket-notch-top" /><span className="ticket-notch ticket-notch-end" /></div>
        <div className="ticket-trip">
          <div className="ticket-eyebrow-row">
            <span className="ticket-eyebrow" title={d.title}>{d.title}</span>
            {Boolean(d.is_new) && <span className="ticket-stamp">New</span>}
            {soldOut && <span className="ticket-stamp ticket-stamp-sold-out">Sold out</span>}
          </div>
          <div className="ticket-hero">
            <div className="ticket-hero-main">
              <h3 className="ticket-resort" title={d.resort}>{d.resort}</h3>
              <div className="ticket-region">
                {d.region}
                {d.ski_elevation_m != null && (
                  <span title="Median piste elevation of this ski area"> · ~{d.ski_elevation_m.toLocaleString("en-GB")} m</span>
                )}
              </div>
            </div>
            <div className="ticket-when">
              <span className="ticket-label">{tripWording ? "Starts" : "Week of"}</span>
              <span className="ticket-date">{fmtDate(d.start_date)}</span>
            </div>
          </div>
          <div className={`ticket-facts${tripWording ? " ticket-facts-trip" : ""}`}>
            <div><span className="ticket-label">Level</span><span className="ticket-value">{levelTier(d.level)}</span></div>
            {!tripWording && <div><span className="ticket-label">Coaching</span><span className="ticket-value">{coachingLabel(d.instruction_type)}</span></div>}
            <div><span className="ticket-label">{tripWording ? "Duration" : "Stay"}</span><span className="ticket-value">{d.days}d / {d.nights}n{includeFlightCosts && hasFlight ? " (+1)" : ""}</span></div>
            <div><span className="ticket-label">Age</span><span className="ticket-value">{d.age_min}–{d.age_max}</span></div>
          </div>
        </div>

        <div className="ticket-perf-v" aria-hidden="true"><span className="ticket-notch ticket-notch-top" /><span className="ticket-notch ticket-notch-end" /></div>

        <div className="ticket-stub">
          <div>
            <div className="ticket-price-row">
              <span className="ticket-price">{includeFlightCosts && estimated ? "~" : ""}{fmtPrice(includeFlightCosts ? totalPrice : d.price)}</span>
              {!includeFlightCosts && d.price_prev != null && d.delta_eur !== 0 && <span className="ticket-was">{fmtPrice(d.price_prev)}</span>}
            </div>
            {/* Icons stand in for "package", "flight" and "shuttle"; the words stay
                available as the group's accessible name and as hover titles. */}
            {includeFlightCosts && hasFlight && (
              <div className="ticket-price-breakdown ticket-price-parts" role="group"
                aria-label={`${fmtPrice(d.price)} package plus ${fmtPrice(d.flight_price)} flight${hasShuttle ? ` plus about ${fmtPrice(d.flight_shuttle_price)} shuttle` : ""}`}>
                <span className="ticket-price-part" title="Package">{IconBed}{fmtPrice(d.price)}</span>
                <span aria-hidden="true">+</span>
                <span className="ticket-price-part" title={estimated ? "Flight, typical fare for this region" : "Flight"}>{IconPlane}{estimated ? "~" : ""}{fmtPrice(d.flight_price)}</span>
                {hasShuttle && <>
                  <span aria-hidden="true">+</span>
                  <span className="ticket-price-part" title="Shuttle, estimated">{IconBus}~{fmtPrice(d.flight_shuttle_price)}</span>
                </>}
              </div>
            )}
            {includeFlightCosts && !hasFlight && <div className="ticket-price-breakdown">{flightUnavailableCopy}</div>}
          </div>
          <div className="ticket-seat-block">
            <div className={`ticket-seats ticket-seats-${seatsTier}`}>{soldOut ? "Sold out" : `${d.seats_left} seat${d.seats_left === 1 ? "" : "s"} left`}</div>
          </div>
          <div className="ticket-barcode" aria-hidden="true"><span className="ticket-bars" /><span className="ticket-barcode-code">{barcodeCode(d)}</span></div>
        </div>
      </div>

      <div className="ticket-tear" aria-hidden="true"><span className="ticket-notch ticket-notch-left" /><span className="ticket-notch ticket-notch-right" /></div>

      <div className="ticket-foot">
        <div className="ticket-foot-row" role="button" tabIndex={0} aria-label="Toggle trip details" aria-expanded={open} aria-controls={detailsId}
          onClick={toggle}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              toggle();
            }
          }}>
          {includeFlightCosts && (
            <div className="ticket-flight-summary">
              {estimated
                ? <span>No flight quote for these dates yet · using the typical fare for this region</span>
                : hasFlight ? <>{IconPlane}<span>{compactFlightLine}</span></> : <span>{flightUnavailableCopy}</span>}
            </div>
          )}
          <div className="ticket-links">
            {googleFlights && <a className="ticket-link-button" href={googleFlights} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()}>{IconPlane}<span>Google Flights</span></a>}
            <a className="ticket-link-button" href={d.url} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()}>{IconPeak}<span>View UCPA</span></a>
          </div>
        </div>

        <div className="ticket-details" id={detailsId} inert={!open}>
          <div className="ticket-details-clip">
            <div className="ticket-details-grid">
              <div className="ticket-detail-column"><h4>Trip</h4><p>{d.activity}</p>{d.accommodation && <p className="ticket-dim">{d.accommodation}</p>}</div>
              {d.includes?.length > 0 && <div className="ticket-detail-column"><h4>Included</h4><ul>{d.includes.map((item) => <li key={item}>{item}</li>)}</ul></div>}
              {d.excludes?.length > 0 && <div className="ticket-detail-column"><h4>Not included</h4><ul>{d.excludes.map((item) => <li key={item}>{item}</li>)}</ul></div>}
              {d.options?.length > 0 && <div className="ticket-detail-column"><h4>Add-on options</h4><ul>{d.options.map((item) => <li key={item}>{item}</li>)}</ul></div>}
            </div>
          </div>
        </div>
      </div>
    </article>
  );
}
