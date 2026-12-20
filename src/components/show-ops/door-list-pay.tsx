"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { markListFlagAction } from "@/app/dashboard/show-ops/actions";
import { DoorPayChooser } from "@/components/show-ops/door-pay-chooser";
import type { ShowOpsCurrency } from "@/lib/show-ops/types";

/** Door list card: Paid cash / Paid on card / Split payment, with a Back before anything saves. */
export function DoorListPay({ bookingId, balance, currency }: { bookingId: string; balance: number; currency: ShowOpsCurrency }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <DoorPayChooser
        balance={balance}
        currency={currency}
        pending={pending}
        onPay={(choice) => {
          const fd = new FormData();
          fd.set("booking_id", bookingId);
          fd.set("flag", choice.kind);
          if (choice.kind === "split") {
            fd.set("cash_amount", String(choice.cash));
            fd.set("card_amount", String(choice.card));
          }
          setError(null);
          start(async () => {
            try {
              await markListFlagAction(fd);
              router.refresh();
            } catch (e) {
              setError(e instanceof Error ? e.message : "That didn't save. Try again.");
            }
          });
        }}
      />
      {error ? <p className="text-sm font-medium text-rose-700">{error}</p> : null}
    </div>
  );
}
