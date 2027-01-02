import Link from "next/link";

import { ArrivalPaxForm } from "@/components/show-ops/arrival-pax-form";
import { BookingFlags } from "@/components/show-ops/booking-flags";
import { DateIslandFilter } from "@/components/show-ops/date-island-filter";
import { DoorListPay } from "@/components/show-ops/door-list-pay";
import { DoorListRefund } from "@/components/show-ops/door-list-refund";
import { DoorAutoRefresh } from "@/components/show-ops/door-auto-refresh";
import { ListFlagButton } from "@/components/show-ops/list-flag-button";
import { LocalTime } from "@/components/show-ops/local-time";
import { NightMoniesPrompt } from "@/components/show-ops/night-monies-prompt";
import { NoShowDecisionForm, TicketPhotoControl } from "@/components/show-ops/no-show-decision";
import { SHOW_OPS_GHOST_BTN, ShowOpsPageHeader } from "@/components/show-ops/show-ops-page-header";
import { TableNumberInput } from "@/components/show-ops/table-number-input";
import { DoorTicketScanner } from "@/components/show-ops/ticket-scanner";
import { requireShowOpsPage } from "@/lib/show-ops/access";
import {
  formatShowOpsDoorTime,
  formatShowOpsMoney,
  formatShowOpsPax,
  showOpsArrivalMark,
  showOpsBookingPayView,
  showOpsDoorDueAmount,
  showOpsDayName,
  showOpsDoorPayPhrase,
  round2,
  surnameKey,
} from "@/lib/show-ops/calc";
import { showOpsCurrencyFor } from "@/lib/show-ops/config";
import { isoDateInTimeZone } from "@/lib/show-ops/digest";
import { isDoorPayment, nightMoniesHref } from "@/lib/show-ops/night-monies";
import type { ShowOpsCurrency } from "@/lib/show-ops/types";

type DoorRow = {
  island: string | null;
  id: string;
  booking_ref: string;
  guest_name: string;
  show_name: string;
  hotel_name: string | null;
  pickup_stop_name: string | null;
  pickup_time: string | null;
  adults: number;
  children: number;
  infants: number;
  dietary_required: boolean | null;
  dietary_notes: string | null;
  office_comments: string | null;
  billing_mode: string;
  payment_status: string;
  total_cost: number;
  balance_remaining: number;
  nett_total: number | null;
  cancelled_at: string | null;
  arrived_at: string | null;
  arrived_pax: number | null;
  no_show: boolean | null;
  door_pay_method: string | null;
  table_number: string | null;
  no_show_charge: "charge" | "write_off" | null;
  no_show_proof_path: string | null;
  invoice_id: string | null;
  supplier_name: string | null;
  proofUrl?: string | null;
  /** What was taken at the Door, from the ledger, e.g. "€20.00 cash + €9.00 card". */
  doorPaid?: string;
};

export default async function ShowOpsDoorPage({
  searchParams,
}: {
  // `slot` is still accepted from old links and bookmarks but ignored: there is
  // one show a night now, and the Door shows every booking for that night.
  searchParams: Promise<{ date?: string; island?: string; show?: string; slot?: string; partner?: string }>;
}) {
  const sp = await searchParams;
  const ctx = await requireShowOpsPage("door");
  const date = sp.date || isoDateInTimeZone(new Date(), "Atlantic/Canary");
  const island = sp.island || "";
  const showFilter = sp.show || "";
  // Matty, 20 Dec: pick one partner booked on the night, or All (default).
  const partnerParam = sp.partner || "";
  // Money is shown in each booking's own island currency (UK legs in pounds), not the filter's.
  const moneyFor = (rowIsland: string | null | undefined) => (n: number) =>
    formatShowOpsMoney(n, showOpsCurrencyFor(ctx.config, rowIsland || island));
  const day = showOpsDayName(date);

  let query = ctx.supabase
    .from("show_bookings")
    .select(
      "id,island,booking_ref,guest_name,show_name,hotel_name,pickup_stop_name,pickup_time,adults,children,infants,dietary_required,dietary_notes,office_comments,billing_mode,payment_status,total_cost,balance_remaining,nett_total,cancelled_at,arrived_at,arrived_pax,no_show,door_pay_method,table_number,no_show_charge,no_show_proof_path,invoice_id,supplier_name",
    )
    .eq("business_id", ctx.business.id)
    .eq("show_date", date)
    .is("cancelled_at", null);
  if (island) query = query.eq("island", island);

  const [{ data: bookingRows, error: bookingsError }, { data: savedShows }, { data: moniesRows }] = await Promise.all([
    query.order("id").range(0, 1999),
    ctx.supabase.from("show_products").select("name").eq("business_id", ctx.business.id).eq("active", true).order("name"),
    // End of Night Monies Sheet status per island; a missing table just means no prompt state.
    ctx.supabase.from("show_night_monies").select("island,status").eq("business_id", ctx.business.id).eq("show_date", date),
  ]);
  // A failed read must look like a failure at the door, never like "everyone is in".
  const loadError = bookingsError ? bookingsError.message : (bookingRows ?? []).length >= 2000 ? "This night has more than 2,000 bookings; the list is cut off. Filter by island or show." : null;

  const nightBookings = ((bookingRows ?? []) as DoorRow[]).filter((b) => !showFilter || b.show_name === showFilter);
  const nightPartners = [...new Set(nightBookings.map(partnerLabel))].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
  // A partner with nothing booked tonight falls back to All, so the door never shows an empty "everyone is in".
  const partnerFilter = nightPartners.includes(partnerParam) ? partnerParam : "";
  const bookings = nightBookings.filter((b) => !partnerFilter || partnerLabel(b) === partnerFilter);
  const partnerHref = (partner: string) => {
    const qs = new URLSearchParams({ date });
    if (island) qs.set("island", island);
    if (showFilter) qs.set("show", showFilter);
    if (partner) qs.set("partner", partner);
    return `/dashboard/show-ops/door?${qs.toString()}`;
  };

  // Sign any ticket photos so the door card can link them.
  await Promise.all(
    bookings
      .filter((b) => b.no_show_proof_path)
      .map(async (b) => {
        const { data } = await ctx.supabase.storage
          .from("show-ops-proofs")
          .createSignedUrl(b.no_show_proof_path!, 60 * 60);
        if (data?.signedUrl) b.proofUrl = data.signedUrl;
      }),
  );

  // Joel/Matty, 20 Dec: split payments. Say what was actually taken at the Door
  // ("€20.00 cash + €9.00 card"), read from the ledger, not just the last method tapped.
  const paidAtDoor = bookings.filter((b) => b.door_pay_method).map((b) => b.id);
  if (paidAtDoor.length) {
    const { data: doorPays } = await ctx.supabase
      .from("show_booking_payments")
      .select("booking_id,amount,method,note")
      .in("booking_id", paidAtDoor);
    const byId = new Map(bookings.map((b) => [b.id, b]));
    const sums = new Map<string, { cash: number; card: number }>();
    for (const p of doorPays ?? []) {
      if (!isDoorPayment(p) || Number(p.amount) <= 0) continue;
      const cur = sums.get(p.booking_id) ?? { cash: 0, card: 0 };
      if (p.method === "cash") cur.cash += Number(p.amount);
      else cur.card += Number(p.amount);
      sums.set(p.booking_id, cur);
    }
    for (const [id, sum] of sums) {
      const b = byId.get(id);
      if (!b) continue;
      const fmt = moneyFor(b.island);
      const bits = [sum.cash > 0 ? `${fmt(sum.cash)} cash` : "", sum.card > 0 ? `${fmt(sum.card)} on card` : ""].filter(Boolean);
      if (bits.length) b.doorPaid = bits.join(" + ");
    }
  }

  const showNames = [
    ...new Set([...(savedShows ?? []).map((p) => p.name), ...bookings.map((b) => b.show_name), showFilter].filter(Boolean)),
  ].sort();

  const waiting = bookings
    .filter((b) => !b.arrived_at && !b.no_show)
    // Joel, 20 Dec: grouped by partner (TFS Reception, Get Your Guide…), then surname.
    .sort(
      (a, b) =>
        partnerLabel(a).localeCompare(partnerLabel(b), undefined, { sensitivity: "base" }) ||
        surnameKey(a.guest_name).localeCompare(surnameKey(b.guest_name)),
    );
  const waitingGroups: Array<{ partner: string; rows: DoorRow[] }> = [];
  for (const b of waiting) {
    const last = waitingGroups[waitingGroups.length - 1];
    if (last && last.partner.toLowerCase() === partnerLabel(b).toLowerCase()) last.rows.push(b);
    else waitingGroups.push({ partner: partnerLabel(b), rows: [b] });
  }
  const inNow = bookings
    .filter((b) => b.arrived_at)
    .sort((a, b) => String(b.arrived_at).localeCompare(String(a.arrived_at)));
  const absent = bookings.filter((b) => b.no_show && !b.arrived_at);
  // Monies sheet: one per island. Prompt once nobody is left waiting and that island's sheet is not completed.
  const moniesStatus = new Map(((moniesRows ?? []) as Array<{ island: string; status: string }>).map((r) => [r.island, r.status]));
  const nightIslands = island ? [island] : [...new Set(bookings.map((b) => b.island).filter((v): v is string => Boolean(v)))];
  const moniesOpen = nightIslands.filter((name) => moniesStatus.get(name) !== "completed");
  const moniesTarget = island || (moniesOpen.length === 1 ? moniesOpen[0] : "");
  const moniesHref = moniesTarget ? nightMoniesHref(date, moniesTarget) : `/dashboard/show-ops/door/monies?date=${encodeURIComponent(date)}`;
  const showMoniesPrompt = !loadError && !showFilter && !partnerFilter && bookings.length > 0 && waiting.length === 0 && moniesOpen.length > 0;
  const waitingPax = waiting.reduce((n, b) => n + b.adults + b.children + b.infants, 0);
  const inPax = inNow.reduce((n, b) => n + (b.arrived_pax ?? b.adults + b.children + b.infants), 0);

  return (
    <div className="space-y-4">
      <ShowOpsPageHeader
        eyebrow="Door staff"
        title="Door"
        subtitle={`${day ? `${day} · ` : ""}${date} · live arrivals: scan the guest QR or tap them in and they move to Arrived with the time. Printed office, bus and dietary sheets live under Night lists.`}
        actions={
          <span className="flex flex-wrap items-center gap-2">
            <Link
              href={`/dashboard/show-ops/door/tables?date=${encodeURIComponent(date)}${island ? `&island=${encodeURIComponent(island)}` : ""}`}
              className={`${SHOW_OPS_GHOST_BTN} min-h-[44px]`}
            >
              Tables
            </Link>
            <Link href={moniesHref} className={`${SHOW_OPS_GHOST_BTN} min-h-[44px]`}>
              Monies sheet{island && moniesStatus.get(island) === "completed" ? " ✓" : ""}
            </Link>
            <DoorAutoRefresh />
          </span>
        }
      />

      {showMoniesPrompt ? (
        <NightMoniesPrompt
          href={moniesHref}
          nightKey={`${date}:${island || "all"}`}
          started={moniesOpen.some((name) => moniesStatus.get(name) === "draft")}
        />
      ) : null}

      <DoorTicketScanner date={date} island={island} />

      <DateIslandFilter
        key={`${date}:${island}:${showFilter}:${partnerFilter}`}
        extra={partnerFilter ? { partner: partnerFilter } : {}}
        basePath="/dashboard/show-ops/door"
        date={date}
        island={island}
        islands={ctx.config.islands}
        showName={showFilter}
        showNames={showNames}
        includeShow
        touch
      />

      {nightPartners.length > 1 || partnerFilter ? (
        <nav aria-label="Partner" className="flex flex-wrap gap-2">
          {["", ...nightPartners].map((partner) => {
            const active = partner === partnerFilter;
            return (
              <Link
                key={partner || "all"}
                href={partnerHref(partner)}
                aria-current={active ? "true" : undefined}
                className={`inline-flex min-h-[44px] items-center rounded-full px-4 text-sm font-semibold ring-1 ${
                  active ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-700 ring-slate-300"
                }`}
              >
                {partner || "All partners"}
              </Link>
            );
          })}
        </nav>
      ) : null}

      <p className="text-sm font-medium text-slate-600">
        {waiting.length + inNow.length + absent.length} bookings · {waitingPax + inPax} people
        <span className="text-slate-400">
          {" "}
          · {inPax ? `${inPax} in, ${waitingPax} still outside` : "none in yet"}
          {absent.length ? ` · ${absent.length} no-show` : ""}
        </span>
      </p>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">Waiting</h3>
        {loadError ? (
          <p className="rounded-2xl bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900">
            The door list could not be loaded: {loadError} Refresh before checking anyone in.
          </p>
        ) : waiting.length ? (
          waitingGroups.map((g) => (
            <div key={g.partner} className="space-y-2 pt-2 first:pt-0">
              <h4 className="flex items-center justify-between gap-3 rounded-xl bg-slate-900 px-4 py-2.5 text-white shadow-sm">
                <span className="truncate text-base font-bold">{g.partner}</span>
                <span className="shrink-0 rounded-full bg-white/20 px-2.5 py-0.5 text-sm font-semibold">
                  {g.rows.length} {g.rows.length === 1 ? "booking" : "bookings"} ·{" "}
                  {g.rows.reduce((n, b) => n + b.adults + b.children + b.infants, 0)} pax
                </span>
              </h4>
              {g.rows.map((b) => (
                <DoorCard key={b.id} row={b} money={moneyFor(b.island)} currency={showOpsCurrencyFor(ctx.config, b.island || island)} />
              ))}
            </div>
          ))
        ) : (
          <p className="rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">Everyone on this list is in.</p>
        )}
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">Arrived</h3>
        {inNow.length ? (
          inNow.map((b) => <DoorCard key={b.id} row={b} money={moneyFor(b.island)} currency={showOpsCurrencyFor(ctx.config, b.island || island)} />)
        ) : (
          <p className="rounded-2xl bg-white px-4 py-3 text-sm text-slate-500 ring-1 ring-slate-200">Nobody scanned in yet.</p>
        )}
      </section>

      {absent.length ? (
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">No-show</h3>
          {absent.map((b) => (
            <DoorCard key={b.id} row={b} money={moneyFor(b.island)} currency={showOpsCurrencyFor(ctx.config, b.island || island)} />
          ))}
        </section>
      ) : null}
    </div>
  );
}

function partnerLabel(row: DoorRow): string {
  return row.supplier_name?.trim() || "No partner";
}

function DoorCard({ row, money, currency }: { row: DoorRow; money: (n: number) => string; currency: ShowOpsCurrency }) {
  const arrival = showOpsArrivalMark({
    adults: row.adults,
    children: row.children,
    infants: row.infants,
    arrivedPax: row.arrived_pax,
    arrivedAt: row.arrived_at,
    noShow: row.no_show,
  });
  const pay = showOpsBookingPayView({
    billingMode: row.billing_mode,
    totalCost: row.total_cost,
    balanceRemaining: row.balance_remaining,
    nettTotal: row.nett_total,
    paymentStatus: row.payment_status,
    cancelledAt: row.cancelled_at,
  });
  const inAt = formatShowOpsDoorTime(row.arrived_at);
  // Invoice bookings show nothing due at the door (Joel, 2 Jan 2027); the partner pays on the invoice.
  const doorDue = showOpsDoorDueAmount(row.billing_mode, pay);
  const due = doorDue != null ? money(doorDue) : null;
  const payPhrase = row.doorPaid || showOpsDoorPayPhrase(row.door_pay_method);
  // Invoice bookings are settled with the partner, never at the door.
  // Nothing owed (paid in full, partner deposit covers it, or a €0 booking): no pay buttons.
  const nothingDue = row.billing_mode === "deposit" && !(Number(row.balance_remaining) > 0.009);
  const noDoorPay = Boolean(
    // A deposit booking amended up after a Door payment owes again, so it gets the buttons again.
    (row.billing_mode !== "deposit" && row.door_pay_method) ||
      arrival.status === "absent" ||
      row.billing_mode === "invoice" ||
      nothingDue,
  );

  return (
    <article
      id={`door-${row.id}`}
      className={`rounded-2xl px-4 py-3 ring-1 ${
        arrival.status === "all_in"
          ? "bg-emerald-50/80 ring-emerald-200"
          : arrival.status === "absent"
            ? "bg-slate-100 ring-slate-200 text-slate-500"
            : "bg-white ring-slate-200"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Link href={`/dashboard/show-ops/bookings/${row.id}`} className="block truncate text-lg font-semibold text-slate-900">
            {row.guest_name}
          </Link>
          <p className="mt-0.5 text-sm text-slate-500">
            {row.booking_ref}
            {` · ${row.show_name}`}
          </p>
        </div>
        <div className="shrink-0 text-right">
          {inAt && row.arrived_at ? (
            <p className="text-lg font-semibold tabular-nums text-emerald-800">
              <LocalTime iso={row.arrived_at} fallback={inAt} />
            </p>
          ) : arrival.status === "absent" ? (
            <p className="text-sm font-semibold text-slate-500">No-show</p>
          ) : (
            <p className="text-sm font-semibold text-slate-400">Waiting</p>
          )}
          <p className="text-sm font-medium text-slate-700">{formatShowOpsPax(row.adults, row.children, row.infants)}</p>
        </div>
      </div>
      {/* Richard/Matty, 21 Dec: every booking has a Table box, Unallocated until someone types one.
          The scan pop-up then shows it ("Table 24") with what's owed. */}
      <div
        className={`mt-2 flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 ${row.table_number ? "bg-slate-900 text-white" : "bg-slate-50 ring-1 ring-slate-200"}`}
      >
        <span className={`text-xs font-bold uppercase tracking-wide ${row.table_number ? "text-slate-300" : "text-slate-500"}`}>Table</span>
        <TableNumberInput bookingId={row.id} table={row.table_number} big className="text-slate-900" />
      </div>
      <p className="mt-2 text-sm text-slate-600">
        {[row.hotel_name, row.pickup_stop_name, row.pickup_time?.slice(0, 5)].filter(Boolean).join(" · ") || "No pickup"}
      </p>
      {/* Amber = special meal, rose = money due at the door, violet = office comment */}
      <BookingFlags
        dietaryRequired={row.dietary_required}
        dietaryNotes={row.dietary_notes}
        balanceDueLabel={due}
        comments={row.office_comments}
      />
      {payPhrase ? <p className="mt-1 text-sm font-medium text-emerald-800">Paid {payPhrase}</p> : null}

      {/* Mark people in and take payment, right from the phone */}
      <div className="mt-3 flex flex-col gap-2 border-t border-black/5 pt-3">
        <ArrivalPaxForm key={`${row.id}:${arrival.arrived}`} bookingId={row.id} mark={arrival} big />
        <NoShowDecisionForm
          bookingId={row.id}
          charge={row.no_show_charge === "write_off" || row.no_show_charge === "charge" ? row.no_show_charge : null}
          missing={arrival.missing ?? 0}
          booked={arrival.booked}
          invoiced={Boolean(row.invoice_id)}
          proofUrl={row.proofUrl ?? null}
          compact
          photo={false}
        />
        <TicketPhotoControl key={row.no_show_proof_path ?? "none"} bookingId={row.id} proofUrl={row.proofUrl ?? null} big />
        {noDoorPay ? null : (
          <DoorListPay bookingId={row.id} balance={round2(Number(row.balance_remaining) || 0)} currency={currency} />
        )}
        {row.billing_mode === "deposit" && Number(row.balance_remaining) < -0.009 && arrival.status !== "absent" ? (
          <DoorListRefund bookingId={row.id} refund={round2(-Number(row.balance_remaining))} currency={currency} />
        ) : null}
        <div className="flex flex-wrap gap-2">
          {/* A deposit booking's Door payment is in the ledger and can't be undone here (the action refuses), so no Undo. */}
          <ListFlagButton bookingId={row.id} flag="cash" label="Undo cash" hide={row.door_pay_method !== "cash" || row.billing_mode === "deposit"} undo big />
          <ListFlagButton bookingId={row.id} flag="card" label="Undo card" hide={row.door_pay_method !== "card" || row.billing_mode === "deposit"} undo big />
        </div>
      </div>
    </article>
  );
}
