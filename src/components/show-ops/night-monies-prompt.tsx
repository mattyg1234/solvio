"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { SHOW_OPS_GHOST_BTN, SHOW_OPS_PRIMARY_BTN } from "@/components/show-ops/show-ops-page-header";

/**
 * Shown on the Door once nobody is left waiting: the last step of the night is
 * the monies sheet. "Later" hides it on this phone for the night (staff often
 * go straight from check-in to helping the bar); the Monies sheet button at the
 * top of the Door always gets them back.
 */
export function NightMoniesPrompt({ href, nightKey, started }: { href: string; nightKey: string; started: boolean }) {
  const storageKey = `mht-monies-later:${nightKey}`;
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    try {
      setHidden(window.sessionStorage.getItem(storageKey) === "1");
    } catch {
      setHidden(false);
    }
  }, [storageKey]);
  if (hidden) return null;
  return (
    <div className="rounded-2xl bg-[var(--show-ops-primary,#7c3aed)]/10 p-4 ring-2 ring-[var(--show-ops-primary,#7c3aed)]/40">
      <p className="text-base font-bold text-slate-900">Check-in done. Last step: the End of Night Monies Sheet.</p>
      <p className="mt-1 text-sm text-slate-600">
        {started ? "It's started but not completed yet." : "Door payments are already on it; you just type five figures."}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Link href={href} className={`${SHOW_OPS_PRIMARY_BTN} min-h-[44px]`}>
          {started ? "Carry on with the monies sheet" : "Do the monies sheet now"}
        </Link>
        <button
          type="button"
          className={`${SHOW_OPS_GHOST_BTN} min-h-[44px]`}
          onClick={() => {
            try {
              window.sessionStorage.setItem(storageKey, "1");
            } catch {}
            setHidden(true);
          }}
        >
          Later
        </button>
      </div>
    </div>
  );
}
