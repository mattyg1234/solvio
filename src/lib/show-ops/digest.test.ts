import assert from "node:assert/strict";
import { test } from "node:test";

import { addDaysIso, buildDailyDigest, buildWeekAhead, isoDateInTimeZone, weekAheadNightLine } from "./digest";
import { closeSaleCopy, closeSaleRecipients } from "./close-sale";

test("isoDateInTimeZone returns a calendar date", () => {
  const iso = isoDateInTimeZone(new Date("2026-08-16T23:30:00Z"), "UTC");
  assert.equal(iso, "2026-08-16");
  assert.equal(addDaysIso("2026-08-16", -1), "2026-08-15");
});

test("daily digest leads with bookings taken yesterday", () => {
  const d = buildDailyDigest({
    reportDate: "2026-08-15",
    currency: "eur",
    merchantName: "MHT",
    takenYesterday: [
      {
        booking_ref: "SO-1",
        guest_name: "Ada",
        show_name: "MHT ACE",
        show_date: "2026-08-19",
        island: "Lanzarote",
        supplier_name: "Island Agency",
        adults: 2,
        children: 0,
        infants: 0,
        total_cost: 130,
        billing_mode: "invoice",
        payment_status: "n_a",
        created_at: "2026-08-15T10:00:00Z",
      },
    ],
    lastNightShows: [],
    tonightBus: [{ island: "Lanzarote", seats_ordered: 55, cost_total: 440, bus_pax: 10 }],
  });
  assert.match(d.subject, /1 bookings \/ 2 pax/);
  assert.match(d.text, /Island Agency/);
  assert.match(d.text, /45 left/);
});

test("close-sale emails only partners who sell that island", () => {
  const rec = closeSaleRecipients(
    [
      { name: "ACE desk", email: "ace@x.com", island: "Lanzarote", active: true },
      { name: "TFS desk", email: "tfs@x.com", island: "Tenerife", active: true },
      { name: "All", email: "all@x.com", island: "ALL", active: true },
      { name: "No mail", email: null, island: "Lanzarote", active: true },
    ],
    "Lanzarote",
  );
  assert.deepEqual(
    rec.map((r) => r.email).sort(),
    ["ace@x.com", "all@x.com"],
  );
});

test("full close copy tells them to stop selling", () => {
  const c = closeSaleCopy({
    kind: "full",
    merchantName: "MHT",
    island: "Lanzarote",
    showDate: "2026-08-19",
    showName: "MHT ACE",
    note: "Coach full",
  });
  assert.match(c.subject, /STOP SELLING/);
  assert.match(c.text, /Do not take any more bookings/);
  assert.match(c.text, /Coach full/);
});

test("week ahead shows each show's next 4 nights with sold of capacity, and no invoices", () => {
  const weekAhead = buildWeekAhead({
    from: "2026-12-21", // Monday
    products: [
      { id: "tfs", name: "MHT TENERIFE", island: "Tenerife", capacity: 85, run_weekdays: [1, 3, 5], dark_dates: ["2026-12-23"] },
      { id: "ace", name: "MHT LANZAROTE", island: "Lanzarote", capacity: 200, run_weekdays: [2], run_dates: ["2026-12-31"] },
      { id: "off", name: "Old show", island: "Tenerife", capacity: 50, run_weekdays: [1], active: false },
    ],
    bookings: [
      { show_date: "2026-12-21", product_id: "tfs", show_name: "MHT TENERIFE", island: "Tenerife", adults: 15, children: 3, infants: 1 },
      { show_date: "2026-12-21", product_id: null, show_name: "MHT TENERIFE", island: "Tenerife", adults: 2, children: 0, infants: 0 },
      { show_date: "2026-12-22", product_id: "ace", show_name: "MHT LANZAROTE", island: "Lanzarote", adults: 210, children: 0, infants: 0 },
    ],
  });
  assert.deepEqual(weekAhead.map((s) => s.name), ["MHT TENERIFE", "MHT LANZAROTE"]);
  assert.deepEqual(weekAhead[0].nights.map((n) => n.date), ["2026-12-21", "2026-12-25", "2026-12-28", "2026-12-30"]);
  assert.deepEqual(weekAhead[1].nights.map((n) => n.date), ["2026-12-22", "2026-12-29", "2026-12-31", "2027-01-05"]);
  assert.equal(weekAhead[0].nights[0].sold, 21);
  assert.equal(weekAheadNightLine(weekAhead[0].nights[0]), "Mon 21/12 · 21 of 85 sold · 64 left");
  assert.equal(weekAheadNightLine(weekAhead[1].nights[0]), "Tue 22/12 · 210 of 200 sold · over by 10");

  const d = buildDailyDigest({
    reportDate: "2026-12-20",
    currency: "eur",
    merchantName: "MHT",
    takenYesterday: [],
    lastNightShows: [],
    tonightBus: [],
    weekAhead,
  });
  assert.match(d.text, /Week ahead break down/);
  assert.match(d.html, /Week ahead break down/);
  assert.match(d.html, /Fri 25\/12 · 0 of 85 sold · 85 left/);
  assert.doesNotMatch(d.subject, /invoice/i);
  assert.doesNotMatch(d.html, /invoice/i);

  const none = buildDailyDigest({ reportDate: "2026-12-20", currency: "eur", merchantName: "MHT", takenYesterday: [], lastNightShows: [], tonightBus: [] });
  assert.doesNotMatch(none.html, /Week ahead/);
});
