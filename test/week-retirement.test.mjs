import test from "node:test";
import assert from "node:assert/strict";
import { open, markWeeksChecked } from "../src/db.mjs";

function daysFromNow(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const RUN_1 = "2026-12-01T07:00:00.000Z";
const RUN_2 = "2026-12-02T07:00:00.000Z";

function fixtureDb() {
  const db = open(":memory:");
  db.prepare("INSERT INTO run (started_at, n_products) VALUES (?, 2), (?, 2)").run(RUN_1, RUN_2);
  const product = db.prepare(
    `INSERT INTO product (code, title, resort, region, activity, first_seen, last_seen)
     VALUES (?, ?, ?, 'Alpes du Nord', 'Ski alpin', ?, ?)`
  );
  product.run("listed", "Still listed", "Tignes", RUN_1, `${RUN_2.slice(0, 19)}.050Z`);
  product.run("delisted", "Gone from catalogue", "Chamonix", RUN_1, `${RUN_1.slice(0, 19)}.050Z`);
  return db;
}

const week = (db, code, start, observedAt, seats = 5) => db.prepare(
  `INSERT INTO week (code, start_date, end_date, price, seats_left, observed_at)
   VALUES (?, ?, ?, 900, ?, ?)`
).run(code, start, start, seats, observedAt);

const currentWeeks = (db) => db.prepare(
  "SELECT code, start_date FROM v_week_current ORDER BY code, start_date"
).all().map((r) => `${r.code} ${r.start_date}`);

test("weeks that have already started are retired from listings but kept in history", () => {
  const db = fixtureDb();
  week(db, "listed", daysFromNow(-3), "2026-12-02T07:01:00.000Z");
  week(db, "listed", daysFromNow(0), "2026-12-02T07:01:00.000Z");
  week(db, "listed", daysFromNow(10), "2026-12-02T07:01:00.000Z");
  assert.deepEqual(currentWeeks(db), [`listed ${daysFromNow(10)}`]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM week").get().n, 3);
  db.close();
});

test("a product missing from the latest catalogue run is retired with all its weeks", () => {
  const db = fixtureDb();
  week(db, "delisted", daysFromNow(10), "2026-12-01T07:01:00.000Z");
  week(db, "listed", daysFromNow(10), "2026-12-02T07:01:00.000Z");
  assert.deepEqual(currentWeeks(db), [`listed ${daysFromNow(10)}`]);
  assert.deepEqual(
    db.prepare("SELECT code FROM v_product_current").all().map((r) => r.code),
    ["listed"]
  );
  db.close();
});

test("a week UCPA withdrew is retired once a later calendar fetch succeeds without it", () => {
  const db = fixtureDb();
  week(db, "listed", daysFromNow(10), "2026-12-01T07:01:00.000Z");
  week(db, "listed", daysFromNow(17), "2026-12-01T07:01:00.000Z");
  // Second run: the fetch succeeded and only returned the first week.
  markWeeksChecked(db, "listed", "2026-12-02T07:00:30.000Z");
  week(db, "listed", daysFromNow(10), "2026-12-02T07:01:00.000Z");
  assert.deepEqual(currentWeeks(db), [`listed ${daysFromNow(10)}`]);
  db.close();
});

test("a successful fetch returning no weeks retires the whole calendar", () => {
  const db = fixtureDb();
  week(db, "listed", daysFromNow(10), "2026-12-01T07:01:00.000Z");
  markWeeksChecked(db, "listed", "2026-12-02T07:00:30.000Z");
  assert.deepEqual(currentWeeks(db), []);
  db.close();
});

test("a failed calendar fetch keeps the last known weeks listed", () => {
  const db = fixtureDb();
  markWeeksChecked(db, "listed", "2026-12-01T07:00:30.000Z");
  week(db, "listed", daysFromNow(10), "2026-12-01T07:01:00.000Z");
  week(db, "listed", daysFromNow(17), "2026-12-01T07:01:00.000Z");
  // Second run's fetch failed: weeks_checked_at is not advanced, nothing written.
  assert.deepEqual(currentWeeks(db), [`listed ${daysFromNow(10)}`, `listed ${daysFromNow(17)}`]);
  db.close();
});

test("products never checked under this rule keep their weeks (legacy rows)", () => {
  const db = fixtureDb();
  week(db, "listed", daysFromNow(10), "2026-11-01T07:01:00.000Z");
  assert.deepEqual(currentWeeks(db), [`listed ${daysFromNow(10)}`]);
  db.close();
});
