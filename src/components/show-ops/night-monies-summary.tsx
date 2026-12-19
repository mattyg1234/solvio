import type { NightMoniesTotals } from "@/lib/show-ops/night-monies";

/** Expected / actual / difference table, shared by the live form and the completed sheet. */
export function NightMoniesSummary({ totals, money }: { totals: NightMoniesTotals; money: (n: number) => string }) {
  const show = (n: number | null) => (n === null ? "—" : money(n));
  const diff = (n: number | null) => (n === null ? "—" : n > 0 ? `+${money(n)}` : money(n));
  const tone = (n: number | null) => (n === null ? "text-slate-400" : n < 0 ? "text-rose-700" : n > 0 ? "text-emerald-700" : "text-slate-900");
  const word = (n: number | null) => (n === null ? "" : n < 0 ? "short" : n > 0 ? "over" : "balanced");
  return (
    <div className="overflow-hidden rounded-2xl ring-1 ring-slate-200">
      <table className="w-full text-sm tabular-nums">
        <thead className="bg-slate-800 text-white">
          <tr>
            <th className="px-3 py-2 text-white text-left font-semibold">Monies summary</th>
            <th className="px-3 py-2 text-white text-right font-semibold">Cash</th>
            <th className="px-3 py-2 text-white text-right font-semibold">Card</th>
            <th className="px-3 py-2 text-white text-right font-semibold">Combined</th>
          </tr>
        </thead>
        <tbody className="font-semibold">
          <tr className="bg-emerald-50">
            <td className="px-3 py-2.5">Expected (auto)</td>
            <td className="px-3 py-2.5 text-right">{money(totals.expected_cash)}</td>
            <td className="px-3 py-2.5 text-right">{money(totals.expected_card)}</td>
            <td className="px-3 py-2.5 text-right">{money(totals.expected_total)}</td>
          </tr>
          <tr className="bg-amber-50">
            <td className="px-3 py-2.5">Actual received</td>
            <td className="px-3 py-2.5 text-right">{show(totals.actual_cash)}</td>
            <td className="px-3 py-2.5 text-right">{show(totals.actual_card)}</td>
            <td className="px-3 py-2.5 text-right">{show(totals.actual_total)}</td>
          </tr>
          <tr className="bg-rose-50">
            <td className="px-3 py-2.5">Difference</td>
            {[totals.diff_cash, totals.diff_card, totals.diff_total].map((n, i) => (
              <td key={i} className={`px-3 py-2.5 text-right ${tone(n)}`}>
                {diff(n)}
                {n !== null ? <span className="block text-[10px] font-medium uppercase tracking-wide">{word(n)}</span> : null}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}
