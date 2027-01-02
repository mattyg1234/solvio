import Link from "next/link";

import { ArrivalPaxForm } from "@/components/show-ops/arrival-pax-form";
import { BookingFlags, FlagDots, FlagLegend } from "@/components/show-ops/booking-flags";
import { BusRunSheet } from "@/components/show-ops/bus-run-sheet";
import { ListFlagButton } from "@/components/show-ops/list-flag-button";
import { MealsSendForm } from "@/components/show-ops/meals-send-form";
import { mealsTotalsLines, type NightPaxTotals } from "@/lib/show-ops/night-list-pdf";
import { NightListPdfButton } from "@/components/show-ops/night-list-pdf-button";
import {
  NightListChips,
  nightListsHref,
} from "@/components/show-ops/night-list-chips";
import {
  NoShowDecisionForm,
  TicketPhotoControl,
} from "@/components/show-ops/no-show-decision";
import { PrintButton } from "@/components/show-ops/print-button";
import { ShowOpsPageHeader } from "@/components/show-ops/show-ops-page-header";
import { TableNumberInput } from "@/components/show-ops/table-number-input";
import { compareTableNumbers } from "@/lib/show-ops/table-number";
import { collectPartnerPages } from "@/lib/show-ops/partner-analytics";
import {
  loadDirectoryHotels,
  loadDirectoryStops,
} from "@/lib/show-ops/directory-data";
import { requireShowOpsPage } from "@/lib/show-ops/access";
import { pickupStopOffered } from "@/lib/show-ops/bus";
import { seatsPerBus } from "@/lib/show-ops/bus-seats";
import {
  formatShowOpsMoney,
  formatShowOpsPax,
  paxTotal,
  showOpsArrivalMark,
  showOpsBookingPayView,
  showOpsDoorDueAmount,
  showOpsDoorPayPhrase,
  surnameKey,
} from "@/lib/show-ops/calc";
import { hasShowOpsModule, showOpsCurrencyFor } from "@/lib/show-ops/config";
import {
  clickNightListSort,
  comparePartnerThenSurname,
  parseNightListSort,
  parseNightListViews,
  toggleNightListView,
  type NightListView,
} from "@/lib/show-ops/lists";

type BookingRow = {
  id: string;
  booking_ref: string;
  guest_name: string;
  guest_mobile: string | null;
  show_name: string;
  island: string;
  hotel_name: string | null;
  supplier_name: string | null;
  supplier_ticket_number: string | null;
  adults: number;
  children: number;
  infants: number;
  transport_required: boolean;
  pickup_stop_id: string | null;
  pickup_stop_name: string | null;
  pickup_time: string | null;
  dietary_required: boolean;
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
  door_pay_method: string | null;
  /** Richard, 21 Dec: the night's table; null = unallocated. */
  table_number: string | null;
  no_show: boolean | null;
  no_show_charge: "charge" | "write_off" | null;
  no_show_proof_path: string | null;
  invoice_id: string | null;
  proofUrl?: string | null;
  custom_answers: unknown;
  sales_channel: string;
  created_at: string;
};

function timeKey(raw: string | null | undefined): string {
  return String(raw || "99:99").slice(0, 5);
}

export default async function DailyListsPage({
  searchParams,
}: {
  searchParams: Promise<{
    date?: string;
    island?: string;
    tab?: string;
    views?: string;
    show?: string;
    sort?: string;
    q?: string;
    diet?: string;
    time_from?: string;
    time_to?: string;
    spaces?: string;
  }>;
}) {
  const sp = await searchParams;
  const ctx = await requireShowOpsPage("lists");
  if (!hasShowOpsModule(ctx.config, ctx.tier, "lists")) {
    return (
      <p className="text-sm text-slate-600">
        Lists are not enabled for this workspace.
      </p>
    );
  }

  const date = sp.date || new Date().toISOString().slice(0, 10);
  const island = sp.island || "";
  const views = parseNightListViews(sp);
  const showFilter = sp.show || "";
  const sortKeys = parseNightListSort(
    sp.sort,
    views.includes("bus") && views.length === 1 ? ["time"] : ["supplier"],
  );
  const sort = sortKeys.join(",");
  const q = (sp.q || "").trim().toLowerCase();
  const dietOnly = sp.diet === "1";
  const timeFrom = sp.time_from || "";
  const timeTo = sp.time_to || "";
  const spacesOnly = sp.spaces === "1";
  // Each row formats in its own island's currency; the island filter is only the fallback.
  const money = (n: number, rowIsland?: string | null) =>
    formatShowOpsMoney(n, showOpsCurrencyFor(ctx.config, rowIsland || island));

  let query = ctx.supabase
    .from("show_bookings")
    .select("*")
    .eq("business_id", ctx.business.id)
    .eq("show_date", date);
  if (island) query = query.eq("island", island);
  query = query.is("cancelled_at", null);

  const [
    { data: bookingRows },
    { data: stopRows },
    { data: busOrders },
    { data: savedShows },
    { data: directoryHotels },
    { data: nightOrders },
  ] = await Promise.all([
    (async () => ({
      data: await collectPartnerPages<BookingRow>(async (offset, limit) => {
        const { data, error } = await query
          .order("id")
          .range(offset, offset + limit - 1);
        if (error)
          throw new Error(
            "Could not load this night list. Please reload before printing.",
          );
        return (data ?? []) as BookingRow[];
      }),
    }))(),
    loadDirectoryStops(ctx.supabase, ctx.business.id),
    ctx.supabase
      .from("show_bus_orders")
      .select("island,seats_ordered,bus_count,seats_by_bus")
      .eq("business_id", ctx.business.id)
      .eq("show_date", date),
    ctx.supabase
      .from("show_products")
      .select("name")
      .eq("business_id", ctx.business.id)
      .eq("active", true)
      .order("name"),
    loadDirectoryHotels(ctx.supabase, ctx.business.id),
    // Tonight-only pick-up times set on the bus board (stop id → HH:MM).
    ctx.supabase
      .from("show_bus_night_orders")
      .select("island,stop_times")
      .eq("business_id", ctx.business.id)
      .eq("show_date", date),
  ]);
  const nightTimeByStop = new Map<string, string>();
  for (const o of nightOrders ?? []) {
    for (const [id, t] of Object.entries((o.stop_times ?? {}) as Record<string, unknown>)) {
      const time = String(t ?? "").slice(0, 5);
      if (/^\d{2}:\d{2}$/.test(time)) nightTimeByStop.set(id, time);
    }
  }

  const bookings = (bookingRows ?? []) as BookingRow[];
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
  const stops = stopRows ?? [];
  const stopById = new Map(stops.map((s) => [s.id, s]));
  const seatsByIsland = new Map(
    (busOrders ?? []).map((o) => [o.island, Number(o.seats_ordered) || 0]),
  );
  // Gran Canaria runs two coaches: seats per coach, and which coach a stop belongs to.
  const seatsByIslandBus = new Map<string, number[] | null>(
    (busOrders ?? []).map((o) => [o.island, seatsPerBus({ seats_ordered: o.seats_ordered, bus_count: o.bus_count, seats_by_bus: o.seats_by_bus as number[] | null })]),
  );
  const busNoOfStop = (stopId: string | null | undefined): number => {
    const s = stopId ? stopById.get(stopId) : null;
    return Math.max(1, Math.trunc(Number((s as { bus_no?: number | null } | null | undefined)?.bus_no) || 1));
  };
  const twoBusIsland = (isl: string) =>
    (busOrders ?? []).some((o) => o.island === isl && (Number(o.bus_count) || 1) > 1) ||
    stops.some((s) => s.island === isl && ((s as { bus_no?: number | null }).bus_no ?? 1) > 1);

  const showNames = [
    ...new Set(
      [
        ...(savedShows ?? []).map((p) => p.name),
        ...bookings.map((b) => b.show_name),
        showFilter,
      ].filter(Boolean),
    ),
  ].sort();

  function matchesSearch(b: BookingRow): boolean {
    if (showFilter && b.show_name !== showFilter) return false;
    if (dietOnly && !b.dietary_required) return false;
    if (!q) return true;
    const hay = [
      b.guest_name,
      b.booking_ref,
      b.hotel_name,
      b.supplier_name,
      b.supplier_ticket_number,
      b.dietary_notes,
      b.pickup_stop_name,
      b.show_name,
      b.table_number ? `table ${b.table_number}` : null,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  }

  const filtered = bookings.filter(matchesSearch);

  function compareRows(a: BookingRow, b: BookingRow, key: string): number {
    if (key === "name")
      return surnameKey(a.guest_name).localeCompare(surnameKey(b.guest_name));
    if (key === "hotel")
      return (a.hotel_name || "").localeCompare(b.hotel_name || "");
    if (key === "show")
      return (a.show_name || "").localeCompare(b.show_name || "");
    if (key === "diet") {
      const d = Number(b.dietary_required) - Number(a.dietary_required);
      if (d !== 0) return d;
      return (a.dietary_notes || "").localeCompare(b.dietary_notes || "");
    }
    if (key === "ticket")
      return (a.supplier_ticket_number || "").localeCompare(
        b.supplier_ticket_number || "",
      );
    if (key === "time")
      return timeKey(a.pickup_time).localeCompare(timeKey(b.pickup_time));
    if (key === "ref") return a.booking_ref.localeCompare(b.booking_ref);
    if (key === "table") return compareTableNumbers(a.table_number, b.table_number);
    // "supplier": partner name A–Z, then surname (Joel, 20 Dec).
    return comparePartnerThenSurname(a, b);
  }

  function sortRows(rows: BookingRow[]): BookingRow[] {
    const copy = [...rows];
    copy.sort((a, b) => {
      for (const key of sortKeys) {
        const c = compareRows(a, b, key);
        if (c !== 0) return c;
      }
      return 0;
    });
    return copy;
  }

  const office = sortRows(filtered);
  const meals = sortRows(filtered.filter((b) => b.dietary_required));
  // Kitchen list footer (Joel, 2 Jan 2027): the whole night's pax for the island / show picked, not just the meal bookings.
  const nightPax = bookings
    .filter((b) => !showFilter || b.show_name === showFilter)
    .reduce(
      (t, b) => ({
        adults: t.adults + (Number(b.adults) || 0),
        children: t.children + (Number(b.children) || 0),
        infants: t.infants + (Number(b.infants) || 0),
      }),
      { adults: 0, children: 0, infants: 0 },
    );
  const door = sortRows(
    filtered.filter((b) => !b.no_show || views.includes("door")),
  );
  const busAll = filtered.filter((b) => b.transport_required);
  const bus = busAll
    .map((b) => {
      const stop = b.pickup_stop_id ? stopById.get(b.pickup_stop_id) : null;
      return {
        ...b,
        resort: stop?.resort || "",
        stop_sort: stop?.sort_order ?? 9999,
        guide_notes: stop?.guide_notes || "",
        mapUrl: stop?.map_url ?? null,
        photoUrl: stop?.photo_url ?? null,
        time_key: timeKey((b.pickup_stop_id && nightTimeByStop.get(b.pickup_stop_id)) || stop?.pickup_time || b.pickup_time),
        stop_label: stop
          ? `${stop.resort} · ${stop.stop_name}`
          : b.pickup_stop_name || "—",
      };
    })
    .filter((b) => {
      if (timeFrom && b.time_key < timeFrom) return false;
      if (timeTo && b.time_key > timeTo) return false;
      return true;
    })
    .sort((a, b) => {
      const islandCmp = (a.island || "").localeCompare(b.island || "");
      if (islandCmp !== 0) return islandCmp;
      const resortCmp = a.resort.localeCompare(b.resort);
      if (resortCmp !== 0) return resortCmp;
      if (a.stop_sort !== b.stop_sort) return a.stop_sort - b.stop_sort;
      return a.time_key.localeCompare(b.time_key);
    });

  const busPaxByIsland = new Map<string, number>();
  const busPaxByIslandBus = new Map<string, number>();
  for (const b of busAll) {
    busPaxByIsland.set(
      b.island,
      (busPaxByIsland.get(b.island) || 0) +
        paxTotal(b.adults, b.children, b.infants),
    );
    const k = `${b.island}#${busNoOfStop(b.pickup_stop_id)}`;
    busPaxByIslandBus.set(k, (busPaxByIslandBus.get(k) || 0) + paxTotal(b.adults, b.children, b.infants));
  }

  const busGrouped = (() => {
    const groups: Array<{
      key: string;
      island: string;
      time: string;
      label: string;
      notes: string;
      mapUrl: string | null;
      photoUrl: string | null;
      pax: number;
      rows: typeof bus;
      seatsLeft: number | null;
      bus: number | null;
    }> = [];
    const index = new Map<string, number>();
    for (const b of bus) {
      const key = b.pickup_stop_id || `none-${b.island}`;
      const two = twoBusIsland(b.island);
      const busNo = two ? busNoOfStop(b.pickup_stop_id) : null;
      const perBus = seatsByIslandBus.get(b.island) ?? null;
      const seats = two && perBus
        ? perBus[(busNo ?? 1) - 1] ?? null
        : seatsByIsland.has(b.island)
          ? seatsByIsland.get(b.island)!
          : null;
      const used = two ? busPaxByIslandBus.get(`${b.island}#${busNo ?? 1}`) || 0 : busPaxByIsland.get(b.island) || 0;
      if (spacesOnly && (seats == null || seats - used <= 0)) continue;
      let gi = index.get(key);
      if (gi == null) {
        gi = groups.length;
        index.set(key, gi);
        groups.push({
          key,
          island: b.island,
          time: b.time_key === "99:99" ? "—" : b.time_key,
          label: b.stop_label,
          notes: b.guide_notes,
          mapUrl: b.mapUrl,
          photoUrl: b.photoUrl,
          pax: 0,
          rows: [],
          seatsLeft: seats != null ? seats - used : null,
          bus: busNo,
        });
      }
      groups[gi].rows.push(b);
      groups[gi].pax += paxTotal(b.adults, b.children, b.infants);
    }
    return groups;
  })();
  for (const g of busGrouped) {
    g.rows = sortRows(g.rows) as typeof g.rows;
  }

  const usedStopIds = new Set(
    bookings
      .map((b) => b.pickup_stop_id)
      .filter((id): id is string => Boolean(id)),
  );
  const stopOptions = stops
    .filter(
      (s) =>
        s.active !== false &&
        (usedStopIds.has(s.id) ||
          pickupStopOffered(s, { island, showDate: date })),
    )
    .map((s) => ({
      id: s.id,
      keywords: directoryHotels
        .filter((hotel) => hotel.bus_stop_id === s.id)
        .map((hotel) => hotel.name)
        .join(" "),
      label: `${s.island} · ${s.resort} · ${s.stop_name}${s.pickup_time ? ` · ${String(s.pickup_time).slice(0, 5)}` : ""}${s.runs_on ? ` · ${s.runs_on}` : ""}`,
    }));

  const byIsland = new Map<string, number>();
  const byChannel = new Map<string, number>();
  const byShow = new Map<string, number>();
  for (const b of bookings) {
    byIsland.set(b.island, (byIsland.get(b.island) || 0) + 1);
    byChannel.set(b.sales_channel, (byChannel.get(b.sales_channel) || 0) + 1);
    byShow.set(
      b.show_name,
      (byShow.get(b.show_name) || 0) +
        paxTotal(b.adults, b.children, b.infants),
    );
  }

  const qs = (next?: { views?: NightListView[]; sort?: string }) =>
    nightListsHref({
      date,
      views: next?.views ?? views,
      island,
      show: showFilter,
      sort: next?.sort ?? sort,
      q: sp.q,
      timeFrom,
      timeTo,
      spacesOnly,
    });

  const sortHref = (key: string) =>
    qs({ sort: clickNightListSort(sortKeys, key).join(",") });

  return (
    <div className="space-y-4 print:space-y-2">
      <div className="print:hidden space-y-3">
        <ShowOpsPageHeader
          eyebrow="Analytics"
          title="Night lists"
          subtitle={`One list per job. Tick guests off here instead of reprinting and highlighting. ${date}${island ? ` · ${island}` : " · all islands"}.`}
          actions={<PrintButton label="Print / send this list" />}
        />
        <form
          method="get"
          className="flex flex-wrap items-end gap-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200/80"
        >
          <input type="hidden" name="views" value={views.join(",")} />
          <label className="text-xs font-medium text-slate-600">
            Date
            <input
              name="date"
              type="date"
              defaultValue={date}
              className="mt-1 block rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
            />
          </label>
          <label className="text-xs font-medium text-slate-600">
            Island
            <select
              name="island"
              defaultValue={island}
              className="mt-1 block min-w-[10rem] rounded-lg border px-2 py-1.5 text-sm"
            >
              <option value="">All islands</option>
              {ctx.config.islands.map((i) => (
                <option key={i} value={i}>
                  {i}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-medium text-slate-600">
            Show
            <select
              name="show"
              defaultValue={showFilter}
              className="mt-1 block min-w-[12rem] rounded-lg border px-2 py-1.5 text-sm"
            >
              <option value="">All shows</option>
              {showNames.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-medium text-slate-600">
            Sort
            <select
              name="sort"
              defaultValue={sortKeys[0] || "supplier"}
              className="mt-1 block rounded-lg border px-2 py-1.5 text-sm"
            >
              <option value="supplier">Partner, then surname</option>
              <option value="name">Surname</option>
              <option value="hotel">Hotel</option>
              <option value="show">Show</option>
              <option value="time">Pickup time</option>
              <option value="diet">Dietary first</option>
              <option value="ticket">Ticket #</option>
              <option value="ref">Booking ref</option>
              <option value="table">Table number</option>
            </select>
          </label>
          <label className="text-xs font-medium text-slate-600">
            Search
            <input
              name="q"
              defaultValue={sp.q || ""}
              placeholder="Name, hotel, ticket, ref…"
              className="mt-1 block min-w-[12rem] rounded-lg border px-2 py-1.5 text-sm"
            />
          </label>
          <label className="flex items-center gap-1.5 pb-2 text-xs text-slate-700">
            <input
              type="checkbox"
              name="diet"
              value="1"
              defaultChecked={dietOnly}
            />{" "}
            Diet only
          </label>
          {views.includes("bus") ? (
            <>
              <label className="text-xs font-medium text-slate-600">
                From
                <input
                  name="time_from"
                  type="time"
                  defaultValue={timeFrom}
                  className="mt-1 block rounded-lg border px-2 py-1.5 text-sm"
                />
              </label>
              <label className="text-xs font-medium text-slate-600">
                To
                <input
                  name="time_to"
                  type="time"
                  defaultValue={timeTo}
                  className="mt-1 block rounded-lg border px-2 py-1.5 text-sm"
                />
              </label>
              <label className="flex items-center gap-1.5 pb-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  name="spaces"
                  value="1"
                  defaultChecked={spacesOnly}
                />{" "}
                Island still has bus seats
              </label>
            </>
          ) : null}
          <button
            type="submit"
            className="rounded-xl bg-[var(--show-ops-primary,#7c3aed)] px-4 py-2 text-sm font-semibold text-white"
          >
            Apply
          </button>
        </form>
      </div>

      <header className="mb-4 hidden print:block">
        <div className="flex items-center gap-3 border-b border-slate-300 pb-3">
          {ctx.branding.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={ctx.branding.logoUrl}
              alt=""
              className="h-10 w-auto object-contain"
            />
          ) : null}
          <div>
            <p
              className="text-lg font-semibold"
              style={{ color: ctx.branding.primaryColor }}
            >
              {ctx.branding.displayName}
            </p>
            <p className="text-xs text-slate-600">
              {date}
              {island ? ` · ${island}` : ""}
              {showFilter ? ` · ${showFilter}` : ""}
              {views.length ? ` · ${views.join(" + ")}` : ""}
            </p>
          </div>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <NightListChips
          active={views}
          hrefFor={(id) => qs({ views: toggleNightListView(views, id) })}
        />
      </div>
      <p className="print:hidden text-sm text-slate-500">
        Click a list to add it. Click again to remove. Click column headers to
        sort — each extra click adds another sort.
        {sortKeys.length > 1 ? ` Sorting by ${sortKeys.join(" then ")}.` : ""}
      </p>
      <FlagLegend className="-mt-2" />

      {views.includes("office") ? (
        <OfficeTable
          date={date}
          island={island || null}
          showName={showFilter || null}
          view="office"
          title="Office list"
          rows={office}
          questions={ctx.config.booking_questions.filter(
            (q) => q.show_on_office_list,
          )}
          money={money}
          sortKeys={sortKeys}
          sortHref={sortHref}
        />
      ) : null}

      {views.includes("meals") ? (
        <OfficeTable
          date={date}
          island={island || null}
          showName={showFilter || null}
          view="meals"
          title="Special meals"
          rows={meals}
          nightTotals={nightPax}
          questions={ctx.config.booking_questions.filter(
            (q) => q.show_on_office_list,
          )}
          money={money}
          sortKeys={sortKeys}
          sortHref={sortHref}
        />
      ) : null}

      {views.includes("door") ? (
        <DoorTable
          date={date}
          island={island || null}
          showName={showFilter || null}
          rows={door}
          money={money}
          sortKeys={sortKeys}
          sortHref={sortHref}
        />
      ) : null}

      {views.includes("bus") ? (
        <BusRunSheet
          canManageOrders={["owner", "admin", "finance", "office"].includes(ctx.role)}
          date={date}
          groups={busGrouped as never}
          stopOptions={stopOptions}
          sortKeys={sortKeys}
          sortHref={{
            name: sortHref("name"),
            hotel: sortHref("hotel"),
            diet: sortHref("diet"),
          }}
        />
      ) : null}
    </div>
  );
}

function SortCol({
  label,
  k,
  sortKeys,
  sortHref,
}: {
  label: string;
  k: string;
  sortKeys: string[];
  sortHref: (key: string) => string;
}) {
  const rank = sortKeys.indexOf(k);
  return (
    <th className="px-3 py-2">
      <Link
        href={sortHref(k)}
        className={rank >= 0 ? "text-slate-900 underline" : "hover:underline"}
      >
        {label}
        {rank >= 0 ? (
          <span className="ml-1 text-[10px] font-semibold text-slate-500">
            {rank + 1}
          </span>
        ) : null}
      </Link>
    </th>
  );
}

/**
 * One booking as a phone card — the readable, tappable form of a list row on
 * small screens. Carries the same door actions as the desktop table so staff
 * can mark arrivals and payments from a phone at the entrance.
 */
function ListCard({
  b,
  variant,
  questions,
  money,
}: {
  b: BookingRow;
  variant: "office" | "door";
  questions: Array<{ id: string; label: string }>;
  money: (n: number, island?: string | null) => string;
}) {
  const answers =
    b.custom_answers && typeof b.custom_answers === "object"
      ? (b.custom_answers as Record<string, string | boolean | number>)
      : {};
  const pay = showOpsBookingPayView({
    billingMode: b.billing_mode,
    totalCost: b.total_cost,
    balanceRemaining: b.balance_remaining,
    nettTotal: b.nett_total,
    paymentStatus: b.payment_status,
    cancelledAt: b.cancelled_at,
  });
  const arrival = showOpsArrivalMark({
    adults: b.adults,
    children: b.children,
    infants: b.infants,
    arrivedPax: b.arrived_pax,
    arrivedAt: b.arrived_at,
    noShow: b.no_show,
  });
  const payPhrase = showOpsDoorPayPhrase(b.door_pay_method);
  const tone =
    arrival.status === "all_in"
      ? "bg-emerald-50 ring-emerald-200"
      : arrival.status === "partial"
        ? "bg-amber-50 ring-amber-200"
        : arrival.status === "absent"
          ? "bg-slate-100 ring-slate-200 opacity-70"
          : "bg-white ring-slate-200";
  // Door cards hide what an invoice booking owes (Joel, 2 Jan 2027); the office card keeps it.
  const shownDue =
    variant === "door"
      ? showOpsDoorDueAmount(b.billing_mode, pay)
      : pay.outstandingAmount != null && pay.outstandingAmount !== 0
        ? pay.outstandingAmount
        : null;
  const owed = shownDue != null ? money(shownDue, b.island) : pay.label;
  return (
    <div className={`rounded-2xl p-3 ring-1 ${tone}`}>
      <div className="flex items-start justify-between gap-2">
        <Link
          href={`/dashboard/show-ops/bookings/${b.id}`}
          className="text-[15px] font-semibold leading-tight hover:underline"
        >
          {b.guest_name}
        </Link>
        <span className="whitespace-nowrap text-right text-sm font-medium">
          {formatShowOpsPax(b.adults, b.children, b.infants)}
          {arrival.status !== "pending" ? (
            <span
              className={`block text-[11px] font-semibold ${arrival.status === "partial" ? "text-amber-800" : arrival.status === "all_in" ? "text-emerald-800" : "text-rose-700"}`}
            >
              {arrival.shortLabel}
              {arrival.status === "partial" && arrival.missing
                ? ` · ${arrival.missing} missing`
                : ""}
            </span>
          ) : null}
        </span>
      </div>
      <p className="mt-0.5 text-sm text-slate-600">
        {b.show_name}
        {b.hotel_name ? ` · ${b.hotel_name}` : ""}
      </p>
      <label className="mt-1.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
        Table
        <TableNumberInput bookingId={b.id} table={b.table_number} big />
      </label>
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-500">
        {variant === "office" ? (
          <span className="font-mono">{b.booking_ref}</span>
        ) : null}
        {b.supplier_ticket_number ? (
          <span>Ticket {b.supplier_ticket_number}</span>
        ) : null}
        {variant === "office" && b.supplier_name ? (
          <span>
            {b.supplier_name}
            {b.sales_channel ? ` (${b.sales_channel})` : ""}
          </span>
        ) : null}
        <span>
          {arrival.doorLabel}
          {payPhrase ? ` · ${payPhrase}` : ""}
        </span>
        <span className="font-medium text-slate-700">{owed}</span>
      </div>
      <BookingFlags
        dietaryRequired={b.dietary_required}
        dietaryNotes={b.dietary_notes}
        balanceDueLabel={shownDue != null ? money(shownDue, b.island) : null}
        comments={b.office_comments}
      />
      {variant === "office" && questions.length ? (
        <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-slate-500">
          {questions.map((q) => {
            const v = answers[q.id];
            const text =
              typeof v === "boolean"
                ? v
                  ? "Yes"
                  : "No"
                : v != null && String(v).trim()
                  ? String(v)
                  : null;
            return text ? (
              <span key={q.id}>
                {q.label}: {text}
              </span>
            ) : null;
          })}
        </div>
      ) : null}
      <div className="mt-2 flex flex-col gap-1.5 border-t border-black/5 pt-2">
        <ArrivalPaxForm
          key={`${b.id}:${arrival.arrived}`}
          bookingId={b.id}
          mark={arrival}
        />
        <NoShowDecisionForm
          bookingId={b.id}
          charge={
            b.no_show_charge === "write_off" || b.no_show_charge === "charge"
              ? b.no_show_charge
              : null
          }
          missing={arrival.missing ?? 0}
          booked={arrival.booked}
          invoiced={Boolean(b.invoice_id)}
          proofUrl={b.proofUrl ?? null}
          compact
          photo={false}
        />
        <TicketPhotoControl
          key={b.no_show_proof_path ?? "none"}
          bookingId={b.id}
          proofUrl={b.proofUrl ?? null}
          big
        />
        <div className="flex flex-wrap gap-1">
          <ListFlagButton
            bookingId={b.id}
            flag="cash"
            label="Cash"
            hide={Boolean(
              b.door_pay_method ||
              arrival.status === "absent" ||
              b.billing_mode === "invoice",
            )}
            big
          />
          <ListFlagButton
            bookingId={b.id}
            flag="card"
            label="On card"
            hide={Boolean(
              b.door_pay_method ||
              arrival.status === "absent" ||
              b.billing_mode === "invoice",
            )}
            tone="sky"
            big
          />
          <ListFlagButton
            bookingId={b.id}
            flag="cash"
            label="Undo cash"
            hide={b.door_pay_method !== "cash" || b.billing_mode === "deposit"}
            undo
            big
          />
          <ListFlagButton
            bookingId={b.id}
            flag="card"
            label="Undo card"
            hide={b.door_pay_method !== "card" || b.billing_mode === "deposit"}
            undo
            big
          />
        </div>
      </div>
    </div>
  );
}

function OfficeTable({
  date,
  island,
  showName,
  view,
  title,
  rows,
  questions,
  money,
  sortKeys,
  sortHref,
  nightTotals,
}: {
  nightTotals?: NightPaxTotals;
  date: string;
  island: string | null;
  showName: string | null;
  view: "office" | "meals";
  title: string;
  rows: BookingRow[];
  questions: Array<{ id: string; label: string }>;
  money: (n: number, island?: string | null) => string;
  sortKeys: string[];
  sortHref: (key: string) => string;
}) {
  const ids = rows.map((b) => b.id);
  return (
    <div className="rounded-2xl bg-white ring-1 ring-slate-200">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <h3 className="font-semibold">
          {title} · {date} · {rows.length}{" "}
          {rows.length === 1 ? "booking" : "bookings"}
        </h3>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <NightListPdfButton view={view} date={date} island={island} showName={showName} bookingIds={ids} label={view === "meals" ? "Print meals PDF" : "Print office list PDF"} />
        </div>
      </div>
      {view === "meals" ? (
        <div className="border-b px-4 py-3">
          <MealsSendForm date={date} island={island} showName={showName} bookingIds={ids} />
        </div>
      ) : null}
      {/* Phone: readable cards with the same door actions */}
      <div className="space-y-2 p-3 lg:hidden print:hidden">
        {rows.length ? (
          rows.map((b) => (
            <ListCard
              key={b.id}
              b={b}
              variant="office"
              questions={questions}
              money={money}
            />
          ))
        ) : (
          <p className="py-6 text-center text-sm text-slate-500">No rows</p>
        )}
      </div>
      {/* Laptop and print: the full sheet. Fixed layout with a floor on the name
          columns, so Supplier / Guest / Hotel never collapse to one letter; a
          narrow window scrolls sideways instead of hiding the names. */}
      <div className="hidden overflow-x-auto lg:block print:block print:overflow-visible">
        <table className="w-full min-w-[76rem] table-fixed text-left text-sm print:min-w-0">
          <colgroup>
            <col className="w-[7rem]" />
            <col />
            <col />
            <col className="w-[4.5rem] print:w-[3rem]" />
            <col className="w-[6.5rem]" />
            <col />
            <col className="w-[4.5rem]" />
            <col className="w-[7rem]" />
            <col className="w-[13rem]" />
            {questions.map((q) => (
              <col key={q.id} className="w-[6rem]" />
            ))}
            <col className="w-[6.5rem]" />
            <col className="w-[11rem] print:hidden" />
          </colgroup>
          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <SortCol
                label="Ref"
                k="ref"
                sortKeys={sortKeys}
                sortHref={sortHref}
              />
              <SortCol
                label="Supplier"
                k="supplier"
                sortKeys={sortKeys}
                sortHref={sortHref}
              />
              <SortCol
                label="Guest"
                k="name"
                sortKeys={sortKeys}
                sortHref={sortHref}
              />
              <SortCol
                label="Table"
                k="table"
                sortKeys={sortKeys}
                sortHref={sortHref}
              />
              <SortCol
                label="Show"
                k="show"
                sortKeys={sortKeys}
                sortHref={sortHref}
              />
              <SortCol
                label="Hotel"
                k="hotel"
                sortKeys={sortKeys}
                sortHref={sortHref}
              />
              <th className="px-3 py-2">Pax</th>
              <SortCol
                label="Ticket"
                k="ticket"
                sortKeys={sortKeys}
                sortHref={sortHref}
              />
              <SortCol
                label="Diet / flags"
                k="diet"
                sortKeys={sortKeys}
                sortHref={sortHref}
              />
              {questions.map((q) => (
                <th key={q.id} className="px-3 py-2">
                  {q.label}
                </th>
              ))}
              <th className="px-3 py-2">Door</th>
              <th className="px-3 py-2 print:hidden">Tick</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((b) => {
              const answers =
                b.custom_answers && typeof b.custom_answers === "object"
                  ? (b.custom_answers as Record<
                      string,
                      string | boolean | number
                    >)
                  : {};
              const pay = showOpsBookingPayView({
                billingMode: b.billing_mode,
                totalCost: b.total_cost,
                balanceRemaining: b.balance_remaining,
                nettTotal: b.nett_total,
                paymentStatus: b.payment_status,
                cancelledAt: b.cancelled_at,
              });
              const arrival = showOpsArrivalMark({
                adults: b.adults,
                children: b.children,
                infants: b.infants,
                arrivedPax: b.arrived_pax,
                arrivedAt: b.arrived_at,
                noShow: b.no_show,
              });
              const payPhrase = showOpsDoorPayPhrase(b.door_pay_method);
              return (
                <tr
                  key={b.id}
                  className={`border-t border-slate-100 ${arrival.status === "all_in" ? "bg-emerald-50/40" : ""} ${arrival.status === "partial" ? "bg-amber-50/70" : ""} ${arrival.status === "absent" ? "bg-slate-100 text-slate-500" : ""}`}
                >
                  <td className="px-3 py-1.5 font-mono text-xs">
                    {b.booking_ref}
                  </td>
                  <td className="px-3 py-1.5" title={[b.sales_channel, b.supplier_name].filter(Boolean).join(" · ") || undefined}>
                    <span className="block truncate">{b.supplier_name || "—"}</span>
                    {b.sales_channel ? (
                      <span className="block truncate text-[11px] text-slate-500">{b.sales_channel}</span>
                    ) : null}
                  </td>
                  <td className="truncate px-3 py-1.5">
                    <Link
                      href={`/dashboard/show-ops/bookings/${b.id}`}
                      className="font-medium hover:underline"
                      title={b.guest_name}
                    >
                      {b.guest_name}
                    </Link>
                  </td>
                  <td className="px-3 py-1.5">
                    <TableNumberInput bookingId={b.id} table={b.table_number} />
                    <span className="hidden font-bold print:inline">{b.table_number || ""}</span>
                  </td>
                  <td className="truncate px-3 py-1.5" title={b.show_name}>{b.show_name}</td>
                  <td className="truncate px-3 py-1.5" title={b.hotel_name || undefined}>{b.hotel_name || "—"}</td>
                  <td className="px-3 py-1.5 whitespace-nowrap">
                    {formatShowOpsPax(b.adults, b.children, b.infants)}
                    {arrival.status !== "pending" ? (
                      <span
                        className={`block text-[11px] font-semibold ${arrival.status === "partial" ? "text-amber-800" : arrival.status === "all_in" ? "text-emerald-800" : "text-rose-700"}`}
                      >
                        {arrival.shortLabel}
                        {arrival.status === "partial" && arrival.missing
                          ? ` · ${arrival.missing} missing`
                          : ""}
                      </span>
                    ) : null}
                  </td>
                  <td className="truncate px-3 py-1.5" title={b.supplier_ticket_number || undefined}>
                    {b.supplier_ticket_number || "—"}
                  </td>
                  <td className="px-3 py-1.5">
                    <FlagDots
                      dietaryRequired={b.dietary_required}
                      dietaryNotes={b.dietary_notes}
                      balanceDueLabel={
                        pay.outstandingAmount != null && pay.outstandingAmount !== 0
                          ? money(pay.outstandingAmount, b.island)
                          : null
                      }
                      comments={b.office_comments}
                      dietInline
                    />
                  </td>
                  {questions.map((q) => {
                    const v = answers[q.id];
                    const text =
                      typeof v === "boolean"
                        ? v
                          ? "Yes"
                          : "No"
                        : v != null && String(v).trim()
                          ? String(v)
                          : "—";
                    return (
                      <td key={q.id} className="px-3 py-1.5">
                        {text}
                      </td>
                    );
                  })}
                  <td className="px-3 py-1.5 text-xs">
                    {arrival.doorLabel}
                    {payPhrase ? ` · ${payPhrase}` : ""}
                    {pay.outstandingAmount == null || pay.outstandingAmount === 0 ? (
                      <span className="block text-[11px] text-slate-500">{pay.label}</span>
                    ) : null}
                  </td>
                  <td className="px-3 py-1.5 print:hidden">
                    <div className="flex flex-col gap-1">
                      <ArrivalPaxForm
                        key={`${b.id}:${arrival.arrived}`}
                        bookingId={b.id}
                        mark={arrival}
                      />
                      <NoShowDecisionForm
                        bookingId={b.id}
                        charge={
                          b.no_show_charge === "write_off" ||
                          b.no_show_charge === "charge"
                            ? b.no_show_charge
                            : null
                        }
                        missing={arrival.missing ?? 0}
                        booked={arrival.booked}
                        invoiced={Boolean(b.invoice_id)}
                        proofUrl={b.proofUrl ?? null}
                        compact
                        photo={false}
                      />
                      <TicketPhotoControl
                        key={b.no_show_proof_path ?? "none"}
                        bookingId={b.id}
                        proofUrl={b.proofUrl ?? null}
                      />
                      <div className="flex flex-wrap gap-1">
                        <ListFlagButton
                          bookingId={b.id}
                          flag="cash"
                          label="Cash"
                          hide={Boolean(
                            b.door_pay_method ||
                            arrival.status === "absent" ||
                            b.billing_mode === "invoice",
                          )}
                        />
                        <ListFlagButton
                          bookingId={b.id}
                          flag="card"
                          label="On card"
                          hide={Boolean(
                            b.door_pay_method ||
                            arrival.status === "absent" ||
                            b.billing_mode === "invoice",
                          )}
                          tone="sky"
                        />
                        <ListFlagButton
                          bookingId={b.id}
                          flag="cash"
                          label="Undo cash"
                          hide={b.door_pay_method !== "cash" || b.billing_mode === "deposit"}
                          undo
                        />
                        <ListFlagButton
                          bookingId={b.id}
                          flag="card"
                          label="Undo card"
                          hide={b.door_pay_method !== "card" || b.billing_mode === "deposit"}
                          undo
                        />
                      </div>
                    </div>
                  </td>
                </tr>
              );
            })}
            {!rows.length ? (
              <tr>
                <td
                  colSpan={11 + questions.length}
                  className="px-3 py-6 text-center text-slate-500"
                >
                  No rows
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {view === "meals" && nightTotals ? (
        <div className="border-t px-4 py-3 text-base font-bold text-black">
          {mealsTotalsLines(nightTotals).map((ln) => (
            <p key={ln}>{ln}</p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function DoorTable({
  date,
  island,
  showName,
  rows,
  money,
  sortKeys,
  sortHref,
}: {
  date: string;
  island: string | null;
  showName: string | null;
  rows: BookingRow[];
  money: (n: number, island?: string | null) => string;
  sortKeys: string[];
  sortHref: (key: string) => string;
}) {
  return (
    <div className="rounded-2xl bg-white ring-1 ring-slate-200">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <h3 className="font-semibold">
          Door · how many showed / paid cash / paid on card
        </h3>
        <div className="print:hidden">
          <NightListPdfButton view="door" date={date} island={island} showName={showName} bookingIds={rows.map((b) => b.id)} label="Print door list PDF" />
        </div>
      </div>
      <div className="space-y-2 p-3 lg:hidden print:hidden">
        {rows.length ? (
          rows.map((b) => (
            <ListCard
              key={b.id}
              b={b}
              variant="door"
              questions={[]}
              money={money}
            />
          ))
        ) : (
          <p className="py-6 text-center text-sm text-slate-500">No rows</p>
        )}
      </div>
      <div className="hidden overflow-x-auto lg:block print:block print:overflow-visible">
        <table className="w-full min-w-[62rem] table-fixed text-left text-sm print:min-w-0">
          <colgroup>
            <col />
            <col className="w-[4.5rem] print:w-[3rem]" />
            <col className="w-[8rem]" />
            <col className="w-[6rem]" />
            <col className="w-[8rem]" />
            <col className="w-[13rem]" />
            <col className="w-[7rem]" />
            <col className="w-[11rem] print:hidden" />
          </colgroup>
          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <SortCol
                label="Guest"
                k="name"
                sortKeys={sortKeys}
                sortHref={sortHref}
              />
              <SortCol
                label="Table"
                k="table"
                sortKeys={sortKeys}
                sortHref={sortHref}
              />
              <SortCol
                label="Show"
                k="show"
                sortKeys={sortKeys}
                sortHref={sortHref}
              />
              <th className="px-3 py-2">Pax</th>
              <SortCol
                label="Ticket"
                k="ticket"
                sortKeys={sortKeys}
                sortHref={sortHref}
              />
              <SortCol
                label="Diet / flags"
                k="diet"
                sortKeys={sortKeys}
                sortHref={sortHref}
              />
              <th className="px-3 py-2">Paid</th>
              <th className="px-3 py-2 print:hidden">Mark</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((b) => {
              const pay = showOpsBookingPayView({
                billingMode: b.billing_mode,
                totalCost: b.total_cost,
                balanceRemaining: b.balance_remaining,
                nettTotal: b.nett_total,
                paymentStatus: b.payment_status,
                cancelledAt: b.cancelled_at,
              });
              const doorDue = showOpsDoorDueAmount(b.billing_mode, pay);
              const arrival = showOpsArrivalMark({
                adults: b.adults,
                children: b.children,
                infants: b.infants,
                arrivedPax: b.arrived_pax,
                arrivedAt: b.arrived_at,
                noShow: b.no_show,
              });
              return (
                <tr
                  key={b.id}
                  className={`border-t border-slate-100 ${arrival.status === "all_in" ? "bg-emerald-50/50" : ""} ${arrival.status === "partial" ? "bg-amber-50/70" : ""} ${arrival.status === "absent" ? "opacity-50" : ""}`}
                >
                  <td className="truncate px-3 py-2 font-medium" title={b.guest_name}>{b.guest_name}</td>
                  <td className="px-3 py-2">
                    <TableNumberInput bookingId={b.id} table={b.table_number} />
                    <span className="hidden font-bold print:inline">{b.table_number || ""}</span>
                  </td>
                  <td className="truncate px-3 py-2" title={b.show_name}>{b.show_name}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {formatShowOpsPax(b.adults, b.children, b.infants)}
                    {arrival.status !== "pending" ? (
                      <span
                        className={`block text-[11px] font-semibold ${arrival.status === "partial" ? "text-amber-800" : arrival.status === "all_in" ? "text-emerald-800" : "text-rose-700"}`}
                      >
                        {arrival.shortLabel}
                        {arrival.status === "partial" && arrival.missing
                          ? ` · ${arrival.missing} missing`
                          : ""}
                      </span>
                    ) : null}
                  </td>
                  <td className="truncate px-3 py-2" title={b.supplier_ticket_number || undefined}>
                    {b.supplier_ticket_number || "—"}
                  </td>
                  <td className="px-3 py-2">
                    <FlagDots
                      dietaryRequired={b.dietary_required}
                      dietaryNotes={b.dietary_notes}
                      balanceDueLabel={doorDue != null ? money(doorDue, b.island) : null}
                      comments={b.office_comments}
                      dietInline
                    />
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-600">
                    {doorDue != null ? "" : pay.label}
                  </td>
                  <td className="px-3 py-2 print:hidden">
                    <div className="flex flex-col gap-1">
                      <ArrivalPaxForm
                        key={`${b.id}:${arrival.arrived}`}
                        bookingId={b.id}
                        mark={arrival}
                      />
                      <NoShowDecisionForm
                        bookingId={b.id}
                        charge={
                          b.no_show_charge === "write_off" ||
                          b.no_show_charge === "charge"
                            ? b.no_show_charge
                            : null
                        }
                        missing={arrival.missing ?? 0}
                        booked={arrival.booked}
                        invoiced={Boolean(b.invoice_id)}
                        proofUrl={b.proofUrl ?? null}
                        compact
                        photo={false}
                      />
                      <TicketPhotoControl
                        key={b.no_show_proof_path ?? "none"}
                        bookingId={b.id}
                        proofUrl={b.proofUrl ?? null}
                      />
                      <div className="flex flex-wrap gap-1">
                        <ListFlagButton
                          bookingId={b.id}
                          flag="cash"
                          label="Paid cash"
                          hide={Boolean(
                            b.door_pay_method ||
                            arrival.status === "absent" ||
                            b.billing_mode === "invoice",
                          )}
                        />
                        <ListFlagButton
                          bookingId={b.id}
                          flag="card"
                          label="Paid on card"
                          hide={Boolean(
                            b.door_pay_method ||
                            arrival.status === "absent" ||
                            b.billing_mode === "invoice",
                          )}
                          tone="sky"
                        />
                        <ListFlagButton
                          bookingId={b.id}
                          flag="cash"
                          label="Undo cash"
                          hide={b.door_pay_method !== "cash" || b.billing_mode === "deposit"}
                          undo
                        />
                        <ListFlagButton
                          bookingId={b.id}
                          flag="card"
                          label="Undo card"
                          hide={b.door_pay_method !== "card" || b.billing_mode === "deposit"}
                          undo
                        />
                      </div>
                    </div>
                  </td>
                </tr>
              );
            })}
            {!rows.length ? (
              <tr>
                <td
                  colSpan={8}
                  className="px-3 py-6 text-center text-slate-500"
                >
                  No rows
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
