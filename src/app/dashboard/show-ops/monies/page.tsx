import { NightMoniesReports } from "@/components/show-ops/night-monies-reports";
import { ShowOpsPageHeader, ShowOpsPill } from "@/components/show-ops/show-ops-page-header";
import { requireShowOpsPage } from "@/lib/show-ops/access";
import { isoDateInTimeZone } from "@/lib/show-ops/digest";

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Every saved End of Night Monies Sheet. Joel (18 Dec 2026): only the people he
 * chooses see these. Directors and Superadmins always do; anyone else needs
 * "Monies sheets" ticked on their login in Settings.
 */
export default async function MoniesSheetsPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; island?: string }>;
}) {
  const sp = await searchParams;
  const ctx = await requireShowOpsPage("monies");
  const today = isoDateInTimeZone(new Date(), "Atlantic/Canary");
  const monthAgo = new Date(Date.parse(`${today}T12:00:00Z`) - 30 * 86_400_000).toISOString().slice(0, 10);
  const from = ISO.test(sp.from ?? "") ? sp.from! : monthAgo;
  const to = ISO.test(sp.to ?? "") ? sp.to! : today;
  const islands = ctx.config.islands.filter((name) => ctx.allowedIslands === null || ctx.allowedIslands.includes(name));
  const island = islands.includes(sp.island ?? "") ? sp.island! : "";
  const href = (next: Record<string, string>) => {
    const q = new URLSearchParams({ from, to, ...(island ? { island } : {}), ...next });
    if (!q.get("island")) q.delete("island");
    return `/dashboard/show-ops/monies?${q.toString()}`;
  };

  return (
    <div className="space-y-4">
      <ShowOpsPageHeader
        eyebrow="Analytics"
        title="Monies sheets"
        subtitle="End of Night Monies Sheets completed at the Door. Open one to see it or print the PDF; reopen it there to correct a figure."
      />
      <div className="flex flex-wrap gap-2">
        <ShowOpsPill href={href({ island: "" })} on={!island}>
          All islands
        </ShowOpsPill>
        {islands.map((name) => (
          <ShowOpsPill key={name} href={href({ island: name })} on={island === name}>
            {name}
          </ShowOpsPill>
        ))}
      </div>
      <form method="get" className="flex flex-wrap items-end gap-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200/80">
        {island ? <input type="hidden" name="island" value={island} /> : null}
        <label className="text-xs font-medium text-slate-600">
          From
          <input type="date" name="from" defaultValue={from} className="mt-1 block rounded-lg border px-2 py-1.5 text-sm" />
        </label>
        <label className="text-xs font-medium text-slate-600">
          To
          <input type="date" name="to" defaultValue={to} className="mt-1 block rounded-lg border px-2 py-1.5 text-sm" />
        </label>
        <button type="submit" className="rounded-xl bg-[var(--show-ops-primary,#7c3aed)] px-4 py-2 text-sm font-semibold text-white">
          Show
        </button>
      </form>
      <NightMoniesReports
        supabase={ctx.supabase}
        businessId={ctx.business.id}
        config={ctx.config}
        islands={island ? [island] : islands}
        start={from}
        end={to}
      />
    </div>
  );
}
