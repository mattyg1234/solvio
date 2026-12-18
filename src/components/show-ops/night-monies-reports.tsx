import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";

import { formatShowOpsMoney } from "@/lib/show-ops/calc";
import { showOpsCurrencyFor } from "@/lib/show-ops/config";
import {
  NIGHT_MONIES_SELECT,
  nightMoniesDateLabel,
  nightMoniesHref,
  nightMoniesManualFrom,
  nightMoniesPdfHref,
  nightMoniesTimeLabel,
  nightMoniesTotals,
  type NightMoniesRow,
} from "@/lib/show-ops/night-monies";
import type { ShowOpsConfig } from "@/lib/show-ops/types";

/** Reports: every End of Night Monies Sheet in the chosen range, with its PDF. */
export async function NightMoniesReports({
  supabase,
  businessId,
  config,
  islands,
  start,
  end,
}: {
  supabase: SupabaseClient;
  businessId: string;
  config: ShowOpsConfig;
  islands: string[];
  start: string | null | undefined;
  end: string | null | undefined;
}) {
  if (!islands.length) return null;
  let q = supabase
    .from("show_night_monies")
    .select(NIGHT_MONIES_SELECT)
    .eq("business_id", businessId)
    .in("island", islands)
    .order("show_date", { ascending: false })
    .order("island")
    .limit(200);
  if (start) q = q.gte("show_date", start);
  if (end) q = q.lte("show_date", end);
  const { data, error } = await q;
  // Table not created yet: say nothing rather than break Reports.
  if (error) return null;
  const rows = (data ?? []) as NightMoniesRow[];

  return (
    <section className="space-y-2 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200/80 print:hidden">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold text-slate-900">End of night monies sheets</h3>
        <p className="text-xs text-slate-500">Completed at the Door · open the PDF to print or file</p>
      </div>
      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm tabular-nums">
            <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="py-1.5 pr-3">Night</th>
                <th className="py-1.5 pr-3">Island</th>
                <th className="py-1.5 pr-3">Completed by</th>
                <th className="py-1.5 pr-3 text-right">Expected</th>
                <th className="py-1.5 pr-3 text-right">Actual</th>
                <th className="py-1.5 pr-3 text-right">Difference</th>
                <th className="py-1.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => {
                const money = (n: number) => formatShowOpsMoney(n, showOpsCurrencyFor(config, r.island));
                const done = r.status === "completed" && r.door_snapshot;
                const t = done ? nightMoniesTotals(r.door_snapshot!, nightMoniesManualFrom(r)) : null;
                const diff = t?.diff_total ?? null;
                return (
                  <tr key={r.id}>
                    <td className="py-2 pr-3 font-medium text-slate-900">{nightMoniesDateLabel(r.show_date)}</td>
                    <td className="py-2 pr-3">{r.island}</td>
                    <td className="py-2 pr-3">
                      {done ? (
                        `${r.completed_by_name ?? ""} · ${nightMoniesTimeLabel(r.completed_at).slice(11)}`
                      ) : (
                        <span className="font-semibold text-amber-700">Not completed</span>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-right">{t ? money(t.expected_total) : "—"}</td>
                    <td className="py-2 pr-3 text-right">{t?.actual_total != null ? money(t.actual_total) : "—"}</td>
                    <td className={`py-2 pr-3 text-right font-semibold ${diff == null ? "" : diff < 0 ? "text-rose-700" : diff > 0 ? "text-emerald-700" : ""}`}>
                      {diff == null ? "—" : diff > 0 ? `+${money(diff)}` : money(diff)}
                    </td>
                    <td className="py-2 text-right whitespace-nowrap">
                      <Link href={nightMoniesHref(r.show_date, r.island)} className="mr-3 text-slate-600 underline">
                        Open
                      </Link>
                      <a href={nightMoniesPdfHref(r.show_date, r.island)} target="_blank" rel="noreferrer" className="font-semibold underline">
                        PDF
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-slate-500">No monies sheets in this range yet.</p>
      )}
    </section>
  );
}
