import assert from "node:assert/strict";
import test from "node:test";

import {
  buildNightMoniesDoor,
  isDoorPayment,
  nightMoniesDateLabel,
  nightMoniesMissing,
  nightMoniesTotals,
  parseNightMoniesAmount,
} from "@/lib/show-ops/night-monies";
import { buildNightMoniesPdf } from "@/lib/show-ops/night-monies-pdf";

const booking = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  booking_ref: `MHT-${id}`,
  guest_name: `Guest ${id}`,
  billing_mode: "deposit",
  balance_remaining: 0,
  arrived_at: "2027-01-02T19:00:00Z",
  no_show: false,
  ...extra,
});

test("only Door taps count, office payments stay off the sheet", () => {
  assert.equal(isDoorPayment({ method: "cash", note: "Door · paid cash" }), true);
  assert.equal(isDoorPayment({ method: "card", note: "Door · paid card" }), true);
  assert.equal(isDoorPayment({ method: "cash", note: "Reception" }), false);
  assert.equal(isDoorPayment({ method: "transfer", note: "Door · paid cash" }), false);
});

test("Door section sums cash and card and flags guests in without paying", () => {
  const door = buildNightMoniesDoor(
    [
      booking("1"),
      booking("2"),
      booking("3"),
      booking("4", { balance_remaining: 30 }),
      booking("5", { balance_remaining: 40, arrived_at: null }),
      booking("6", { billing_mode: "invoice", balance_remaining: 50 }),
    ],
    [
      { booking_id: "1", amount: 98, method: "card", note: "Door · paid card" },
      { booking_id: "2", amount: "49", method: "cash", note: "Door · paid cash" },
      { booking_id: "3", amount: 20, method: "cash", note: "Office deposit" },
    ],
  );
  assert.deepEqual(door.lines.map((l) => l.booking_id), ["1", "2", "4"]);
  assert.equal(door.card, 98);
  assert.equal(door.cash, 49);
  assert.equal(door.not_collected, 30);
  assert.equal(door.balance_due, 177);
  assert.equal(door.lines[2].not_collected, true);
});

test("expected and difference follow Joel's sheet", () => {
  const t = nightMoniesTotals(
    { cash: 49, card: 198 },
    { reception_cash: 85, reception_card: 120, cash_paid_out: 25, actual_cash: 105, actual_card: 318 },
  );
  assert.equal(t.expected_cash, 109);
  assert.equal(t.expected_card, 318);
  assert.equal(t.expected_total, 427);
  assert.equal(t.actual_total, 423);
  assert.equal(t.diff_cash, -4);
  assert.equal(t.diff_card, 0);
  assert.equal(t.diff_total, -4);
});

test("blank figures leave the difference open and block Complete", () => {
  const m = { reception_cash: 10, reception_card: null, cash_paid_out: 0, actual_cash: null, actual_card: 5 };
  const t = nightMoniesTotals({ cash: 0, card: 0 }, m);
  assert.equal(t.diff_cash, null);
  assert.equal(t.diff_total, null);
  assert.deepEqual(nightMoniesMissing(m), ["reception_card", "actual_cash"]);
});

test("amounts typed the way staff type them", () => {
  assert.equal(parseNightMoniesAmount("125.50"), 125.5);
  assert.equal(parseNightMoniesAmount("125,5"), 125.5);
  assert.equal(parseNightMoniesAmount("€1,234.50"), 1234.5);
  assert.equal(parseNightMoniesAmount(" "), null);
  assert.equal(parseNightMoniesAmount("0"), 0);
  assert.equal(parseNightMoniesAmount("-5"), "invalid");
  assert.equal(parseNightMoniesAmount("abc"), "invalid");
});

test("date label is day plus DD/MM/YYYY", () => {
  assert.equal(nightMoniesDateLabel("2027-01-02"), "Sat 02/01/2027");
});

test("PDF builds, including a long Door list over two pages", async () => {
  const bookings = Array.from({ length: 45 }, (_, i) => booking(String(i)));
  const payments = bookings.map((b, i) => ({ booking_id: b.id, amount: 10 + i, method: i % 2 ? "cash" : "card", note: "Door · paid" }));
  const door = buildNightMoniesDoor(bookings, payments);
  const manual = { reception_cash: 85, reception_card: 120, cash_paid_out: 25, actual_cash: 105, actual_card: 318 };
  const bytes = await buildNightMoniesPdf({
    businessName: "MHT",
    island: "Lanzarote",
    date: "2027-01-02",
    currency: "eur",
    door,
    manual,
    totals: nightMoniesTotals(door, manual),
    completedBy: "Joel",
    completedAt: "2027-01-02T22:30:00Z",
    draft: false,
  });
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString(), "%PDF-");
});

test("door staff open tonight's and last night's sheet only", async () => {
  const { nightMoniesDoorCanOpen } = await import("@/lib/show-ops/night-monies");
  assert.equal(nightMoniesDoorCanOpen("2027-01-02", "2027-01-02"), true);
  assert.equal(nightMoniesDoorCanOpen("2027-01-01", "2027-01-02"), true);
  assert.equal(nightMoniesDoorCanOpen("2026-12-31", "2027-01-02"), false);
  assert.equal(nightMoniesDoorCanOpen("2027-01-03", "2027-01-02"), false);
});

test("Monies sheets is only for Directors and Superadmins unless ticked", async () => {
  const { canSeeShowOpsPage } = await import("@/lib/show-ops/nav");
  assert.equal(canSeeShowOpsPage("owner", null, "monies"), true);
  assert.equal(canSeeShowOpsPage("admin", null, "monies"), true);
  for (const role of ["booker", "office", "finance"]) {
    assert.equal(canSeeShowOpsPage(role, null, "monies"), false, role);
  }
  assert.equal(canSeeShowOpsPage("finance", ["reports", "monies"], "monies"), true);
});
