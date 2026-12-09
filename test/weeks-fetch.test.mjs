import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// fetchWeeks writes a diagnostic on failure; keep those out of the checkout.
// Set before importing: src/diagnostics.mjs reads the directory at load time.
const diagDir = fs.mkdtempSync(path.join(os.tmpdir(), "ucpa-weeks-"));
process.env.SCRAPE_DIAGNOSTICS_DIR = diagDir;
const { fetchWeeks, isNotBookableOnline } = await import("../src/weeks.mjs");

const realFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = realFetch;
  fs.rmSync(diagDir, { recursive: true, force: true });
});

/** Serve `pages[url]` as HTML/JSON; any other URL is a test failure. */
function serve(pages) {
  globalThis.fetch = async (url) => {
    const body = pages[url];
    if (body === undefined) throw new Error(`unexpected fetch: ${url}`);
    return { ok: true, status: 200, text: async () => body };
  };
}

const URL = "https://www.ucpa.com/sejour/grand-serre-chevalier/47216-sejour-adapte-ski-plein-temps-vacances";
const placeholder = '<amp-state id="reserve" class="i-amphtml-layout-container" i-amphtml-layout="container">'
  + '<script type="application/json">{"noOffersState":"available"}</script></amp-state>';
// Markup as served live on 2026-12-09 for the adapted-ski page: the banner
// sits where the booking widget would, and the placeholder still says
// "available".
const NOT_BOOKABLE_PAGE = '<html><h1>Séjour adapté Ski plein temps</h1><div class="invert"><div class="container">'
  + '<div class="flex justify-center p2"><span class="bold align-bottom">Séjour non réservable en ligne, '
  + 'voir rubrique &quot;formalités&quot;.</span></div></div></div>' + placeholder + "</html>";
// Strings every ordinary page carries in its nav/footer -- these must not
// count as "not bookable".
const ORDINARY_CHROME = '<a href="/contact">Contact &amp; points de vente</a><a>Réserver en groupe</a>'
  + "<p>Possibilité de réserver une chambre de 2 au moment de l'inscription</p>";

test("the 'non réservable en ligne' banner is recognised, ordinary page chrome is not", () => {
  assert.equal(isNotBookableOnline(NOT_BOOKABLE_PAGE), true);
  assert.equal(isNotBookableOnline("<span>S&eacute;jour non r&eacute;servable en ligne</span>"), true);
  assert.equal(isNotBookableOnline(ORDINARY_CHROME + placeholder), false);
});

test("a product not bookable online is a legitimate zero-week product", async () => {
  serve({ [URL]: NOT_BOOKABLE_PAGE });
  const result = await fetchWeeks("47216", URL, "test");
  assert.deepEqual(result.weeks, []);
  assert.equal(result.bookableOnline, false);
  assert.equal(result.html, NOT_BOOKABLE_PAGE);
});

test("a page with neither widget nor banner is still a layout change", async () => {
  const page = "<html>" + ORDINARY_CHROME + placeholder + "</html>";
  serve({ [URL]: page });
  await assert.rejects(fetchWeeks("47216", URL, "test"), /no booking widget .* page layout may have changed/);
});

test("the booking widget wins over the banner when both are present", async () => {
  const widget = '<panier-wc-one uuid="product_rdd_1" partner="1" allotment="1" sales-type="1"></panier-wc-one>';
  const api = "https://www.ucpa.com/panier-reservation/api/product?uuid=product_rdd_1&partner=1&allotment=1&salesType=1";
  serve({
    [URL]: widget + NOT_BOOKABLE_PAGE,
    [api]: JSON.stringify({
      product: {
        nightsDuration: 7,
        offers: [{ vendable: true, transportIncluded: 0, date: 1800144000, price: 900, availableStock: 5 }],
      },
    }),
  });
  const result = await fetchWeeks("47216", URL, "test");
  assert.equal(result.weeks.length, 1);
  assert.equal(result.bookableOnline, true);
});
