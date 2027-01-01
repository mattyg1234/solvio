import assert from "node:assert/strict";
import test from "node:test";

import { lastYearDate, lastYearIsland, lastYearPaxByNight, parseLastYearCsv, paxByIsland, yearOnYearPct, yoyWindows } from "@/lib/show-ops/last-year";

test("dates: ISO and UK day-first", () => {
  assert.equal(lastYearDate("2025-11-08"), "2025-11-08");
  assert.equal(lastYearDate("08/11/2025"), "2025-11-08");
  assert.equal(lastYearDate("8/11/25"), "2025-11-08");
  assert.equal(lastYearDate("31/02/2025"), null);
});

test("islands: office codes", () => {
  assert.equal(lastYearIsland("ACE"), "Lanzarote");
  assert.equal(lastYearIsland("lpa"), "Gran Canaria");
  assert.equal(lastYearIsland("Tenerife"), "Tenerife");
  assert.equal(lastYearIsland("Mars"), null);
});

test("csv with header in any order, sums repeats, reports bad lines", () => {
  const { rows, skipped } = parseLastYearCsv("Island,Pax,Date\nACE,80,07/11/2025\nACE,2,07/11/2025\nTFS,105,07/11/2025\nxx,1,07/11/2025\n");
  assert.deepEqual(rows, [
    { show_date: "2025-11-07", island: "Lanzarote", pax: 82 },
    { show_date: "2025-11-07", island: "Tenerife", pax: 105 },
  ]);
  assert.deepEqual(skipped, [5]);
});

test("csv without header", () => {
  assert.deepEqual(parseLastYearCsv("2025-11-07,Lanzarote,82").rows, [{ show_date: "2025-11-07", island: "Lanzarote", pax: 82 }]);
});

test("imported figure wins for its night and island, Hub fills the rest", () => {
  const m = lastYearPaxByNight(
    [
      { show_date: "2025-11-07", island: "Lanzarote", pax: 5 },
      { show_date: "2025-11-07", island: "Tenerife", pax: 10 },
    ],
    [{ show_date: "2025-11-07", island: "Lanzarote", pax: 82 }],
  );
  assert.equal(m.get("2025-11-07"), 92);
});

test("year on year percent", () => {
  assert.equal(yearOnYearPct(110, 100), 10);
  assert.equal(yearOnYearPct(90, 100), -10);
  assert.equal(yearOnYearPct(90, 0), null);
});

test("yoy windows: Monday–Sunday week, 364 days back, whole months", () => {
  const w = yoyWindows("2027-01-01"); // a Friday
  assert.deepEqual(w.week, { start: "2026-12-28", end: "2027-01-03" });
  assert.deepEqual(w.weekLastYear, { start: "2025-12-29", end: "2026-01-04" });
  assert.deepEqual(w.weekTwoYears, { start: "2024-12-30", end: "2025-01-05" });
  assert.deepEqual(w.month, { start: "2027-01-01", end: "2027-01-31" });
  assert.deepEqual(w.monthLastYear, { start: "2026-01-01", end: "2026-01-31" });
  assert.deepEqual(w.monthTwoYears, { start: "2025-01-01", end: "2025-01-31" });
  assert.deepEqual(yoyWindows("2028-02-10").monthLastYear, { start: "2027-02-01", end: "2027-02-28" });
  assert.deepEqual(yoyWindows("2027-03-01").month, { start: "2027-03-01", end: "2027-03-31" });
  assert.equal(new Date(`${w.weekLastYear.start}T12:00:00Z`).getUTCDay(), 1);
});

test("pax by island: tracker wins per night + island, Hub fills the rest, range inclusive", () => {
  const got = paxByIsland(
    [
      { show_date: "2026-01-02", island: "Tenerife", pax: 5 },
      { show_date: "2026-01-03", island: "Tenerife", pax: 7 },
      { show_date: "2026-01-03", island: "Gran Canaria", pax: 4 },
      { show_date: "2026-02-01", island: "Tenerife", pax: 99 },
    ],
    [
      { show_date: "2026-01-02", island: "Tenerife", pax: 114 },
      { show_date: "2026-01-04", island: "Lanzarote", pax: 86 },
      { show_date: "2025-12-31", island: "Lanzarote", pax: 90 },
    ],
    { start: "2026-01-01", end: "2026-01-31" },
  );
  assert.equal(got.get("Tenerife"), 121);
  assert.equal(got.get("Lanzarote"), 86);
  assert.equal(got.get("Gran Canaria"), 4);
});
