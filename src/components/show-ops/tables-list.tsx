"use client";

import Link from "next/link";
import { useState } from "react";

import { TableNumberInput } from "@/components/show-ops/table-number-input";

export type TablesListRow = {
  id: string;
  bookingRef: string;
  guestName: string;
  partner: string;
  showName: string;
  paxLabel: string;
  diet: string;
  comments: string;
  phone: string;
  hotel: string;
  table: string | null;
};

/**
 * The night's bookings for the table plan, with a name search (Matty, 21 Dec).
 * The order stays put while tables are typed (no refresh per save), so a row
 * never jumps away under Luke's finger; reload to re-sort.
 */
export function TablesList({ rows, showShowName }: { rows: TablesListRow[]; showShowName: boolean }) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = needle
    ? rows.filter((r) => [r.guestName, r.bookingRef, r.partner, r.hotel, r.phone, r.table ?? ""].join(" ").toLowerCase().includes(needle))
    : rows;
  return (
    <div className="space-y-3">
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search names, ref or partner…"
        aria-label="Search bookings"
        className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base"
      />
      {shown.length ? (
        <ul className="divide-y divide-slate-100 rounded-2xl bg-white ring-1 ring-slate-200">
          {shown.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1">
                <Link href={`/dashboard/show-ops/bookings/${b.id}`} className="block truncate text-base font-semibold text-slate-900 hover:underline">
                  {b.guestName}
                </Link>
                <p className="truncate text-sm text-slate-500">
                  {[b.partner, b.bookingRef, showShowName ? b.showName : ""].filter(Boolean).join(" · ")}
                </p>
                {b.hotel || b.phone ? (
                  <p className="truncate text-sm text-slate-600">
                    {b.hotel}
                    {b.hotel && b.phone ? " · " : ""}
                    {b.phone ? (
                      <a href={`tel:${b.phone.replace(/[^\d+]/g, "")}`} className="underline">
                        {b.phone}
                      </a>
                    ) : null}
                  </p>
                ) : null}
                {b.diet || b.comments ? (
                  <p className="mt-1 flex flex-wrap gap-1.5 text-xs">
                    {b.diet ? <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-950">Diet: {b.diet}</span> : null}
                    {b.comments ? <span className="rounded bg-violet-100 px-1.5 py-0.5 font-medium text-violet-950">{b.comments}</span> : null}
                  </p>
                ) : null}
              </div>
              <span className="w-24 shrink-0 text-right text-sm font-semibold tabular-nums text-slate-700">{b.paxLabel}</span>
              <TableNumberInput bookingId={b.id} table={b.table} big refresh={false} className="shrink-0" />
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-2xl bg-white px-4 py-3 text-sm text-slate-500 ring-1 ring-slate-200">
          {needle ? `Nobody matches "${q.trim()}".` : "No bookings on this night."}
        </p>
      )}
    </div>
  );
}
