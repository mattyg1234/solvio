"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { setBookingTableAction } from "@/app/dashboard/show-ops/actions";
import { cn } from "@/lib/utils";

/**
 * Richard, 21 Dec: once the night's table plan is done, reception goes down the list
 * and types a table next to the bookings that need one (Smith 22, the vegetarian 16).
 * Saves on Enter or when you tab/click away; blank = unallocated. Enter jumps to the
 * next table box so a whole list can be done from the keyboard.
 */
export function TableNumberInput({
  bookingId,
  table,
  big = false,
  refresh = true,
  onSaved,
  className,
}: {
  bookingId: string;
  table: string | null;
  /** Door/phone: 44px tall. */
  big?: boolean;
  /** Re-render the page after a save. The Tables page turns this off so rows don't jump. */
  refresh?: boolean;
  /** Told each booking whose table changed (null = Unallocated), e.g. for a "what's free" panel. */
  onSaved?: (bookingId: string, table: string | null) => void;
  className?: string;
}) {
  const router = useRouter();
  const [value, setValue] = useState(table ?? "");
  const [saved, setSaved] = useState(table ?? "");
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  // Matty, 21 Dec: a table someone else already has isn't saved over; staff pick another or share it.
  const [clash, setClash] = useState<string | null>(null);
  // Guests just moved off this table, now Unallocated: offer them a new table straight away.
  const [moved, setMoved] = useState<Array<{ id: string; name: string; pax: number }>>([]);
  const [, startTransition] = useTransition();
  const ref = useRef<HTMLInputElement>(null);

  // A refresh from elsewhere (another phone, the booking page) wins unless this box is being typed in.
  useEffect(() => {
    if (document.activeElement === ref.current) return;
    setValue(table ?? "");
    setSaved(table ?? "");
  }, [table]);

  // Joel, 1 Jan 2027: lots of MHT tables are shared, so a table someone already has is
  // saved straight away ("share") and the box just says who else is on it.
  const [sharedWith, setSharedWith] = useState<string | null>(null);

  function save(mode: "check" | "move" | "share" = "share") {
    const next = value.trim();
    if (next === saved.trim()) return;
    if (clash && mode === "check") return; // waiting on the pop-up's choice
    setStatus("saving");
    setError(null);
    startTransition(async () => {
      try {
        const res = await setBookingTableAction(bookingId, next, mode);
        if (!res.ok) {
          setStatus("error");
          if (res.takenBy) setClash(res.message);
          else setError(res.message);
          return;
        }
        setClash(null);
        setSharedWith(res.sharedWith ?? null);
        if (res.moved?.length) setMoved(res.moved);
        setValue(res.table ?? "");
        setSaved(res.table ?? "");
        setStatus("saved");
        onSaved?.(bookingId, res.table);
        for (const m of res.moved ?? []) onSaved?.(m.id, null);
        if (refresh) router.refresh();
      } catch {
        setStatus("error");
        setError("Not saved. Check the connection and try again.");
      }
    });
  }

  function focusNext() {
    const all = Array.from(document.querySelectorAll<HTMLInputElement>("input[data-table-input]")).filter(
      (el) => el.offsetParent !== null,
    );
    const i = all.indexOf(ref.current!);
    const next = all[i + 1];
    if (next) {
      next.focus();
      next.select();
    } else ref.current?.blur();
  }

  return (
    <span className={cn("inline-flex flex-col print:hidden", className)}>
      <span className={cn("inline-flex gap-1", big ? "items-center" : "flex-col items-start")}>
        <input
          ref={ref}
          data-table-input
          type="text"
          inputMode="numeric"
          enterKeyHint="next"
          autoComplete="off"
          maxLength={20}
          aria-label="Table number"
          placeholder={big ? "Unallocated" : "–"}
          title={big ? undefined : "Table number (blank = unallocated)"}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setClash(null);
            if (status !== "saving") setStatus("idle");
          }}
          onBlur={() => save()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              focusNext();
            } else if (e.key === "Escape") {
              // Put back what was saved; blurring here would save the old typed value.
              setValue(saved);
              setClash(null);
              setStatus("idle");
            }
          }}
          className={cn(
            "rounded-md border text-center font-bold tabular-nums",
            big ? "min-h-[48px] w-36 px-2 text-2xl font-black placeholder:text-base placeholder:font-semibold" : "w-14 px-1 py-1 text-sm",
            status === "error" ? "border-rose-400 bg-rose-50" : value.trim() ? "border-slate-400 bg-white" : "border-slate-200 bg-slate-50",
          )}
        />
        {value.trim() !== saved.trim() && status !== "saving" && !clash ? (
          <button
            type="button"
            // Keep focus so the box's blur doesn't save twice; the click saves.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => save()}
            className={cn(
              "rounded-md bg-emerald-700 font-semibold text-white",
              big ? "min-h-[44px] px-4 text-sm" : "px-2 py-1 text-xs",
            )}
          >
            Save
          </button>
        ) : null}
        <span
          aria-live="polite"
          className={cn("w-3 text-[11px] font-bold", status === "error" ? "text-rose-500" : "text-emerald-500")}
          title={error ?? undefined}
        >
          {status === "saving" ? "…" : status === "saved" ? "✓" : status === "error" ? "!" : ""}
        </span>
      </span>
      {error ? <span className="mt-0.5 max-w-[10rem] text-[11px] text-rose-700">{error}</span> : null}
      {sharedWith && value.trim() === saved.trim() ? (
        <span className="mt-0.5 max-w-[16rem] text-[11px] font-medium text-slate-600">Shared with {sharedWith}</span>
      ) : null}
      {clash ? (
        <span role="alert" className="mt-1 flex max-w-[16rem] flex-col gap-1 rounded-lg bg-rose-50 p-2 text-xs font-medium text-rose-900 ring-1 ring-rose-200">
          {clash} Take the table and give them a new one?
          <span className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => {
                setClash(null);
                setValue(saved);
                setStatus("idle");
                ref.current?.focus();
                ref.current?.select();
              }}
              className={cn("rounded-md bg-slate-900 font-semibold text-white", big ? "min-h-[40px] px-3" : "px-2 py-1")}
            >
              Pick another
            </button>
            <button
              type="button"
              onClick={() => save("move")}
              className={cn("rounded-md bg-rose-700 font-semibold text-white", big ? "min-h-[40px] px-3" : "px-2 py-1")}
            >
              Take it, move them
            </button>
            <button
              type="button"
              onClick={() => save("share")}
              className={cn("rounded-md bg-white font-semibold text-slate-800 ring-1 ring-slate-300", big ? "min-h-[40px] px-3" : "px-2 py-1")}
            >
              Share the table
            </button>
          </span>
        </span>
      ) : null}
      {moved.length ? (
        <span role="dialog" aria-label="Give a new table" className="mt-1 flex max-w-[18rem] flex-col gap-2 rounded-lg bg-amber-50 p-2 text-xs font-medium text-amber-950 ring-1 ring-amber-300">
          {moved.map((m) => (
            <span key={m.id} className="flex flex-wrap items-center gap-2">
              <span>
                {m.name} ({m.pax}) is now Unallocated. New table:
              </span>
              <TableNumberInput bookingId={m.id} table={null} big={big} refresh={refresh} onSaved={onSaved} />
            </span>
          ))}
          <button
            type="button"
            onClick={() => setMoved([])}
            className="self-start rounded-md bg-white px-2 py-1 font-semibold text-slate-700 ring-1 ring-slate-300"
          >
            Done
          </button>
        </span>
      ) : null}
    </span>
  );
}
