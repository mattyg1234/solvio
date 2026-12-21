import { test } from "node:test";
import assert from "node:assert/strict";
import { applyTicketType, parseTicketTypeFields } from "./ticket-types";
test("child price overrides retain the parent identity and never enable parent-disabled transport", () => {
  const parent = {
    id: "p",
    name: "Show",
    transport_available: false,
    adult_price: 10,
  };
  const child = {
    id: "t",
    product_id: "p",
    name: "VIP",
    adult_price: 50,
    transport_available: true,
  };
  const result = applyTicketType(parent, child as never);
  assert.equal(result.id, "p");
  assert.equal(result.adult_price, 50);
  assert.equal(result.transport_available, false);
  assert.equal(result.name, "Show · VIP");
});
test("prices reject negative and nonfinite amounts, optional blank values stay null", () => {
  const fd = new FormData();
  fd.set("name", "VIP");
  fd.set("adult_price", "20");
  fd.set("child_price", "10");
  fd.set("infant_price", "0");
  assert.equal("adult_nett" in parseTicketTypeFields(fd), false);
  for (const bad of ["-1", "NaN", "Infinity", "bad"]) {
    fd.set("adult_price", bad);
    assert.throws(() => parseTicketTypeFields(fd));
  }
});

test("base ticket remains unchanged and selected type never imports a different capacity or schedule", () => {
  const parent = {
    id: "p",
    name: "Show",
    transport_available: true,
    adult_price: 10,
    capacity: 100,
    run_weekdays: [1, 3],
  };
  assert.equal(applyTicketType(parent, null), parent);
  const result = applyTicketType(parent, {
    id: "t",
    product_id: "p",
    name: "VIP",
    adult_price: 50,
    transport_available: true,
    capacity: 5,
    run_weekdays: [2],
  } as never);
  assert.equal(result.capacity, 100);
  assert.deepEqual(result.run_weekdays, [1, 3]);
  assert.equal(result.id, "p");
});
test("zero optional prices and explicit disabled transport survive validation", () => {
  const fd = new FormData();
  for (const name of [
    "adult_price",
    "child_price",
    "infant_price",
    "adult_nett",
    "adult_price_no_transport",
  ])
    fd.set(name, "0");
  fd.set("name", "Child");
  fd.set("transport_available", "0");
  const fields = parseTicketTypeFields(fd);
  assert.equal("adult_nett" in fields, false);
  assert.equal(fields.adult_price_no_transport, null);
  assert.equal(fields.transport_available, false);
});

test("editing notes preserves the booked ticket name and never replaces its price snapshot", async () => {
  const { ticketBookingSnapshotPatch } = await import("./ticket-types");
  const existing = { show_name: "Show · VIP", ticket_type_name: "VIP" };
  const fresh = {
    show_name: "Show · Renamed VIP",
    ticket_type_name: "Renamed VIP",
    pricing_snapshot: { adult_price: 999 },
  };
  assert.deepEqual(
    ticketBookingSnapshotPatch(existing, fresh, false),
    existing,
  );
  assert.deepEqual(ticketBookingSnapshotPatch(existing, fresh, true), fresh);
});

test("unchanged historical bus booking remains editable after type transport is disabled", async () => {
  const { ticketTransportAvailable } = await import("./ticket-types");
  const existing = {
    product_id: "p",
    ticket_type_id: "t",
    transport_required: true,
  };
  assert.equal(ticketTransportAvailable(false, "p", "t", existing), true);
  assert.equal(
    ticketTransportAvailable(false, "p", "t", {
      ...existing,
      transport_required: false,
    }),
    false,
  );
  assert.equal(ticketTransportAvailable(false, "other", "t", existing), false);
  assert.equal(ticketTransportAvailable(false, "p", "other", existing), false);
  assert.equal(ticketTransportAvailable(false, "p", "t"), false);
});

test("a VIP ticket on a rate-card partner adds its uplift on top of the card price (Joel, 21 Dec)", async () => {
  const { computeBookingMoney } = await import("./calc");
  const show = { id: "p", name: "MHT LANZAROTE", transport_available: true, adult_price: 49, child_price: 39, infant_price: 0 };
  const vip = { id: "t", product_id: "p", name: "MHT VIP", adult_price: 64, child_price: 54, infant_price: 0, transport_available: true };
  const product = applyTicketType(show, vip as never);
  assert.deepEqual(product.ticket_card_uplift, { name: "MHT VIP", adult: 15, child: 15 });
  const supplier = { billing_mode: "deposit", deposit_percent: 30, invoice_nett_percent: 100 };
  const money = computeBookingMoney({
    adults: 2, children: 1, infants: 0,
    product: product as never, supplier: supplier as never,
    rateCard: { rate_name: "2025 ACE Door", adult_price: 45, child_price: 35 },
  });
  assert.equal(money.pricing_snapshot.adult_price, 60);
  assert.equal(money.pricing_snapshot.child_price, 50);
  assert.equal(money.total_cost, 170);
  assert.deepEqual(money.pricing_snapshot.ticket_uplift, { name: "MHT VIP", adult: 15, child: 15 });
  // The normal ticket on the same card is untouched.
  const normal = computeBookingMoney({
    adults: 2, children: 1, infants: 0,
    product: applyTicketType(show, null) as never, supplier: supplier as never,
    rateCard: { rate_name: "2025 ACE Door", adult_price: 45, child_price: 35 },
  });
  assert.equal(normal.total_cost, 125);
  assert.equal("ticket_uplift" in normal.pricing_snapshot, false);
  // No rate card: the ticket type's own price, as before.
  const master = computeBookingMoney({ adults: 1, children: 0, infants: 0, product: product as never, supplier: supplier as never });
  assert.equal(master.total_cost, 64);
});
