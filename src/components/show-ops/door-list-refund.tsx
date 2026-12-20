"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { markListFlagAction } from "@/app/dashboard/show-ops/actions";
import { formatShowOpsMoney } from "@/lib/show-ops/calc";
import type { ShowOpsCurrency } from "@/lib/show-ops/types";

/**
 * Rich/Joel, 20 Dec: a booking cut after the guest paid shows "Refund due". The Door
 * hands the difference back in cash: "Refunded €98.00 cash", with a Back before it saves.
 */
export function DoorListRefund({ bookingId, refund, currency }: { bookingId: string; refund: number; currency: ShowOpsCurrency }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = formatShowOpsMoney(refund, currency);

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="min-h-14 w-full rounded-2xl bg-violet-700 px-3 text-base font-bold text-white"
      >
        Refunded {label} cash
      </button>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => setConfirming(false)}
          className="min-h-14 flex-1 rounded-2xl bg-white px-3 text-base font-semibold text-slate-700 ring-1 ring-slate-300 disabled:opacity-60"
        >
          ← Back
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            const fd = new FormData();
            fd.set("booking_id", bookingId);
            fd.set("flag", "refund_cash");
            setError(null);
            start(async () => {
              try {
                await markListFlagAction(fd);
                setConfirming(false);
                router.refresh();
              } catch (e) {
                setError(e instanceof Error ? e.message : "That didn't save. Try again.");
              }
            });
          }}
          className="min-h-14 flex-1 rounded-2xl bg-violet-700 px-3 text-base font-bold text-white disabled:opacity-60"
        >
          {pending ? "Saving…" : "Yes, refunded cash"}
        </button>
      </div>
      <p className="text-base font-semibold text-slate-900">Give the guest {label} back in cash?</p>
      {error ? <p className="text-sm font-medium text-rose-700">{error}</p> : null}
    </div>
  );
}
