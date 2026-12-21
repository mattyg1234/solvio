"use client";

import { useState } from "react";

type Night = { date: string; bus: boolean; resorts: string[] };

/**
 * Special (extra one-off) nights for a show, each with "Bus?" and which
 * pick-ups run that night (Joel, 21 Dec 2026: "add a special show, does it need
 * a bus, yes, if so which bus"). Writes the same run_dates field as before plus
 * extra_night_buses (date -> resorts, [] = no bus).
 */
export function SpecialNightsEditor({
  name,
  initialDates,
  initialBuses,
  resorts,
}: {
  /** Prefixed field name builder from the show form. */
  name: (field: string) => string;
  initialDates: string[];
  initialBuses: Record<string, string[]> | null | undefined;
  /** Resorts with a coach on the show's island (PDC never). */
  resorts: string[];
}) {
  const [nights, setNights] = useState<Night[]>(() =>
    initialDates.map((date) => {
      const saved = initialBuses?.[date];
      return Array.isArray(saved)
        ? { date, bus: saved.length > 0, resorts: saved }
        : { date, bus: true, resorts: [...resorts] };
    }),
  );

  const update = (i: number, patch: Partial<Night>) =>
    setNights((cur) => cur.map((n, j) => (j === i ? { ...n, ...patch } : n)));

  const dates = nights.map((n) => n.date).filter(Boolean);
  const buses: Record<string, string[]> = {};
  for (const n of nights) {
    // No coach on this show/island: save no bus choice, so nothing changes for it.
    if (!n.date || !resorts.length) continue;
    // Only resorts still on this island count; a ticked-but-gone resort is dropped.
    buses[n.date] = n.bus ? n.resorts.filter((r) => resorts.includes(r)) : [];
  }

  return (
    <div className="text-xs font-medium text-slate-600 sm:col-span-3">
      <p>Special nights</p>
      <input type="hidden" name={name("run_dates")} value={dates.join(", ")} />
      <input
        type="hidden"
        name={name("extra_night_buses")}
        value={JSON.stringify(buses)}
      />
      <div className="mt-2 space-y-2">
        {nights.map((n, i) => (
          <div
            key={i}
            className="flex flex-wrap items-center gap-3 rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-slate-200"
          >
            <input
              type="date"
              value={n.date}
              aria-label="Special night date"
              onChange={(e) => update(i, { date: e.target.value })}
              className="rounded-lg border px-2 py-1.5 text-sm"
            />
            {resorts.length ? (
              <>
                <label className="flex items-center gap-1.5">
                  Bus?
                  <select
                    value={n.bus ? "1" : "0"}
                    onChange={(e) => {
                      const bus = e.target.value === "1";
                      update(i, {
                        bus,
                        resorts:
                          bus && !n.resorts.length ? [...resorts] : n.resorts,
                      });
                    }}
                    className="rounded-lg border px-2 py-1.5 text-sm"
                  >
                    <option value="1">Yes</option>
                    <option value="0">No bus</option>
                  </select>
                </label>
                {n.bus ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <span>Which pick-ups:</span>
                    {resorts.map((r) => (
                      <label
                        key={r}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-white px-3 py-1.5 font-semibold text-slate-700 ring-1 ring-slate-200"
                      >
                        <input
                          type="checkbox"
                          checked={n.resorts.includes(r)}
                          onChange={(e) =>
                            update(i, {
                              resorts: e.target.checked
                                ? [...new Set([...n.resorts, r])]
                                : n.resorts.filter((x) => x !== r),
                            })
                          }
                        />
                        {r}
                      </label>
                    ))}
                  </span>
                ) : null}
              </>
            ) : (
              <span className="text-slate-500">No bus on this show</span>
            )}
            <button
              type="button"
              onClick={() => setNights((cur) => cur.filter((_, j) => j !== i))}
              className="ml-auto rounded-lg px-2 py-1 text-rose-700 hover:bg-rose-50"
            >
              Remove
            </button>
            {n.bus &&
            resorts.length > 0 &&
            !n.resorts.some((r) => resorts.includes(r)) ? (
              <p className="w-full text-amber-800">
                Tick at least one pick-up, or set Bus? to No bus.
              </p>
            ) : null}
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() =>
          setNights((cur) => [
            ...cur,
            { date: "", bus: true, resorts: [...resorts] },
          ])
        }
        className="mt-2 rounded-lg bg-white px-3 py-1.5 text-sm font-semibold text-[var(--show-ops-primary,#7c3aed)] ring-1 ring-slate-200"
      >
        + Add special night
      </button>
      <span className="mt-1 block text-[11px] font-normal text-slate-500">
        Nights the show runs on top of the regular days. Pick which pick-ups the
        coach does that night; only those show in the booking form and on the
        Bus board. Save the show after changes.
      </span>
    </div>
  );
}
