"use client";

import { useMemo, useState } from "react";

import { saveNightMoniesAction } from "@/app/dashboard/show-ops/actions-night-monies";
import { SHOW_OPS_GHOST_BTN, SHOW_OPS_PRIMARY_BTN } from "@/components/show-ops/show-ops-page-header";
import { SubmitOnce } from "@/components/show-ops/submit-once";
import { formatShowOpsMoney } from "@/lib/show-ops/calc";
import {
  NIGHT_MONIES_HINTS,
  NIGHT_MONIES_LABELS,
  nightMoniesTotals,
  parseNightMoniesAmount,
  type NightMoniesField,
  type NightMoniesManual,
} from "@/lib/show-ops/night-monies";
import type { ShowOpsCurrency } from "@/lib/show-ops/types";

import { NightMoniesSummary } from "./night-monies-summary";

/** The five typed figures with the reconciliation worked out live as staff type. */
export function NightMoniesForm({
  date,
  island,
  currency,
  doorCash,
  doorCard,
  initial,
}: {
  date: string;
  island: string;
  currency: ShowOpsCurrency;
  doorCash: number;
  doorCard: number;
  initial: NightMoniesManual;
}) {
  const [raw, setRaw] = useState<Record<NightMoniesField, string>>(() => ({
    reception_cash: initial.reception_cash?.toFixed(2) ?? "",
    reception_card: initial.reception_card?.toFixed(2) ?? "",
    cash_paid_out: initial.cash_paid_out?.toFixed(2) ?? "",
    actual_cash: initial.actual_cash?.toFixed(2) ?? "",
    actual_card: initial.actual_card?.toFixed(2) ?? "",
  }));
  const parsed = useMemo(() => {
    const out = {} as NightMoniesManual;
    const bad: NightMoniesField[] = [];
    for (const [k, v] of Object.entries(raw) as Array<[NightMoniesField, string]>) {
      const p = parseNightMoniesAmount(v);
      if (p === "invalid") bad.push(k);
      out[k] = p === "invalid" ? null : p;
    }
    return { values: out, bad };
  }, [raw]);
  const totals = nightMoniesTotals({ cash: doorCash, card: doorCard }, parsed.values);
  const money = (n: number) => formatShowOpsMoney(n, currency);

  const field = (f: NightMoniesField, big = false) => (
    <label key={f} className="block">
      <span className="text-sm font-semibold text-slate-900">{NIGHT_MONIES_LABELS[f]}</span>
      <span className="mt-0.5 block text-xs text-slate-500">{NIGHT_MONIES_HINTS[f]}</span>
      <input
        name={f}
        inputMode="decimal"
        autoComplete="off"
        placeholder="0.00"
        value={raw[f]}
        onChange={(e) => setRaw((r) => ({ ...r, [f]: e.target.value }))}
        className={`mt-1.5 block w-full rounded-xl border-0 bg-white px-3 py-2.5 text-right font-semibold tabular-nums text-slate-900 ring-1 ${
          parsed.bad.includes(f) ? "ring-2 ring-rose-500" : "ring-slate-300"
        } ${big ? "text-xl" : "text-lg"}`}
      />
      {parsed.bad.includes(f) ? <span className="mt-1 block text-xs font-medium text-rose-700">Type an amount like 125.50</span> : null}
    </label>
  );

  return (
    <form action={saveNightMoniesAction} className="space-y-5">
      <input type="hidden" name="show_date" value={date} />
      <input type="hidden" name="island" value={island} />

      <section className="space-y-2">
        <SectionTitle n={2} title="Reception sales to reception close" tag="Type in" />
        <div className="grid gap-3 rounded-2xl bg-amber-50/70 p-4 ring-1 ring-amber-200 sm:grid-cols-2">
          {field("reception_cash")}
          {field("reception_card")}
        </div>
      </section>

      <section className="space-y-2">
        <SectionTitle n={3} title="Cash payments out from till" tag="Type in" />
        <div className="rounded-2xl bg-amber-50/70 p-4 ring-1 ring-amber-200">{field("cash_paid_out")}</div>
      </section>

      <section className="space-y-2">
        <SectionTitle n={4} title="Final reconciliation" tag="Auto + type in" />
        <div className="grid gap-3 rounded-2xl bg-amber-50/70 p-4 ring-1 ring-amber-200 sm:grid-cols-2">
          {field("actual_cash", true)}
          {field("actual_card", true)}
        </div>
        <NightMoniesSummary totals={totals} money={money} />
        <p className="text-xs text-slate-500">
          Expected cash = Door cash {money(doorCash)} + reception cash − cash paid out. Expected card = Door card {money(doorCard)} + reception card.
        </p>
      </section>

      <div className="sticky bottom-3 z-10 flex flex-wrap gap-2 rounded-2xl bg-white/95 p-3 shadow-lg ring-1 ring-slate-200 backdrop-blur">
        <SubmitOnce name="intent" value="save" className={`${SHOW_OPS_GHOST_BTN} min-h-[44px] flex-1`}>
          Save and finish later
        </SubmitOnce>
        <SubmitOnce name="intent" value="complete" className={`${SHOW_OPS_PRIMARY_BTN} min-h-[44px] flex-1`}>
          Complete and make PDF
        </SubmitOnce>
      </div>
    </form>
  );
}

export function SectionTitle({ n, title, tag }: { n: number; title: string; tag: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h3 className="text-base font-bold text-slate-900">
        {n}. {title}
      </h3>
      <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-amber-700">{tag}</span>
    </div>
  );
}
