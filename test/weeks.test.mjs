import test from "node:test";
import assert from "node:assert/strict";
import {
  extractBookingApiUrl, hasNoOffersState, noOffersState, offerStatus, parseBookingProduct,
} from "../src/weeks.mjs";

// Markup as served on live product pages since UCPA's 2026-11 site update.
const WIDGET = '<div class="panier-wc-wrapper relative z100"><panier-wc-one uuid="product_rdd_2580" '
  + 'agency="speedboat" nav-slot="panier-nav-slot" nav-trigger="banner" partner="1" allotment="1" '
  + 'sales-type="1"></panier-wc-one></div>';
const placeholder = (state) => '<amp-state id="reserve" class="i-amphtml-layout-container" '
  + `i-amphtml-layout="container"><script type="application/json">{"noOffersState":"${state}"}</script></amp-state>`;

test("a product page's booking widget yields the booking-API URL", () => {
  assert.equal(
    extractBookingApiUrl(WIDGET + placeholder("available")),
    "https://www.ucpa.com/panier-reservation/api/product?uuid=product_rdd_2580&partner=1&allotment=1&salesType=1"
  );
});

test("the 'available' placeholder is not an empty calendar", () => {
  // This is the regression: every live page carries this placeholder, and
  // treating it as "no offers" recorded zero weeks for every product.
  const html = WIDGET + placeholder("available");
  assert.equal(noOffersState(html), "available");
  assert.equal(hasNoOffersState(html), false);
});

test("explicit no-offer states still count as an empty calendar", () => {
  assert.equal(hasNoOffersState(placeholder("complete")), true);
  assert.equal(hasNoOffersState(placeholder("soon_available")), true);
});

test("a page missing both widgets is neither case", () => {
  assert.equal(extractBookingApiUrl("<html></html>"), null);
  assert.equal(hasNoOffersState("<html></html>"), false);
});

// Trimmed from a live /panier-reservation/api/product response (sfaargn53).
const offer = (over) => ({
  vendable: true, type: "IRESA", codeForfait: "13801", transportIncluded: 0,
  date: 1800144000, price: 1375, prediscountPrice: 1375, availability: true,
  bookedStock: 2, availableStock: 5, warrantedDeparture: false,
  minPaxNumberWarrantedDeparture: 3, nrReservations: 2, paxMax: 7, ...over,
});

test("booking offers become week rows matching the previously stored shape", () => {
  const { weeks } = parseBookingProduct({
    product: {
      nightsDuration: 5,
      offers: [
        offer({}),
        offer({ date: 1802563200, vendable: false, availability: false, availableStock: 0, bookedStock: 7, nrReservations: 7 }),
        offer({ date: 1800144000, transportIncluded: 1, price: 1600, prediscountPrice: 1600 }),
      ],
    },
  }, "sfaargn53");
  assert.deepEqual(weeks, [
    {
      code: "sfaargn53", start_date: "2027-01-17", end_date: "2027-01-22", price: 1375,
      list_price: 1375, discount_pct: 0, status: "Départ garanti au prochain inscrit",
      seats_left: 5, booked: 2,
    },
    {
      code: "sfaargn53", start_date: "2027-02-14", end_date: "2027-02-19", price: 1375,
      list_price: 1375, discount_pct: 0, status: "Complet", seats_left: 0, booked: 7,
    },
  ]);
});

test("booking parser rounds prices and derives the discount like ucpa.com", () => {
  const { weeks } = parseBookingProduct({
    product: { nightsDuration: 7, offers: [offer({ price: 944.2, prediscountPrice: 1050 })] },
  }, "abc");
  assert.equal(weeks[0].price, 945);
  assert.equal(weeks[0].list_price, 1050);
  assert.equal(weeks[0].discount_pct, 10);
  assert.equal(weeks[0].end_date, "2027-01-24");
});

test("booking parser rejects unknown payload shapes and invalid offers", () => {
  assert.throws(() => parseBookingProduct({}, "abc"), /product\.offers/);
  assert.throws(() => parseBookingProduct({ product: { offers: [offer({ date: null })] } }, "abc"), /invalid offer date/);
  assert.throws(() => parseBookingProduct({ product: { offers: [offer({ price: 0 })] } }, "abc"), /invalid offer price/);
  assert.throws(() => parseBookingProduct({ product: { offers: [offer({ availableStock: -1 })] } }, "abc"), /invalid available stock/);
});

test("status text mirrors ucpa.com in the wording already stored", () => {
  assert.equal(offerStatus(offer({ vendable: false })), "Complet");
  assert.equal(offerStatus(offer({ nrReservations: 0, minPaxNumberWarrantedDeparture: 5 })), "Départ garanti à partir de 5 inscrit(s)");
  assert.equal(offerStatus(offer({ nrReservations: 2 })), "Départ garanti au prochain inscrit");
  assert.equal(offerStatus(offer({ nrReservations: 3, availableStock: 2 })), "Plus que 2 places disponibles");
  assert.equal(offerStatus(offer({ nrReservations: 3, availableStock: 1 })), "Plus que 1 place disponible");
  assert.equal(offerStatus(offer({ nrReservations: 3, availableStock: 9 })), "Départ garanti");
  assert.equal(offerStatus(offer({ minPaxNumberWarrantedDeparture: -1, availableStock: 9 })), "Départ garanti");
});
