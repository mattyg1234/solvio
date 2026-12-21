import assert from "node:assert/strict";
import { test } from "node:test";

import {
  busResortsByIsland,
  cleanSpecialNightBuses,
  isNoBusStop,
  parseStopRunsOn,
  pickupStopOffered,
  specialNightPickups,
  specialNightPickupsByIsland,
  stopRunsOnDate,
  stopRunsOnNight,
} from "./bus";

test("parses printed weekday labels from the TFS sheet", () => {
  assert.deepEqual(parseStopRunsOn("Tue,Fri"), [2, 5]);
  assert.deepEqual(parseStopRunsOn("TUESDAY & FRIDAY"), [2, 5]);
  assert.deepEqual(parseStopRunsOn("Monday"), [1]);
  assert.deepEqual(parseStopRunsOn("MONDAY"), [1]);
  assert.deepEqual(parseStopRunsOn(null), []);
});

test("undated stops appear every night; dated stops only on their days", () => {
  assert.equal(stopRunsOnDate(null, "2026-08-17"), true); // Monday
  assert.equal(stopRunsOnDate("Mon", "2026-08-17"), true);
  assert.equal(stopRunsOnDate("Mon", "2026-08-18"), false); // Tuesday
  assert.equal(stopRunsOnDate("Tue,Fri", "2026-08-18"), true);
  assert.equal(stopRunsOnDate("Tue,Fri", "2026-08-21"), true); // Friday
  assert.equal(stopRunsOnDate("Tue,Fri", "2026-08-17"), false);
  assert.equal(stopRunsOnDate("Tue,Fri", ""), true);
});

test("pickup dropdown keeps the selected stop and hides other islands / off-days", () => {
  const west = { id: "w", island: "Tenerife", runs_on: "Tue,Fri" };
  const golf = { id: "g", island: "Tenerife", runs_on: "Mon" };
  const pb = { id: "p", island: "Lanzarote", runs_on: null };
  assert.equal(pickupStopOffered(west, { island: "Tenerife", showDate: "2026-08-18" }), true);
  assert.equal(pickupStopOffered(golf, { island: "Tenerife", showDate: "2026-08-18" }), false);
  assert.equal(pickupStopOffered(golf, { island: "Tenerife", showDate: "2026-08-18", selectedId: "g" }), true);
  assert.equal(pickupStopOffered(pb, { island: "Tenerife", showDate: "2026-08-18" }), false);
  assert.equal(pickupStopOffered(pb, { island: "Lanzarote", showDate: "2026-08-18" }), true);
});

test("Puerto del Carmen is never a bus stop, unless the booking already has it", () => {
  assert.equal(isNoBusStop({ zone: "PDC", resort: "Puerto del Carmen" }), true);
  assert.equal(isNoBusStop({ zone: null, resort: "Puerto del Carmen · Old Town" }), true);
  assert.equal(isNoBusStop({ zone: "CT", resort: "Costa Teguise" }), false);
  const pdc = { id: "p", island: "Lanzarote", zone: "PDC", resort: "Puerto del Carmen" };
  assert.equal(pickupStopOffered(pdc, { island: "Lanzarote" }), false);
  assert.equal(pickupStopOffered(pdc, { island: "Lanzarote", selectedId: "p" }), true);
});

const ct = { id: "c", island: "Lanzarote", resort: "Costa Teguise", runs_on: "Wed,Sat" };
const pb = { id: "b", island: "Lanzarote", resort: "Playa Blanca", runs_on: "Tue,Fri" };

test("special night with no bus choice opens every stop off the regular days", () => {
  const show = { island: "Lanzarote", run_weekdays: [2, 3, 5, 6], run_dates: ["2027-01-03", "2027-01-05"] };
  const specials = specialNightPickups(show);
  // Sun 3 Jan is off the regular days; Tue 5 Jan is a regular night and keeps stop days.
  assert.deepEqual([...specials.entries()], [["2027-01-03", null]]);
  assert.equal(stopRunsOnNight(ct, "2027-01-03", specials), true);
  assert.equal(stopRunsOnNight(pb, "2027-01-03", specials), true);
  assert.equal(stopRunsOnNight(ct, "2027-01-03"), false);
  assert.equal(stopRunsOnNight(ct, "2027-01-10", specials), false); // normal Sunday
  assert.equal(stopRunsOnNight(ct, "2027-01-05", specials), false); // Tue: Costa Teguise doesn't run
});

test("special night bus choice: only the picked resorts, or no bus", () => {
  const show = {
    island: "Lanzarote",
    run_weekdays: [2, 3, 5, 6],
    run_dates: ["2027-01-03", "2027-01-04"],
    extra_night_buses: { "2027-01-03": ["Costa Teguise"], "2027-01-04": [] },
  };
  const specials = specialNightPickups(show);
  assert.equal(stopRunsOnNight(ct, "2027-01-03", specials), true);
  assert.equal(stopRunsOnNight(pb, "2027-01-03", specials), false);
  assert.equal(stopRunsOnNight(ct, "2027-01-04", specials), false);
  assert.equal(stopRunsOnNight({ resort: "Tenerife", runs_on: null }, "2027-01-04", specials), false);
  assert.equal(pickupStopOffered(ct, { island: "Lanzarote", showDate: "2027-01-03", specials }), true);
  assert.equal(pickupStopOffered(pb, { island: "Lanzarote", showDate: "2027-01-03", specials }), false);
  const pdc = { id: "p", island: "Lanzarote", resort: "Puerto del Carmen", runs_on: null };
  assert.equal(pickupStopOffered(pdc, { island: "Lanzarote", showDate: "2027-01-03", specials: specialNightPickups({ run_dates: ["2027-01-03"] }) }), false);
});

test("merging shows per island and cleaning the saved choice", () => {
  const byIsland = specialNightPickupsByIsland([
    { island: "Lanzarote", run_weekdays: [2], run_dates: ["2027-01-03"], extra_night_buses: { "2027-01-03": ["Costa Teguise"] } },
    { island: "Lanzarote", run_weekdays: [2], run_dates: ["2027-01-03"], extra_night_buses: { "2027-01-03": ["Playa Blanca"] } },
  ]);
  assert.deepEqual(byIsland.get("Lanzarote")?.get("2027-01-03"), ["Costa Teguise", "Playa Blanca"]);
  assert.deepEqual(
    cleanSpecialNightBuses({ "2027-01-03": [" Costa Teguise ", "Costa Teguise"], "2027-02-01": ["X"], bad: [] }, ["2027-01-03"]),
    { "2027-01-03": ["Costa Teguise"] },
  );
  assert.deepEqual(
    busResortsByIsland([
      { ...ct, pickup_time: "19:00" },
      { ...pb, pickup_time: "18:30" },
      { island: "Lanzarote", resort: "PDC", zone: "PDC", pickup_time: "19:30" },
      // Tenerife has no coach: its only stops are untimed "Guest to make own way".
      { island: "Tenerife", resort: "Tenerife", zone: "TFS", pickup_time: null },
    ]),
    { Lanzarote: ["Costa Teguise", "Playa Blanca"] },
  );
});
