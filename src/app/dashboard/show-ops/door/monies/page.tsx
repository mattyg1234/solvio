import Link from "next/link";

import { reopenNightMoniesAction } from "@/app/dashboard/show-ops/actions-night-monies";
import { NightMoniesForm, SectionTitle } from "@/components/show-ops/night-monies-form";
import { NightMoniesSummary } from "@/components/show-ops/night-monies-summary";
import { SHOW_OPS_GHOST_BTN, SHOW_OPS_PRIMARY_BTN, ShowOpsPageHeader, ShowOpsPill } from "@/components/show-ops/show-ops-page-header";
import { SubmitOnce } from "@/components/show-ops/submit-once";
import { getShowOpsRenderContext } from "@/lib/show-ops/access";
import { redirect } from "next/navigation";
import { formatShowOpsMoney } from "@/lib/show-ops/calc";
import { showOpsCurrencyFor } from "@/lib/show-ops/config";
import { isoDateInTimeZone } from "@/lib/show-ops/digest";
import { canSeeShowOpsPage, SHOW_OPS_SIDEBAR_LINKS, showOpsAllowedPages } from "@/lib/show-ops/nav";
import {
  loadNightMoniesDoor,
  NIGHT_MONIES_FIELDS,
  NIGHT_MONIES_LABELS,
  NIGHT_MONIES_SELECT,
  nightMoniesDateLabel,
  nightMoniesDoorCanOpen,
  nightMoniesHref,
  nightMoniesManualFrom,
  nightMoniesPdfHref,
  nightMoniesTimeLabel,
  nightMoniesTotals,
  type NightMoniesDoor,
  type NightMoniesRow,
} from "@/lib/show-ops/night-monies";

export default async function NightMoniesPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; island?: string; message?: string; error?: string }>;
}) {
  const sp = await searchParams;
  // Door staff fill it in; people with Monies sheets access read and correct any night.
  const ctx = await getShowOpsRenderContext();
  if (!ctx.business.show_ops_enabled) redirect("/dashboard/show-ops/setup");
  const canDoor = canSeeShowOpsPage(ctx.role, ctx.allowedPages, "door");
  const canMonies = canSeeShowOpsPage(ctx.role, ctx.allowedPages, "monies");
  if (!canDoor && !canMonies) {
    const fallback = showOpsAllowedPages(ctx.role, ctx.allowedPages)[0];
    redirect(SHOW_OPS_SIDEBAR_LINKS.find((l) => l.key === fallback)?.href ?? "/dashboard");
  }
  const today = isoDateInTimeZone(new Date(), "Atlantic/Canary");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? "") ? sp.date! : today;
  const islands = ctx.config.islands.filter((name) => ctx.allowedIslands === null || ctx.allowedIslands.includes(name));
  const island = sp.island && islands.includes(sp.island) ? sp.island : islands.length === 1 ? islands[0] : "";
  const doorHref = `/dashboard/show-ops/door?date=${encodeURIComponent(date)}${island ? `&island=${encodeURIComponent(island)}` : ""}`;

  const header = (
    <ShowOpsPageHeader
      eyebrow="Door staff · last step"
      title="End of Night Monies Sheet"
      subtitle={`${nightMoniesDateLabel(date)}${island ? ` · ${island}` : ""} · Door payments fill in on their own; type the five figures, then Complete to make the PDF for the office.`}
      actions={
        <Link href={canDoor ? doorHref : "/dashboard/show-ops/monies"} className={SHOW_OPS_GHOST_BTN}>
          {canDoor ? "Back to Door" : "All monies sheets"}
        </Link>
      }
    />
  );

  if (!canMonies && !nightMoniesDoorCanOpen(date, today)) {
    return (
      <div className="space-y-4">
        {header}
        <p className="rounded-2xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          Door staff can open tonight&apos;s and last night&apos;s sheet. Older sheets are kept for the people Joel has given Monies sheets access.
        </p>
      </div>
    );
  }

  if (!island) {
    return (
      <div className="space-y-4">
        {header}
        <p className="text-sm font-semibold text-slate-900">Which island is this sheet for?</p>
        <div className="flex flex-wrap gap-2">
          {islands.map((name) => (
            <ShowOpsPill key={name} href={nightMoniesHref(date, name)} on={false}>
              {name}
            </ShowOpsPill>
          ))}
        </div>
      </div>
    );
  }

  const currency = showOpsCurrencyFor(ctx.config, island);
  const money = (n: number) => formatShowOpsMoney(n, currency);

  const { data, error: rowError } = await ctx.supabase
    .from("show_night_monies")
    .select(NIGHT_MONIES_SELECT)
    .eq("business_id", ctx.business.id)
    .eq("show_date", date)
    .eq("island", island)
    .maybeSingle();
  const row = (rowError ? null : data) as NightMoniesRow | null;
  const notSetUp = Boolean(rowError && /show_night_monies/.test(rowError.message));
  const completed = row?.status === "completed" && row.door_snapshot ? row : null;

  let door: NightMoniesDoor;
  let waiting = 0;
  let doorError: string | null = null;
  if (completed) {
    door = completed.door_snapshot!;
  } else {
    const live = await loadNightMoniesDoor(ctx.supabase, ctx.business.id, date, island);
    door = live.door;
    waiting = live.waiting;
    doorError = live.error;
  }
  const manual = nightMoniesManualFrom(row);
  const canReopen = canMonies;

  const notice =
    sp.message === "saved"
      ? "Saved. Come back to it from the Door any time tonight."
      : sp.message === "completed"
        ? "Completed. Print the PDF below for the office; a copy is saved under Reports."
        : sp.message === "reopened"
          ? "Reopened for a correction. The old figures are kept in the history below."
          : null;

  return (
    <div className="space-y-5 pb-6">
      {header}

      {notice ? <p className="rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">{notice}</p> : null}
      {sp.error ? <p className="rounded-2xl bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900">{sp.error}</p> : null}
      {notSetUp ? (
        <p className="rounded-2xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          The monies sheet is not set up in the database yet, so nothing can be saved. Run the new migration first.
        </p>
      ) : null}
      {!completed && waiting > 0 ? (
        <p className="rounded-2xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          {waiting} booking{waiting === 1 ? " is" : "s are"} still waiting at the Door. You can fill this in now, but finish check-in and no-shows before you Complete.
        </p>
      ) : null}

      <div className="grid gap-3 rounded-2xl bg-slate-100 p-4 ring-1 ring-slate-200 sm:grid-cols-3">
        <HeadCell label="Island" value={island} />
        <HeadCell label="Show day & date" value={nightMoniesDateLabel(date)} />
        <HeadCell
          label="Completed by / time"
          value={completed ? `${completed.completed_by_name ?? ""} · ${nightMoniesTimeLabel(completed.completed_at)}` : "Not completed yet"}
        />
      </div>

      <section className="space-y-2">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-base font-bold text-slate-900">1. Door check-in payments</h3>
          <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-emerald-700">Auto</span>
        </div>
        {doorError ? (
          <p className="rounded-2xl bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900">Door payments could not be loaded: {doorError}</p>
        ) : (
          <div className="overflow-x-auto rounded-2xl ring-1 ring-slate-200">
            <table className="w-full min-w-[520px] text-sm tabular-nums">
              <thead className="bg-slate-800 text-white">
                <tr>
                  <th className="px-3 py-2 text-white text-left font-semibold">Guest name</th>
                  <th className="px-3 py-2 text-white text-left font-semibold">Booking ref</th>
                  <th className="px-3 py-2 text-white text-right font-semibold">Balance due</th>
                  <th className="px-3 py-2 text-white text-right font-semibold">Card paid</th>
                  <th className="px-3 py-2 text-white text-right font-semibold">Cash paid</th>
                </tr>
              </thead>
              <tbody>
                {door.lines.length ? (
                  door.lines.map((l, i) => (
                    <tr key={l.booking_id} className={i % 2 === 0 ? "bg-slate-50" : "bg-white"}>
                      <td className="px-3 py-2">
                        <Link href={`/dashboard/show-ops/bookings/${l.booking_id}`} className="font-medium text-slate-900">
                          {l.guest_name}
                        </Link>
                        {l.not_collected ? (
                          <span className="ml-2 rounded bg-rose-100 px-1.5 py-0.5 text-[11px] font-semibold text-rose-800">In, not paid</span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-slate-600">{l.booking_ref}</td>
                      <td className={`px-3 py-2 text-right ${l.not_collected ? "font-semibold text-rose-700" : ""}`}>{money(l.balance_due)}</td>
                      <td className="px-3 py-2 text-right">{money(l.card)}</td>
                      <td className="px-3 py-2 text-right">{money(l.cash)}</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={5} className="px-3 py-3 text-slate-500">
                      No payments taken at the Door for this night yet.
                    </td>
                  </tr>
                )}
                <tr className="bg-slate-200 font-bold">
                  <td className="px-3 py-2" colSpan={2}>
                    Door totals
                  </td>
                  <td className="px-3 py-2 text-right">{money(door.balance_due)}</td>
                  <td className="px-3 py-2 text-right">{money(door.card)}</td>
                  <td className="px-3 py-2 text-right">{money(door.cash)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-slate-500">
          Every Paid cash / Paid on card tap at the Door for this night. Prepaid guests with nothing taken at the Door are left off.
          {door.not_collected > 0 ? ` ${money(door.not_collected)} is owed by guests marked in with no payment taken (red).` : ""}
        </p>
      </section>

      {completed ? (
        <>
          <section className="space-y-2">
            <SectionTitle n={2} title="Reception sales to reception close" tag="Typed in" />
            <Figures items={[["Cash sales", manual.reception_cash], ["Card sales", manual.reception_card]]} money={money} />
          </section>
          <section className="space-y-2">
            <SectionTitle n={3} title="Cash payments out from till" tag="Typed in" />
            <Figures items={[["Total cash paid out", manual.cash_paid_out]]} money={money} />
          </section>
          <section className="space-y-2">
            <SectionTitle n={4} title="Final reconciliation" tag="Auto + typed in" />
            <NightMoniesSummary totals={nightMoniesTotals(door, manual)} money={money} />
          </section>
          <div className="flex flex-wrap gap-2">
            <a href={nightMoniesPdfHref(date, island)} target="_blank" rel="noreferrer" className={`${SHOW_OPS_PRIMARY_BTN} min-h-[44px]`}>
              Open PDF to print
            </a>
            {canReopen ? (
              <form action={reopenNightMoniesAction}>
                <input type="hidden" name="show_date" value={date} />
                <input type="hidden" name="island" value={island} />
                <SubmitOnce className={`${SHOW_OPS_GHOST_BTN} min-h-[44px]`}>Reopen to correct</SubmitOnce>
              </form>
            ) : null}
          </div>
        </>
      ) : notSetUp || !canDoor ? null : (
        <>
          <NightMoniesForm date={date} island={island} currency={currency} doorCash={door.cash} doorCard={door.card} initial={manual} />
          <a href={nightMoniesPdfHref(date, island)} target="_blank" rel="noreferrer" className="text-sm font-medium text-slate-600 underline">
            Preview the PDF (marked draft)
          </a>
        </>
      )}

      {row?.history?.length ? (
        <details className="rounded-2xl bg-white p-4 text-sm ring-1 ring-slate-200">
          <summary className="cursor-pointer font-semibold text-slate-900">History ({row.history.length})</summary>
          <ul className="mt-2 space-y-1 text-slate-600">
            {[...row.history].reverse().map((h, i) => (
              <li key={i}>
                <span className="font-medium text-slate-900">{nightMoniesTimeLabel(h.at)}</span> · {h.by} · {h.action}
                {h.values
                  ? ` · ${NIGHT_MONIES_FIELDS.map((f) => `${NIGHT_MONIES_LABELS[f]} ${h.values?.[f] == null ? "—" : money(Number(h.values[f]))}`).join(", ")}`
                  : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function HeadCell({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-slate-500">{label}</p>
      <p className="mt-1 text-base font-bold text-slate-900">{value}</p>
    </div>
  );
}

function Figures({ items, money }: { items: Array<[string, number | null]>; money: (n: number) => string }) {
  return (
    <div className="grid gap-3 rounded-2xl bg-amber-50/70 p-4 ring-1 ring-amber-200 sm:grid-cols-2">
      {items.map(([label, n]) => (
        <div key={label} className="flex items-baseline justify-between gap-3">
          <span className="text-sm font-semibold text-slate-700">{label}</span>
          <span className="text-xl font-bold tabular-nums text-slate-900">{n === null ? "—" : money(n)}</span>
        </div>
      ))}
    </div>
  );
}
