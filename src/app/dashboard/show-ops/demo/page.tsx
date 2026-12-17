import { redirect } from "next/navigation";

import { ShowOpsPageHeader } from "@/components/show-ops/show-ops-page-header";
import { getShowOpsRenderContext } from "@/lib/show-ops/access";
import { canSeeShowOpsTeamTools } from "@/lib/show-ops/nav";

export const dynamic = "force-dynamic";

/**
 * Demo tab (staff training): animated walkthroughs of the Hub (create a booking, amend a booking).
 * The lessons are one static page in public/training, built with made-up data, so
 * nothing here reads or changes real bookings or sends anything to guests.
 */
export default async function ShowOpsDemoPage() {
  const ctx = await getShowOpsRenderContext();
  if (!ctx.business.show_ops_enabled) redirect("/dashboard/show-ops/setup");
  if (!canSeeShowOpsTeamTools(ctx.role)) redirect("/dashboard/show-ops");

  return (
    <div className="space-y-4">
      <ShowOpsPageHeader
        eyebrow="Team"
        title="Demo"
        subtitle="Watch each lesson play, or step through it at your own pace. Everything shown is example data."
        actions={
          <a
            href="/training/mht-hub-training.html"
            target="_blank"
            rel="noopener"
            className="inline-flex items-center justify-center rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-sm ring-1 ring-slate-200 hover:bg-slate-50"
          >
            Open full screen
          </a>
        }
      />
      <iframe
        src="/training/mht-hub-training.html"
        title="MHT Shows Hub staff training"
        className="block h-[calc(100vh-11rem)] min-h-[720px] w-full rounded-2xl bg-white ring-1 ring-slate-200"
      />
    </div>
  );
}
