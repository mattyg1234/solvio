"use client";

import { useEffect, useState } from "react";

/**
 * Door name search (Matty, 20 Dec): filters the cards already on the page as you type,
 * for guests without a QR. Matches surname, full name, booking ref, hotel or partner.
 */
export function DoorSearch() {
  const [q, setQ] = useState("");
  const [shown, setShown] = useState<number | null>(null);

  useEffect(() => {
    const needle = fold(q.trim());
    apply();
    if (!needle) return;
    // The door auto-refreshes; keep the filter on cards that arrive after a refresh.
    const observer = new MutationObserver(() => apply());
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();

    function apply() {
      let count = 0;
      document
        .querySelectorAll<HTMLElement>("[data-door-search]")
        .forEach((el) => {
          const match =
            !needle || fold(el.dataset.doorSearch || "").includes(needle);
          el.hidden = !match;
          if (match) count += 1;
        });
      // Hide partner headings with nobody left under them.
      document
        .querySelectorAll<HTMLElement>("[data-door-group]")
        .forEach((group) => {
          group.hidden = !group.querySelector(
            "[data-door-search]:not([hidden])",
          );
        });
      setShown(needle ? count : null);
    }
  }, [q]);

  return (
    <div className="flex items-center gap-2">
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Find a guest: surname, ref or hotel"
        aria-label="Find a guest"
        autoComplete="off"
        className="min-h-12 w-full rounded-2xl bg-white px-4 text-base text-slate-900 ring-1 ring-slate-300 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[var(--show-ops-primary,#7c3aed)]"
      />
      {q ? (
        <button
          type="button"
          onClick={() => setQ("")}
          className="min-h-12 shrink-0 rounded-2xl bg-white px-4 text-sm font-medium text-slate-700 ring-1 ring-slate-300"
        >
          Clear{shown != null ? ` (${shown})` : ""}
        </button>
      ) : null}
    </div>
  );
}

/** Lower-case and drop accents, so "jose" finds "José". */
function fold(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
