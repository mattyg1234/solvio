import type { ExtraSnapshot } from "./extras";
import type { ShowOpsBillingMode, ShowOpsCurrency, ShowProduct, ShowSupplier } from "@/lib/show-ops/types";

export type ShowOpsPriceProduct = Pick<
  ShowProduct,
  | "adult_price"
  | "child_price"
  | "infant_price"
  | "adult_nett"
  | "child_nett"
  | "adult_price_no_transport"
  | "child_price_no_transport"
  | "infant_price_no_transport"
> & {
  /** Set by applyTicketType: what the ticket type adds on top of a partner rate-card price. */
  ticket_card_uplift?: { name: string; adult: number; child: number } | null;
};

export type ShowOpsPricingSnapshot = {
  v: 1;
  extras?: ExtraSnapshot[];
  /** Stamped by the save action; null while the form is still doing live maths. */
  priced_at: string | null;
  adult_price: number;
  child_price: number;
  infant_price: number;
  adult_nett_unit: number;
  child_nett_unit: number;
  infant_nett_unit?: number;
  invoice_nett_percent: number;
  /**
   * Old partner "round up commission" tick, kept only so bookings priced with it
   * keep their frozen nett. New pricing never sets it (removed 2 Nov 2026).
   */
  round_up?: boolean;
  /** The desk ticked "Round up deposit": the deposit was rounded UP to the whole euro/pound. */
  deposit_round_up?: boolean;
  deposit_percent: number;
  transport_required: boolean;
  transport_supplement: number;
  /** Where the adult/child prices came from. Missing on rows priced before rate cards were wired (master). */
  price_source?: "master" | "rate_card";
  /** The partner rate card row behind the prices, when one was used. */
  rate_card?: { id: string | null; name: string | null; tipo: number | null } | null;
  /** A ticket type (e.g. VIP) priced on a rate card: what was added per adult / child on top of the card price. */
  ticket_uplift?: { name: string; adult: number; child: number } | null;
  /** Set when an edit re-used the prices of an earlier snapshot instead of repricing. */
  frozen_from?: string | null;
};

export type ShowOpsRateCardPrice = {
  rate_id?: string | null;
  rate_name?: string | null;
  tipo?: number | null;
  /** Card prices already include the bus when the row is the with-transport one. */
  adult_price: number;
  child_price: number;
};

function num(n: unknown, fallback = 0): number {
  const v = Number(n);
  return Number.isFinite(v) ? v : fallback;
}

/** Ticket price plus the bus supplement when selected. Infants use zero supplement. */
function pickUnit(listPrice: number, transportRequired: boolean, supplement: number): number {
  return round2(num(listPrice) + (transportRequired ? Math.max(0, num(supplement)) : 0));
}

/** Nett rates belong to the partner. Legacy show nett fields are not used. */
export function unitNett(gross: number, invoiceNettPercent: number): number {
  const pct = Number.isFinite(invoiceNettPercent) ? invoiceNettPercent : 100;
  return round2(gross * (pct / 100));
}

/**
 * Joel's "round up" tick: the partner's per-ticket commission rounds UP to the
 * next whole pound or euro (10.99 → 11), so the nett we invoice drops by the
 * same pennies. Off, it is plain unitNett.
 */
export function unitNettRoundedUp(gross: number, invoiceNettPercent: number, roundUp: boolean | null | undefined): number {
  const nett = unitNett(gross, invoiceNettPercent);
  if (!roundUp) return nett;
  const commission = round2(num(gross) - nett);
  const commissionUp = Math.ceil(commission - 1e-9);
  return round2(Math.max(0, num(gross) - commissionUp));
}

/** Deposit for a total: the partner's % of it, rounded up to the whole unit when ticked, never more than the total. */
export function depositAmountFor(total: number, depositPercent: number, roundUp: boolean | null | undefined): number {
  const exact = round2(num(total) * (num(depositPercent) / 100));
  if (!roundUp) return exact;
  return round2(Math.min(Math.max(0, num(total)), Math.ceil(exact - 1e-9)));
}

export function computeBookingMoney(input: {
  adults: number;
  children: number;
  infants: number;
  extras?: ExtraSnapshot[];
  product: ShowOpsPriceProduct | null;
  supplier: (Pick<ShowSupplier, "billing_mode" | "deposit_percent" | "invoice_nett_percent"> & { round_up?: boolean | null }) | null;
  billingMode?: ShowOpsBillingMode;
  transportRequired?: boolean;
  /** Per-head bus supplement from tenant config. Adults and children only. */
  transportSupplement?: number;
  /**
   * The partner's rate-card row for this show and bus choice. When present it IS
   * the adult/child price (bus included on the with-transport row) and the config
   * supplement is not added on top.
   */
  rateCard?: ShowOpsRateCardPrice | null;
  /**
   * An earlier snapshot whose unit prices and rates must be kept — an edit that
   * only moves pax on the same show / partner / bus choice. Editing a booking must
   * never silently reprice it at today's master price.
   */
  frozen?: ShowOpsPricingSnapshot | null;
  /**
   * The desk's "Round up deposit" tick: the deposit rounds UP to the next whole
   * euro/pound (8.10 → 9). Left out, an edit keeps what the frozen snapshot had.
   */
  roundUpDeposit?: boolean;
}) {
  const adults = Math.max(0, input.adults);
  const children = Math.max(0, input.children);
  const infants = Math.max(0, input.infants);
  const transport = Boolean(input.transportRequired);
  const supplement = Math.max(0, num(input.transportSupplement));
  const frozen = hasPricingSnapshot(input.frozen) ? (input.frozen as ShowOpsPricingSnapshot) : null;
  const card = !frozen && input.rateCard ? input.rateCard : null;
  // A ticket type (VIP) on a rate-card partner: card price + the type's uplift.
  const rawUplift = card ? input.product?.ticket_card_uplift ?? null : null;
  const uplift = rawUplift && (num(rawUplift.adult) !== 0 || num(rawUplift.child) !== 0) ? rawUplift : null;

  const adultPrice = frozen
    ? round2(num(frozen.adult_price))
    : card
      ? round2(Math.max(0, num(card.adult_price) + num(uplift?.adult)))
      : pickUnit(num(input.product?.adult_price), transport, supplement);
  const childPrice = frozen
    ? round2(num(frozen.child_price))
    : card
      ? round2(Math.max(0, num(card.child_price) + num(uplift?.child)))
      : pickUnit(num(input.product?.child_price), transport, supplement);
  // Infants ride free — no seat, no supplement. Rate cards carry no infant price.
  const infantPrice = frozen
    ? round2(num(frozen.infant_price))
    : pickUnit(num(input.product?.infant_price), transport, 0);
  const extras = input.extras ?? [];
  const total = round2(adults * adultPrice + children * childPrice + infants * infantPrice + extras.reduce((sum, extra) => sum + extra.gross_total, 0));

  const mode = input.billingMode ?? input.supplier?.billing_mode ?? "deposit";
  const depositPct = frozen ? num(frozen.deposit_percent, 30) : num(input.supplier?.deposit_percent, 30);
  const nettPct = frozen ? num(frozen.invoice_nett_percent, 100) : num(input.supplier?.invoice_nett_percent, 100);
  // The partner commission round-up was removed (2 Nov 2026: it was meant for the
  // deposit). Only a booking already priced with it keeps it, through its snapshot.
  const roundUp = frozen ? Boolean(frozen.round_up) : false;
  const depositRoundUp = input.roundUpDeposit ?? Boolean(frozen?.deposit_round_up);

  const adultNettUnit = frozen ? round2(num(frozen.adult_nett_unit)) : unitNettRoundedUp(adultPrice, nettPct, roundUp);
  const childNettUnit = frozen ? round2(num(frozen.child_nett_unit)) : unitNettRoundedUp(childPrice, nettPct, roundUp);
  const infantNettUnit = frozen && frozen.infant_nett_unit != null ? round2(num(frozen.infant_nett_unit)) : unitNettRoundedUp(infantPrice, nettPct, roundUp);
  const infant_nett_total = round2(infants * infantNettUnit);
  const adult_nett_total = round2(adults * adultNettUnit);
  const child_nett_total = round2(children * childNettUnit);
  const nett_total = round2(adult_nett_total + child_nett_total + infant_nett_total + extras.reduce((sum, extra) => sum + extra.nett_total, 0));

  /**
   * What was quoted, frozen. Stored on the booking so a later change to a partner
   * nett % or a show price cannot rewrite money on a booking already taken —
   * invoicing reads the stored totals whenever this is present.
   */
  const pricing_snapshot: ShowOpsPricingSnapshot = {
    v: 1,
    priced_at: null,
    ...(extras.length ? { extras } : {}),
    adult_price: adultPrice,
    child_price: childPrice,
    infant_price: infantPrice,
    adult_nett_unit: adultNettUnit,
    child_nett_unit: childNettUnit,
    infant_nett_unit: infantNettUnit,
    invoice_nett_percent: nettPct,
    ...(roundUp ? { round_up: true } : {}),
    deposit_percent: depositPct,
    ...(depositRoundUp && mode !== "invoice" ? { deposit_round_up: true } : {}),
    transport_required: transport,
    // A card price already includes the bus; nothing was added on top.
    transport_supplement: frozen ? num(frozen.transport_supplement) : card ? 0 : transport ? supplement : 0,
    price_source: frozen ? (frozen.price_source ?? "master") : card ? "rate_card" : "master",
    rate_card: frozen
      ? (frozen.rate_card ?? null)
      : card
        ? { id: card.rate_id ?? null, name: card.rate_name ?? null, tipo: card.tipo ?? null }
        : null,
    ...(frozen
      ? frozen.ticket_uplift
        ? { ticket_uplift: frozen.ticket_uplift }
        : {}
      : uplift
        ? { ticket_uplift: { name: uplift.name, adult: round2(num(uplift.adult)), child: round2(num(uplift.child)) } }
        : {}),
    ...(frozen ? { frozen_from: frozen.priced_at ?? null } : {}),
  };

  if (mode === "invoice") {
    return {
      billing_mode: "invoice" as const,
      total_cost: total,
      deposit_amount: 0,
      balance_remaining: 0,
      nett_total,
      adult_nett_total,
      child_nett_total,
      infant_nett_total,
      payment_status: "n_a" as const,
      pricing_snapshot,
    };
  }

  const deposit_amount = depositAmountFor(total, depositPct, depositRoundUp);
  return {
    billing_mode: "deposit" as const,
    total_cost: total,
    deposit_amount,
    balance_remaining: total,
    nett_total,
    adult_nett_total,
    child_nett_total,
    infant_nett_total,
    payment_status: "unpaid" as const,
    pricing_snapshot,
  };
}

/**
 * True when this booking carries a price snapshot, i.e. it was taken through the
 * desk rather than dragged in from the legacy export. Snapshotted bookings invoice
 * at the money stored on the row; legacy rows still fall back to live pricing,
 * because the import never wrote netts for them.
 */
export function hasPricingSnapshot(raw: unknown): boolean {
  return Boolean(raw) && typeof raw === "object" && !Array.isArray(raw);
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function surnameKey(guestName: string): string {
  const parts = guestName.trim().split(/\s+/);
  return (parts[parts.length - 1] || guestName).toLowerCase();
}

export function addDaysIso(dateIso: string, days: number): string {
  const d = new Date(`${dateIso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function paxTotal(adults: number, children: number, infants: number): number {
  return Math.max(0, adults) + Math.max(0, children) + Math.max(0, infants);
}

export type ShowOpsArrivalStatus = "pending" | "all_in" | "partial" | "absent";

export type ShowOpsArrivalMark = {
  booked: number;
  arrived: number | null;
  missing: number | null;
  status: ShowOpsArrivalStatus;
  shortLabel: string;
  doorLabel: string;
};

/** Count who showed. Legacy arrived_at / no_show still resolve if arrived_pax was never stored. */
export function resolveArrivedPax(input: {
  adults: number;
  children: number;
  infants: number;
  arrivedPax?: number | null;
  arrivedAt?: string | null;
  noShow?: boolean | null;
}): { booked: number; arrived: number | null } {
  const booked = paxTotal(input.adults, input.children, input.infants);
  if (input.arrivedPax != null && Number.isFinite(Number(input.arrivedPax))) {
    const n = Math.trunc(Number(input.arrivedPax));
    return { booked, arrived: Math.max(0, Math.min(booked, n)) };
  }
  if (input.noShow) return { booked, arrived: 0 };
  if (input.arrivedAt) return { booked, arrived: booked };
  return { booked, arrived: null };
}

export function showOpsArrivalMark(input: {
  adults: number;
  children: number;
  infants: number;
  arrivedPax?: number | null;
  arrivedAt?: string | null;
  noShow?: boolean | null;
}): ShowOpsArrivalMark {
  const { booked, arrived } = resolveArrivedPax(input);
  if (arrived == null) {
    return { booked, arrived: null, missing: null, status: "pending", shortLabel: "", doorLabel: "—" };
  }
  if (arrived <= 0) {
    return {
      booked,
      arrived: 0,
      missing: booked,
      status: "absent",
      shortLabel: `0 / ${booked} showed`,
      doorLabel: "Absent",
    };
  }
  if (arrived >= booked) {
    return {
      booked,
      arrived: booked,
      missing: 0,
      status: "all_in",
      shortLabel: `${booked} / ${booked} showed`,
      doorLabel: "All in",
    };
  }
  const missing = booked - arrived;
  return {
    booked,
    arrived,
    missing,
    status: "partial",
    shortLabel: `${arrived} / ${booked} showed`,
    doorLabel: `${arrived} of ${booked} showed`,
  };
}

export function arrivalFlagPatch(
  arrivedPax: number | null,
  booked: number,
  now: string,
  currentArrivedAt: string | null,
): { arrived_pax: number | null; arrived_at: string | null; no_show: boolean } {
  if (arrivedPax == null) {
    return { arrived_pax: null, arrived_at: null, no_show: false };
  }
  const n = Math.max(0, Math.min(Math.max(0, booked), Math.trunc(arrivedPax)));
  if (n === 0) return { arrived_pax: 0, arrived_at: null, no_show: true };
  return { arrived_pax: n, arrived_at: currentArrivedAt || now, no_show: false };
}

export function parsePaxCount(raw: unknown, label: string): { ok: true; value: number } | { ok: false; error: string } {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    return { ok: false, error: `${label} must be a whole number of 0 or more.` };
  }
  return { ok: true, value: n };
}

export type ShowOpsNoShowCharge = "charge" | "write_off";

export function resolveNoShowCharge(
  chosen: string | null | undefined,
  partnerDefault: string | null | undefined,
): ShowOpsNoShowCharge {
  if (chosen === "charge" || chosen === "write_off") return chosen;
  if (partnerDefault === "write_off") return "write_off";
  return "charge";
}

export type ShowOpsNoShowBilling = {
  missing: number;
  needsDecision: boolean;
  charge: ShowOpsNoShowCharge | null;
  billedTotalCost: number;
  billedNett: number;
  billedAdultNett: number;
  billedChildNett: number;
  invoiceNote: string | null;
};

/** Invoice / analytics amounts after a no-show decision. Booked pax and stored totals stay as history. */
export function applyNoShowBilling(input: {
  booked: number;
  arrived: number | null;
  totalCost: number;
  nettTotal: number;
  adultNettTotal: number;
  childNettTotal: number;
  charge?: ShowOpsNoShowCharge | null;
}): ShowOpsNoShowBilling {
  const booked = Math.max(0, Math.trunc(Number(input.booked) || 0));
  const arrived = input.arrived == null ? null : Math.max(0, Math.min(booked, Math.trunc(Number(input.arrived) || 0)));
  const missing = arrived == null ? 0 : Math.max(0, booked - arrived);
  const charge = input.charge === "charge" || input.charge === "write_off" ? input.charge : null;
  const full = {
    missing,
    needsDecision: false,
    charge,
    billedTotalCost: round2(input.totalCost),
    billedNett: round2(input.nettTotal),
    billedAdultNett: round2(input.adultNettTotal),
    billedChildNett: round2(input.childNettTotal),
    invoiceNote: null as string | null,
  };
  if (arrived == null || missing <= 0 || booked <= 0) return full;
  if (!charge) return { ...full, needsDecision: true };
  if (charge === "charge") {
    return {
      ...full,
      invoiceNote:
        arrived <= 0
          ? `No-show — charged (${booked} pax)`
          : `No-show — charged (${missing} of ${booked} missing)`,
    };
  }
  const ratio = arrived / booked;
  return {
    missing,
    needsDecision: false,
    charge,
    billedTotalCost: round2(input.totalCost * ratio),
    billedNett: round2(input.nettTotal * ratio),
    billedAdultNett: round2(input.adultNettTotal * ratio),
    billedChildNett: round2(input.childNettTotal * ratio),
    invoiceNote:
      arrived <= 0
        ? `No-show — written off (${booked} pax)`
        : `No-show — ${missing} of ${booked} written off`,
  };
}

export function showOpsCurrencySymbol(currency: ShowOpsCurrency): string {
  if (currency === "gbp") return "£";
  if (currency === "usd") return "$";
  return "€";
}

export function formatShowOpsMoney(amount: number, currency: ShowOpsCurrency = "eur"): string {
  const n = round2(Number.isFinite(amount) ? amount : 0);
  const body = Math.abs(n).toLocaleString("en-GB", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  // A refund due shows as "-€49.00", minus sign before the currency symbol.
  return `${n < 0 ? "-" : ""}${showOpsCurrencySymbol(currency)}${body}`;
}

export function showOpsAmountToCents(amount: number): number {
  return Math.max(0, Math.round(round2(amount) * 100));
}

export function paymentStatusAfter(totalCost: number, paidSum: number): {
  paid: number;
  balance: number;
  payment_status: "unpaid" | "partial" | "paid";
} {
  const paid = round2(paidSum);
  // Below zero when the guest paid more than the booking now costs (e.g. PAX cut
  // after paying): a refund is due. The database stores the same signed figure.
  const balance = round2(Number(totalCost) - paid);
  const payment_status = balance <= 0 ? "paid" : paid > 0 ? "partial" : "unpaid";
  return { paid, balance, payment_status };
}

export function showOpsAmountDue(input: {
  billingMode: ShowOpsBillingMode;
  totalCost: number;
  depositAmount: number;
  paidSum: number;
}): { amount: number; kind: "deposit" | "balance" | "none" } {
  if (input.billingMode === "invoice") return { amount: 0, kind: "none" };
  const { balance, payment_status } = paymentStatusAfter(input.totalCost, input.paidSum);
  if (payment_status === "paid" || balance <= 0) return { amount: 0, kind: "none" };
  if (input.paidSum <= 0) {
    const deposit = round2(Math.max(0, num(input.depositAmount)));
    if (deposit > 0) return { amount: Math.min(deposit, balance), kind: "deposit" };
  }
  return { amount: balance, kind: "balance" };
}

export function formatShowOpsPax(adults: number, children: number, infants: number): string {
  const parts: string[] = [];
  if (adults > 0) parts.push(`${adults} ad`);
  if (children > 0) parts.push(`${children} ch`);
  if (infants > 0) parts.push(`${infants} inf`);
  return parts.length ? parts.join(" ") : "0";
}

/** Desk labels for the all-bookings view — never raw `n_a`. */
export function showOpsBookingPayView(input: {
  billingMode: string;
  totalCost: number;
  balanceRemaining: number;
  nettTotal: number | null;
  paymentStatus: string;
  cancelledAt: string | null;
}): {
  label: "Cancelled" | "Invoice" | "Paid" | "Part paid" | "Unpaid" | "Refund due";
  paidAmount: number | null;
  outstandingAmount: number | null;
} {
  if (input.cancelledAt) {
    return { label: "Cancelled", paidAmount: null, outstandingAmount: null };
  }
  if (input.billingMode === "invoice") {
    return {
      label: "Invoice",
      paidAmount: null,
      outstandingAmount: round2(Number(input.nettTotal ?? 0)),
    };
  }
  const total = round2(Number(input.totalCost) || 0);
  const balance = round2(Number(input.balanceRemaining) || 0);
  if (balance < 0) {
    // Guest paid more than the booking now costs: show the minus figure until a
    // refund is recorded (or the office notes "refund cash on door").
    return { label: "Refund due", paidAmount: round2(total - balance), outstandingAmount: balance };
  }
  const outstanding = balance;
  const paid = round2(Math.max(0, total - outstanding));
  if (input.paymentStatus === "paid" || outstanding <= 0) {
    return { label: "Paid", paidAmount: total, outstandingAmount: 0 };
  }
  if (input.paymentStatus === "partial" || paid > 0) {
    return { label: "Part paid", paidAmount: paid, outstandingAmount: outstanding };
  }
  return { label: "Unpaid", paidAmount: 0, outstandingAmount: outstanding };
}

/**
 * What the Door should show as owed. Joel, 2 Jan 2027: invoice bookings are billed to the
 * partner, so the door team sees nothing due on them (the nett stays on invoices and reports).
 */
export function showOpsDoorDueAmount(
  billingMode: string,
  pay: { outstandingAmount: number | null },
): number | null {
  if (billingMode === "invoice") return null;
  return pay.outstandingAmount != null && pay.outstandingAmount !== 0 ? pay.outstandingAmount : null;
}

/** Weekday name for a YYYY-MM-DD show date, UTC-pinned so it never shifts across timezones. */
export function showOpsDayName(iso: string, style: "long" | "short" = "long"): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleDateString("en-GB", { weekday: style, timeZone: "UTC" });
}

/** Door clock for a scan / arrived_at timestamp (Canaries). */
export function formatShowOpsDoorTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Atlantic/Canary",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

/** Door copy: English is "paid on card", never "in card". */
export function showOpsDoorPayPhrase(method: string | null | undefined): string {
  if (method === "card") return "paid on card";
  if (method === "cash") return "paid cash";
  return method ? String(method) : "";
}
