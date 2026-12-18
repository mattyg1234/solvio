import type { SupabaseClient } from "@supabase/supabase-js";

import { round2 } from "@/lib/show-ops/calc";

/**
 * End of Night Monies Sheet (Joel, 18 Dec 2026).
 *
 * One sheet per island and show night. It replaces the paper sheet the door
 * team filled in after check-in:
 *   1. Door payments (auto): every Paid cash / Paid on card tap at the Door for
 *      that night's bookings. Those taps already write a payment row with the
 *      exact amount and a "Door · paid ..." note, so nothing is typed twice.
 *   2-3. Five figures typed in: reception cash and card sales up to reception
 *      close, cash paid out of the till, counted cash, card terminal total.
 *   4. Expected, actual and the difference for cash and card (auto).
 * Nothing on the sheet creates or changes a booking payment.
 */

export const NIGHT_MONIES_FIELDS = [
  "reception_cash",
  "reception_card",
  "cash_paid_out",
  "actual_cash",
  "actual_card",
] as const;
export type NightMoniesField = (typeof NIGHT_MONIES_FIELDS)[number];
export type NightMoniesManual = Record<NightMoniesField, number | null>;

export const NIGHT_MONIES_LABELS: Record<NightMoniesField, string> = {
  reception_cash: "Reception cash sales",
  reception_card: "Reception card sales",
  cash_paid_out: "Cash paid out from the till",
  actual_cash: "Actual cash counted",
  actual_card: "Actual card terminal total",
};

export const NIGHT_MONIES_HINTS: Record<NightMoniesField, string> = {
  reception_cash: "Up to reception close. Daily total only.",
  reception_card: "Up to reception close. Daily total only.",
  cash_paid_out: "From the reception till. Not floats, not Door refunds.",
  actual_cash: "Leave out the opening float and bar, raffle or other money.",
  actual_card: "Leave out bar, raffle or other card payments.",
};

export type NightMoniesDoorLine = {
  booking_id: string;
  booking_ref: string;
  guest_name: string;
  /** What the guest owed when they reached the door (before any Door payment). */
  balance_due: number;
  card: number;
  cash: number;
  /** In, owing money, and no payment taken at the Door. */
  not_collected: boolean;
};

export type NightMoniesDoor = {
  lines: NightMoniesDoorLine[];
  balance_due: number;
  card: number;
  cash: number;
  not_collected: number;
};

export type NightMoniesTotals = {
  expected_cash: number;
  expected_card: number;
  expected_total: number;
  actual_cash: number | null;
  actual_card: number | null;
  actual_total: number | null;
  diff_cash: number | null;
  diff_card: number | null;
  diff_total: number | null;
};

export type NightMoniesStatus = "draft" | "completed";

export type NightMoniesHistoryEntry = {
  at: string;
  by: string;
  action: "saved" | "completed" | "reopened";
  values?: Partial<NightMoniesManual>;
};

export type NightMoniesRow = NightMoniesManual & {
  id: string;
  island: string;
  show_date: string;
  status: NightMoniesStatus;
  door_snapshot: NightMoniesDoor | null;
  completed_by_name: string | null;
  completed_at: string | null;
  updated_by_name: string | null;
  updated_at: string;
  history: NightMoniesHistoryEntry[] | null;
};

export const NIGHT_MONIES_SELECT =
  "id,island,show_date,status,reception_cash,reception_card,cash_paid_out,actual_cash,actual_card,door_snapshot,completed_by_name,completed_at,updated_by_name,updated_at,history";

/**
 * Door staff can open tonight's and last night's sheet (to finish and print it).
 * Older sheets are for people with the Monies sheets page (Directors, Superadmins
 * and whoever Joel ticks in Settings).
 */
export function nightMoniesDoorCanOpen(showDate: string, todayCanary: string): boolean {
  const today = new Date(`${todayCanary}T12:00:00Z`).getTime();
  const night = new Date(`${showDate}T12:00:00Z`).getTime();
  if (!Number.isFinite(today) || !Number.isFinite(night)) return false;
  const days = Math.round((today - night) / 86_400_000);
  return days >= 0 && days <= 1;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function nightMoniesManualFrom(row: Partial<Record<NightMoniesField, unknown>> | null | undefined): NightMoniesManual {
  return {
    reception_cash: num(row?.reception_cash),
    reception_card: num(row?.reception_card),
    cash_paid_out: num(row?.cash_paid_out),
    actual_cash: num(row?.actual_cash),
    actual_card: num(row?.actual_card),
  };
}

/**
 * Reads a typed figure. Blank is allowed while saving for later; "12,50",
 * "€12.50" and "1,234.50" are all read the way staff mean them.
 */
export function parseNightMoniesAmount(raw: unknown): number | null | "invalid" {
  let s = String(raw ?? "").trim().replace(/[€£$\s]/g, "");
  if (!s) return null;
  // A single comma with 1-2 digits after it is a decimal comma (Spanish keyboards).
  if (/^-?\d+,\d{1,2}$/.test(s)) s = s.replace(",", ".");
  else s = s.replace(/,/g, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return "invalid";
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return "invalid";
  return round2(n);
}

/** Expected = Door + reception (- cash paid out); difference = actual - expected. Negative = short. */
export function nightMoniesTotals(door: Pick<NightMoniesDoor, "cash" | "card">, m: NightMoniesManual): NightMoniesTotals {
  const expected_cash = round2(door.cash + (m.reception_cash ?? 0) - (m.cash_paid_out ?? 0));
  const expected_card = round2(door.card + (m.reception_card ?? 0));
  const actual_cash = m.actual_cash;
  const actual_card = m.actual_card;
  const diff_cash = actual_cash === null ? null : round2(actual_cash - expected_cash);
  const diff_card = actual_card === null ? null : round2(actual_card - expected_card);
  return {
    expected_cash,
    expected_card,
    expected_total: round2(expected_cash + expected_card),
    actual_cash,
    actual_card,
    actual_total: actual_cash === null || actual_card === null ? null : round2(actual_cash + actual_card),
    diff_cash,
    diff_card,
    diff_total: diff_cash === null || diff_card === null ? null : round2(diff_cash + diff_card),
  };
}

export function nightMoniesMissing(m: NightMoniesManual): NightMoniesField[] {
  return NIGHT_MONIES_FIELDS.filter((f) => m[f] === null);
}

type DoorBooking = {
  id: string;
  booking_ref: string;
  guest_name: string;
  billing_mode: string;
  balance_remaining: number | string | null;
  arrived_at: string | null;
  no_show: boolean | null;
};
type DoorPayment = { booking_id: string; amount: number | string; method: string; note: string | null };

/** A payment taken at the Door (Paid cash / Paid on card), not one the office added. */
export function isDoorPayment(p: Pick<DoorPayment, "method" | "note">): boolean {
  return (p.method === "cash" || p.method === "card") && /^door\b/i.test(String(p.note ?? "").trim());
}

/** Pure part of the Door section, so the sums can be tested without a database. */
export function buildNightMoniesDoor(bookings: DoorBooking[], payments: DoorPayment[]): NightMoniesDoor {
  const byBooking = new Map<string, { cash: number; card: number }>();
  for (const p of payments) {
    if (!isDoorPayment(p)) continue;
    const cur = byBooking.get(p.booking_id) ?? { cash: 0, card: 0 };
    if (p.method === "cash") cur.cash += Number(p.amount) || 0;
    else cur.card += Number(p.amount) || 0;
    byBooking.set(p.booking_id, cur);
  }
  const lines: NightMoniesDoorLine[] = [];
  for (const b of bookings) {
    const paid = byBooking.get(b.id);
    const cash = round2(paid?.cash ?? 0);
    const card = round2(paid?.card ?? 0);
    const left = Math.max(0, round2(Number(b.balance_remaining) || 0));
    const notCollected = !paid && b.billing_mode === "deposit" && Boolean(b.arrived_at) && !b.no_show && left > 0;
    // Fully prepaid guests with nothing taken at the Door stay off the sheet.
    if (!paid && !notCollected) continue;
    lines.push({
      booking_id: b.id,
      booking_ref: b.booking_ref,
      guest_name: b.guest_name,
      balance_due: round2(left + cash + card),
      card,
      cash,
      not_collected: notCollected,
    });
  }
  lines.sort((a, b) => Number(a.not_collected) - Number(b.not_collected) || a.guest_name.localeCompare(b.guest_name));
  return {
    lines,
    balance_due: round2(lines.reduce((n, l) => n + l.balance_due, 0)),
    card: round2(lines.reduce((n, l) => n + l.card, 0)),
    cash: round2(lines.reduce((n, l) => n + l.cash, 0)),
    not_collected: round2(lines.filter((l) => l.not_collected).reduce((n, l) => n + l.balance_due, 0)),
  };
}

/** Live Door section for one island and night, straight from bookings and the payment ledger. */
export async function loadNightMoniesDoor(
  supabase: SupabaseClient,
  businessId: string,
  showDate: string,
  island: string,
): Promise<{ door: NightMoniesDoor; waiting: number; error: string | null }> {
  const { data: rows, error } = await supabase
    .from("show_bookings")
    .select("id,booking_ref,guest_name,billing_mode,balance_remaining,arrived_at,no_show")
    .eq("business_id", businessId)
    .eq("show_date", showDate)
    .eq("island", island)
    .is("cancelled_at", null)
    .order("id")
    .range(0, 1999);
  if (error) return { door: buildNightMoniesDoor([], []), waiting: 0, error: error.message };
  const bookings = (rows ?? []) as DoorBooking[];
  const payments: DoorPayment[] = [];
  const ids = bookings.map((b) => b.id);
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error: payErr } = await supabase
      .from("show_booking_payments")
      .select("booking_id,amount,method,note")
      .eq("business_id", businessId)
      .in("booking_id", ids.slice(i, i + 150))
      .in("method", ["cash", "card"]);
    if (payErr) return { door: buildNightMoniesDoor([], []), waiting: 0, error: payErr.message };
    payments.push(...((data ?? []) as DoorPayment[]));
  }
  const waiting = bookings.filter((b) => !b.arrived_at && !b.no_show).length;
  return { door: buildNightMoniesDoor(bookings, payments), waiting, error: null };
}

/** "Sat 02/01/2027" */
export function nightMoniesDateLabel(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(`${iso}T12:00:00Z`);
  const day = d.toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
  return `${day} ${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

/** "02/01/2027 22:30" in Canary time. */
export function nightMoniesTimeLabel(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Atlantic/Canary",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")} ${get("hour")}:${get("minute")}`;
}

export function nightMoniesHref(date: string, island: string, extra?: Record<string, string>): string {
  const q = new URLSearchParams({ date, island, ...(extra ?? {}) });
  return `/dashboard/show-ops/door/monies?${q.toString()}`;
}

export function nightMoniesPdfHref(date: string, island: string): string {
  const q = new URLSearchParams({ date, island });
  return `/dashboard/show-ops/door/monies/pdf?${q.toString()}`;
}
