import { requireShowOpsEnabled } from "@/lib/show-ops/access";
import { showOpsCurrencyFor } from "@/lib/show-ops/config";
import { isoDateInTimeZone } from "@/lib/show-ops/digest";
import { islandAllowed } from "@/lib/show-ops/island-access";
import { canSeeShowOpsPage } from "@/lib/show-ops/nav";
import {
  loadNightMoniesDoor,
  NIGHT_MONIES_SELECT,
  nightMoniesDoorCanOpen,
  nightMoniesManualFrom,
  nightMoniesTotals,
  type NightMoniesRow,
} from "@/lib/show-ops/night-monies";
import { buildNightMoniesPdf } from "@/lib/show-ops/night-monies-pdf";

export const runtime = "nodejs";
const privateHeaders = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

async function fetchLogo(url: string | null | undefined): Promise<{ bytes: Uint8Array; type: "png" | "jpg" } | null> {
  if (!url || !/^https:\/\//.test(url)) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > 3_000_000) return null;
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return { bytes, type: "png" };
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return { bytes, type: "jpg" };
    return null;
  } catch {
    return null;
  }
}

/** The End of Night Monies Sheet as a PDF: the frozen copy once completed, a marked draft before. Opens inline for printing. */
export async function GET(request: Request) {
  const ctx = await requireShowOpsEnabled();
  const canDoor = canSeeShowOpsPage(ctx.role, ctx.allowedPages, "door");
  const canMonies = canSeeShowOpsPage(ctx.role, ctx.allowedPages, "monies");
  if (!canDoor && !canMonies) {
    return new Response("Door or Monies sheets access is required.", { status: 403, headers: privateHeaders });
  }
  const url = new URL(request.url);
  const date = url.searchParams.get("date") ?? "";
  const island = url.searchParams.get("island") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !ctx.config.islands.includes(island) || !islandAllowed(ctx.allowedIslands, island)) {
    return new Response("Pick a night and an island you have access to.", { status: 400, headers: privateHeaders });
  }
  if (!canMonies && !nightMoniesDoorCanOpen(date, isoDateInTimeZone(new Date(), "Atlantic/Canary"))) {
    return new Response("Older monies sheets are only for people with Monies sheets access.", { status: 403, headers: privateHeaders });
  }
  const { data, error } = await ctx.supabase
    .from("show_night_monies")
    .select(NIGHT_MONIES_SELECT)
    .eq("business_id", ctx.business.id)
    .eq("show_date", date)
    .eq("island", island)
    .maybeSingle();
  if (error) return new Response(error.message, { status: 400, headers: privateHeaders });
  const row = data as NightMoniesRow | null;
  const completed = row?.status === "completed" && row.door_snapshot;
  let door = row?.door_snapshot ?? null;
  if (!completed) {
    const live = await loadNightMoniesDoor(ctx.supabase, ctx.business.id, date, island);
    if (live.error) return new Response(live.error, { status: 400, headers: privateHeaders });
    door = live.door;
  }
  const manual = nightMoniesManualFrom(row);
  const bytes = await buildNightMoniesPdf({
    businessName: ctx.branding.displayName,
    island,
    date,
    currency: showOpsCurrencyFor(ctx.config, island),
    door: door!,
    manual,
    totals: nightMoniesTotals(door!, manual),
    completedBy: completed ? row!.completed_by_name : null,
    completedAt: completed ? row!.completed_at : null,
    draft: !completed,
    logo: await fetchLogo(ctx.branding.logoUrl),
  });
  const name = `monies-sheet-${island.replace(/[^A-Za-z0-9]+/g, "-")}-${date}${completed ? "" : "-draft"}.pdf`;
  return new Response(Buffer.from(bytes), {
    headers: { ...privateHeaders, "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${name}"` },
  });
}
