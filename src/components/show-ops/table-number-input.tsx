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
  className,
}: {
  bookingId: string;
  table: string | null;
  /** Door/phone: 44px tall. */
  big?: boolean;
  /** Re-render the page after a save. The Tables page turns this off so rows don't jump. */
  refresh?: boolean;
  className?: string;
}) {
  const router = useRouter();
  const [value, setValue] = useState(table ?? "");
  const [saved, setSaved] = useState(table ?? "");
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const ref = useRef<HTMLInputElement>(null);

  // A refresh from elsewhere (another phone, the booking page) wins unless this box is being typed in.
  useEffect(() => {
    if (document.activeElement === ref.current) return;
    setValue(table ?? "");
    setSaved(table ?? "");
  }, [table]);

  function save() {
    const next = value.trim();
    if (next === saved.trim()) return;
    setStatus("saving");
    setError(null);
    startTransition(async () => {
      try {
        const res = await setBookingTableAction(bookingId, next);
        if (!res.ok) {
          setStatus("error");
          setError(res.message);
          return;
        }
        setValue(res.table ?? "");
        setSaved(res.table ?? "");
        setStatus("saved");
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
            if (status !== "saving") setStatus("idle");
          }}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              focusNext();
            } else if (e.key === "Escape") {
              // Put back what was saved; blurring here would save the old typed value.
              setValue(saved);
              setStatus("idle");
            }
          }}
          className={cn(
            "rounded-md border text-center font-bold tabular-nums",
            big ? "min-h-[48px] w-36 px-2 text-2xl font-black placeholder:text-base placeholder:font-semibold" : "w-14 px-1 py-1 text-sm",
            status === "error" ? "border-rose-400 bg-rose-50" : value.trim() ? "border-slate-400 bg-white" : "border-slate-200 bg-slate-50",
          )}
        />
        {value.trim() !== saved.trim() && status !== "saving" ? (
          <button
            type="button"
            // Keep focus so the box's blur doesn't save twice; the click saves.
            onMouseDown={(e) => e.preventDefault()}
            onClick={save}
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
    </span>
  );
}
