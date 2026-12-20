"use client";

import { useState } from "react";

import { formatShowOpsMoney, round2 } from "@/lib/show-ops/calc";
import type { ShowOpsCurrency } from "@/lib/show-ops/types";

export type DoorPayChoice =
  | { kind: "cash" }
  | { kind: "card" }
  | { kind: "split"; cash: number; card: number };

type Mode = "choose" | "cash" | "card" | "split";

/**
 * Joel/Matty, 20 Dec: Paid cash, Paid on card or Split payment at the Door.
 * Cash and card ask "Take €29.00 cash?" with a Back, because a Door payment
 * can't be undone there. Split shows cash and card boxes: typing one fills the
 * other with the rest of the balance.
 */
export function DoorPayChooser({
  balance,
  currency,
  suffix = "",
  pending,
  onPay,
  extra,
}: {
  balance: number;
  currency: ShowOpsCurrency;
  /** e.g. " · 2 in" on the scan screen. */
  suffix?: string;
  pending: boolean;
  onPay: (choice: DoorPayChoice) => void;
  /** Buttons shown under the three choices (e.g. "2 in, not paid yet", Cancel). */
  extra?: React.ReactNode;
}) {
  const [mode, setMode] = useState<Mode>("choose");
  const [cash, setCash] = useState("");
  const [card, setCard] = useState("");
  const money = (n: number) => formatShowOpsMoney(n, currency);
  const num = (t: string) => {
    const n = Number(t.replace(",", ".").trim());
    return Number.isFinite(n) ? round2(n) : NaN;
  };
  const rest = (t: string) => {
    const n = num(t);
    if (!t.trim() || Number.isNaN(n)) return "";
    return String(round2(Math.max(0, balance - n)));
  };
  const cashN = cash.trim() ? num(cash) : 0;
  const cardN = card.trim() ? num(card) : 0;
  const sum = round2((Number.isNaN(cashN) ? 0 : cashN) + (Number.isNaN(cardN) ? 0 : cardN));
  const splitOk = !Number.isNaN(cashN) && !Number.isNaN(cardN) && cashN >= 0 && cardN >= 0 && sum > 0 && Math.abs(sum - balance) <= 0.009;

  const back = (
    <button
      type="button"
      disabled={pending}
      onClick={() => setMode("choose")}
      className="min-h-12 rounded-2xl bg-white px-4 text-sm font-semibold text-slate-700 ring-1 ring-slate-300 disabled:opacity-60"
    >
      ← Back
    </button>
  );

  if (mode === "cash" || mode === "card") {
    const isCash = mode === "cash";
    // Back sits exactly where the tapped button was (cash left, card right) and the
    // question goes underneath, so a quick double tap lands on Back, never on Yes.
    const yes = (
      <button
        type="button"
        disabled={pending}
        onClick={() => onPay({ kind: mode })}
        className={`min-h-14 flex-1 rounded-2xl px-3 text-base font-bold text-white disabled:opacity-60 ${isCash ? "bg-emerald-700" : "bg-sky-700"}`}
      >
        {pending ? "Saving…" : isCash ? "Yes, paid cash" : "Yes, paid on card"}
      </button>
    );
    const backHere = (
      <button
        type="button"
        disabled={pending}
        onClick={() => setMode("choose")}
        className="min-h-14 flex-1 rounded-2xl bg-white px-3 text-base font-semibold text-slate-700 ring-1 ring-slate-300 disabled:opacity-60"
      >
        ← Back
      </button>
    );
    return (
      <div className="space-y-2">
        <div className="flex gap-2">
          {isCash ? backHere : yes}
          {isCash ? yes : backHere}
        </div>
        <p className="text-base font-semibold text-slate-900">
          Take {money(balance)} {isCash ? "cash" : "on card"}
          {suffix}?
        </p>
      </div>
    );
  }

  if (mode === "split") {
    const box = "min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-lg tabular-nums";
    return (
      <div className="space-y-2">
        <p className="text-sm font-semibold text-slate-900">Split {money(balance)} between cash and card</p>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
            Cash
            <input
              inputMode="decimal"
              value={cash}
              onChange={(e) => {
                setCash(e.target.value);
                setCard(rest(e.target.value));
              }}
              placeholder="0.00"
              className={box}
            />
          </label>
          <label className="text-xs font-semibold uppercase tracking-wide text-sky-800">
            Card
            <input
              inputMode="decimal"
              value={card}
              onChange={(e) => {
                setCard(e.target.value);
                setCash(rest(e.target.value));
              }}
              placeholder="0.00"
              className={box}
            />
          </label>
        </div>
        {sum > 0 && !splitOk ? (
          <p className="text-sm font-medium text-rose-700">
            Adds up to {money(sum)}, needs to be {money(balance)}.
          </p>
        ) : null}
        <div className="flex gap-2">
          <button
            type="button"
            disabled={pending || !splitOk}
            onClick={() => onPay({ kind: "split", cash: cashN, card: cardN })}
            className="min-h-14 flex-1 rounded-2xl bg-violet-700 px-3 text-base font-bold leading-tight text-white disabled:opacity-50"
          >
            {pending ? "Saving…" : `Paid split${suffix}`}
          </button>
          {back}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => setMode("cash")}
          className="min-h-14 flex-1 rounded-2xl bg-emerald-700 px-3 text-base font-bold leading-tight text-white disabled:opacity-60"
        >
          Paid cash
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => setMode("card")}
          className="min-h-14 flex-1 rounded-2xl bg-sky-700 px-3 text-base font-bold leading-tight text-white disabled:opacity-60"
        >
          Paid on card
        </button>
      </div>
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          setCash("");
          setCard("");
          setMode("split");
        }}
        className="min-h-12 w-full rounded-2xl bg-violet-50 px-3 text-base font-semibold text-violet-900 ring-1 ring-violet-300 disabled:opacity-60"
      >
        Split payment (cash + card)
      </button>
      {extra}
    </div>
  );
}
