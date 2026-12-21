import Link from "next/link";

import { DateIslandFilter } from "@/components/show-ops/date-island-filter";
import { SHOW_OPS_GHOST_BTN, ShowOpsPageHeader } from "@/components/show-ops/show-ops-page-header";
import { TablesList } from "@/components/show-ops/tables-list";
import { requireShowOpsPage } from "@/lib/show-ops/access";
import { formatShowOpsPax, showOpsDayName, surnameKey } from "@/lib/show-ops/calc";
import { isoDateInTimeZone } from "@/lib/show-ops/digest";
import { compareTableNumbers } from "@/lib/show-ops/table-number";

type TableRow = {
  id: string;
  island: string | null;
  booking_ref: string;
  guest_name: string;
  show_name: string;
  supplier_name: string | null;
  guest_mobile: string | null;
  hotel_name: string | null;
  adults: number;
  children: number;
  infants: number;
  dietary_required: boolean | null;
  dietary_notes: string | null;
  office_comments: string | null;
  table_number: string | null;
};

/**
 * Richard/Matty, 21 Dec: the table plan page. After the night's plan is drawn up,
 * reception goes down every booking and types its table (blank = Unallocated).
 * Enter saves and jumps to the next booking. The Door card and the QR scan then
 * show "Table 24".
 */
export default async function ShowOpsDoorTablesPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; island?: string; show?: string; sort?: string }>;
}) {
  const sp = await searchParams;
  const ctx = await requireShowOpsPage("door");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? "") ? sp.date! : isoDateInTimeZone(new Date(), "Atlantic/Canary");
  const island = sp.island || "";
  const showFilter = sp.show || "";
  // Matty, 21 Dec: Unallocated first, then lowest table to highest.
  const sort = sp.sort === "name" || sp.sort === "partner" ? sp.sort : "table";
  const day = showOpsDayName(date);

  let query = ctx.supabase
    .from("show_bookings")
    .select(
      "id,island,booking_ref,guest_name,show_name,supplier_name,guest_mobile,hotel_name,adults,children,infants,dietary_required,dietary_notes,office_comments,table_number",
    )
    .eq("business_id", ctx.business.id)
    .eq("show_date", date)
    .is("cancelled_at", null);
  if (island) query = query.eq("island", island);
  const [{ data, error }, { data: savedShows }] = await Promise.all([
    query.order("id").range(0, 1999),
    ctx.supabase.from("show_products").select("name").eq("business_id", ctx.business.id).eq("active", true).order("name"),
  ]);

  const rows = ((data ?? []) as TableRow[])
    .filter((b) => !showFilter || b.show_name === showFilter)
    .sort((a, b) => {
      const byName = surnameKey(a.guest_name).localeCompare(surnameKey(b.guest_name));
      if (sort === "table") {
        // Matty, 21 Dec: Unallocated first (still to place), then tables lowest to highest.
        if (!a.table_number !== !b.table_number) return a.table_number ? 1 : -1;
        return compareTableNumbers(a.table_number, b.table_number) || byName;
      }
      if (sort === "partner")
        return (a.supplier_name || "").localeCompare(b.supplier_name || "", undefined, { sensitivity: "base" }) || byName;
      return byName;
    });
  const showNames = [...new Set([...(savedShows ?? []).map((p) => p.name), ...rows.map((b) => b.show_name), showFilter].filter(Boolean))].sort();
  const pax = (b: TableRow) => b.adults + b.children + b.infants;
  const allocated = rows.filter((b) => b.table_number);
  const href = (patch: Record<string, string>) => {
    const qs = new URLSearchParams({ date });
    if (island) qs.set("island", island);
    if (showFilter) qs.set("show", showFilter);
    if (sort !== "table") qs.set("sort", sort);
    for (const [k, v] of Object.entries(patch)) {
      if (v) qs.set(k, v);
      else qs.delete(k);
    }
    return `/dashboard/show-ops/door/tables?${qs.toString()}`;
  };
  const doorHref = `/dashboard/show-ops/door?date=${encodeURIComponent(date)}${island ? `&island=${encodeURIComponent(island)}` : ""}`;

  return (
    <div className="space-y-4">
      <ShowOpsPageHeader
        eyebrow="Door staff · table plan"
        title="Tables"
        subtitle={`${day ? `${day} · ` : ""}${date} · Unallocated bookings are at the top; type each one's table from tonight's plan. Enter saves and jumps to the next one. Leave blank = Unallocated, sits anywhere.`}
        actions={
          <Link href={doorHref} className={`${SHOW_OPS_GHOST_BTN} min-h-[44px]`}>
            Back to Door
          </Link>
        }
      />

      <DateIslandFilter
        key={`${date}:${island}:${showFilter}`}
        extra={sort !== "table" ? { sort } : {}}
        basePath="/dashboard/show-ops/door/tables"
        date={date}
        island={island}
        islands={ctx.config.islands}
        showName={showFilter}
        showNames={showNames}
        includeShow
        touch
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-slate-600">
          {rows.length} bookings · {rows.reduce((n, b) => n + pax(b), 0)} people
          <span className="text-slate-400">
            {" "}
            · {allocated.length} with a table ({allocated.reduce((n, b) => n + pax(b), 0)} people), {rows.length - allocated.length} unallocated
          </span>
        </p>
        <nav aria-label="Sort" className="flex flex-wrap gap-2">
          {(
            [
              ["table", "Table"],
              ["name", "Surname"],
              ["partner", "Partner"],
            ] as const
          ).map(([key, label]) => (
            <Link
              key={key}
              href={href({ sort: key === "table" ? "" : key })}
              aria-current={sort === key ? "true" : undefined}
              className={`inline-flex min-h-[40px] items-center rounded-full px-4 text-sm font-semibold ring-1 ${
                sort === key ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-700 ring-slate-300"
              }`}
            >
              {label}
            </Link>
          ))}
        </nav>
      </div>

      {error ? (
        <p className="rounded-2xl bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900">
          The bookings could not be loaded: {error.message}
        </p>
      ) : (
        <TablesList
          island={island}
          // Joel/Matty, 21 Dec: MHT tables are even numbers up to about 40 (Tipsi has 2-30 even + Outside Terrace).
          initialRoomSpec={ctx.config.room_tables?.[island || "all"] ?? ctx.config.room_tables?.all ?? "2-40 even, Terrace"}
          showShowName={!showFilter}
          rows={rows.map((b) => ({
            id: b.id,
            bookingRef: b.booking_ref,
            guestName: b.guest_name,
            partner: b.supplier_name || "No partner",
            showName: b.show_name,
            paxLabel: formatShowOpsPax(b.adults, b.children, b.infants),
            pax: pax(b),
            diet: b.dietary_required ? (b.dietary_notes ?? "").trim().replace(/^(yes|y|si|sí|true)$/i, "") || "Special meal" : "",
            comments: b.office_comments?.trim() || "",
            phone: b.guest_mobile?.trim() || "",
            hotel: b.hotel_name?.trim() || "",
            table: b.table_number,
          }))}
        />
      )}
    </div>
  );
}
