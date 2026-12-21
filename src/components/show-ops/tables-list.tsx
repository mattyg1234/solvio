"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { TableNumberInput } from "@/components/show-ops/table-number-input";
import { compareTableNumbers } from "@/lib/show-ops/table-number";

export type TablesListRow = {
  id: string;
  bookingRef: string;
  guestName: string;
  partner: string;
  showName: string;
  paxLabel: string;
  pax: number;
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
export function TablesList({
  rows,
  showShowName,
  roomKey,
}: {
  rows: TablesListRow[];
  showShowName: boolean;
  /** Where this device remembers how many tables the room has (per island). */
  roomKey: string;
}) {
  const [q, setQ] = useState("");
  // Live table per booking, so "taken / free" updates as soon as a table is saved.
  const [tables, setTables] = useState<Record<string, string | null>>(() =>
    Object.fromEntries(rows.map((r) => [r.id, r.table])),
  );
  // Matty, 21 Dec: "make sure we can see what's free". Tables 1..N in the room, N typed once
  // and remembered on this device.
  const [roomSize, setRoomSize] = useState(0);
  useEffect(() => {
    const saved = Number(window.localStorage.getItem(roomKey) || 0);
    if (saved > 0) setRoomSize(saved);
  }, [roomKey]);
  const taken = useMemo(() => {
    const m = new Map<string, { pax: number; names: string[] }>();
    for (const r of rows) {
      const t = tables[r.id];
      if (!t) continue;
      const cur = m.get(t) ?? { pax: 0, names: [] };
      cur.pax += r.pax;
      cur.names.push(r.guestName);
      m.set(t, cur);
    }
    return [...m.entries()].sort((a, b) => compareTableNumbers(a[0], b[0]));
  }, [rows, tables]);
  const takenSet = new Set(taken.map(([t]) => t.toLowerCase()));
  const free = roomSize > 0 ? Array.from({ length: roomSize }, (_, i) => String(i + 1)).filter((t) => !takenSet.has(t)) : [];
  const needle = q.trim().toLowerCase();
  const shown = needle
    ? rows.filter((r) => [r.guestName, r.bookingRef, r.partner, r.hotel, r.phone, tables[r.id] ?? ""].join(" ").toLowerCase().includes(needle))
    : rows;
  return (
    <div className="space-y-3">
      <section className="space-y-2 rounded-2xl bg-white p-4 ring-1 ring-slate-200" aria-label="Tables taken and free">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold uppercase tracking-wide text-slate-700">
            Taken tonight · {taken.length} {taken.length === 1 ? "table" : "tables"}
          </h3>
          <label className="flex items-center gap-2 text-sm text-slate-600">
            Tables in the room
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={300}
              value={roomSize || ""}
              placeholder="e.g. 60"
              onChange={(e) => {
                const n = Math.max(0, Math.min(300, Math.trunc(Number(e.target.value) || 0)));
                setRoomSize(n);
                if (n > 0) window.localStorage.setItem(roomKey, String(n));
                else window.localStorage.removeItem(roomKey);
              }}
              className="w-20 rounded-md border border-slate-300 px-2 py-1 text-center font-semibold"
            />
          </label>
        </div>
        {taken.length ? (
          <ul className="flex flex-wrap gap-1.5">
            {taken.map(([t, info]) => (
              <li
                key={t}
                title={info.names.join(", ")}
                className="rounded-lg bg-slate-900 px-2.5 py-1 text-sm font-bold tabular-nums text-white"
              >
                {t} <span className="font-medium text-slate-300">· {info.pax} pax</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-500">No tables given out yet.</p>
        )}
        {roomSize > 0 ? (
          <>
            <h3 className="pt-1 text-sm font-bold uppercase tracking-wide text-emerald-800">
              Free · {free.length} of {roomSize}
            </h3>
            {free.length ? (
              <ul className="flex flex-wrap gap-1.5">
                {free.map((t) => (
                  <li key={t} className="rounded-lg bg-emerald-50 px-2.5 py-1 text-sm font-bold tabular-nums text-emerald-900 ring-1 ring-emerald-300">
                    {t}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-500">Every table is taken.</p>
            )}
          </>
        ) : (
          <p className="text-sm text-slate-500">Type how many tables the room has to see which are free.</p>
        )}
      </section>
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
              <TableNumberInput
                bookingId={b.id}
                table={tables[b.id] ?? null}
                big
                refresh={false}
                onSaved={(id, t) => setTables((cur) => ({ ...cur, [id]: t }))}
                className="shrink-0"
              />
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
