"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireShowOpsAction, type ShowOpsContext } from "@/lib/show-ops/access";
import { islandAllowed } from "@/lib/show-ops/island-access";
import {
  loadNightMoniesDoor,
  NIGHT_MONIES_FIELDS,
  NIGHT_MONIES_LABELS,
  nightMoniesHref,
  nightMoniesManualFrom,
  nightMoniesMissing,
  parseNightMoniesAmount,
  type NightMoniesHistoryEntry,
  type NightMoniesManual,
} from "@/lib/show-ops/night-monies";

const ISO = /^\d{4}-\d{2}-\d{2}$/;

async function staffName(ctx: ShowOpsContext): Promise<string> {
  const { data: me } = await ctx.supabase.from("profiles").select("full_name,email").eq("id", ctx.user.id).maybeSingle();
  const name = (me?.full_name && String(me.full_name).trim()) || String(me?.email ?? ctx.user.email ?? "staff").split("@")[0];
  return name.slice(0, 80);
}

function readNight(formData: FormData, ctx: ShowOpsContext) {
  const show_date = String(formData.get("show_date") ?? "").trim();
  const island = String(formData.get("island") ?? "").trim();
  if (!ISO.test(show_date) || !island || !ctx.config.islands.includes(island)) {
    redirect("/dashboard/show-ops/door?error=" + encodeURIComponent("Pick a night and island for the monies sheet."));
  }
  if (!islandAllowed(ctx.allowedIslands, island)) {
    redirect(nightMoniesHref(show_date, island, { error: "You do not have access to that island." }));
  }
  return { show_date, island };
}

function tableMissing(message: string) {
  return /show_night_monies/.test(message) && /does not exist|schema cache|relation/i.test(message);
}

/** Save for later, or Complete (freezes the Door lines and locks the sheet). */
export async function saveNightMoniesAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("booker", ["monies"]);
  const { show_date, island } = readNight(formData, ctx);
  const intent = String(formData.get("intent") ?? "save") === "complete" ? "complete" : "save";
  const back = (extra: Record<string, string>) => redirect(nightMoniesHref(show_date, island, extra));

  const values = {} as NightMoniesManual;
  for (const f of NIGHT_MONIES_FIELDS) {
    const parsed = parseNightMoniesAmount(formData.get(f));
    if (parsed === "invalid") back({ error: `${NIGHT_MONIES_LABELS[f]}: type an amount like 125.50.` });
    values[f] = parsed === "invalid" ? null : parsed;
  }
  if (intent === "complete") {
    const missing = nightMoniesMissing(values);
    if (missing.length) {
      back({ error: `Fill in every figure before completing (type 0 if none): ${missing.map((f) => NIGHT_MONIES_LABELS[f]).join(", ")}.` });
    }
  }

  const { data: current, error: readErr } = await ctx.supabase
    .from("show_night_monies")
    .select("id,status,history")
    .eq("business_id", ctx.business.id)
    .eq("show_date", show_date)
    .eq("island", island)
    .maybeSingle();
  if (readErr) {
    back({ error: tableMissing(readErr.message) ? "The monies sheet is not set up in the database yet." : readErr.message });
  }
  if (current?.status === "completed") {
    back({ error: "This sheet is already completed. Ask the office to reopen it to make a correction." });
  }

  const who = await staffName(ctx);
  const now = new Date().toISOString();
  const history = [
    ...(((current?.history as NightMoniesHistoryEntry[] | null) ?? []).slice(-49)),
    { at: now, by: who, action: intent === "complete" ? "completed" : "saved", values } satisfies NightMoniesHistoryEntry,
  ];

  const patch: Record<string, unknown> = {
    ...values,
    history,
    updated_by: ctx.user.id,
    updated_by_name: who,
    updated_at: now,
  };
  if (intent === "complete") {
    const { door, error } = await loadNightMoniesDoor(ctx.supabase, ctx.business.id, show_date, island);
    if (error) back({ error: `Door payments could not be read, so the sheet was not completed: ${error}` });
    Object.assign(patch, {
      status: "completed",
      door_snapshot: door,
      completed_by: ctx.user.id,
      completed_by_name: who,
      completed_at: now,
    });
  }

  if (current) {
    // Guarded on draft so two phones completing at once cannot both win.
    const { data: updated, error } = await ctx.supabase
      .from("show_night_monies")
      .update(patch)
      .eq("id", current.id)
      .eq("business_id", ctx.business.id)
      .eq("status", "draft")
      .select("id");
    if (error) back({ error: error.message });
    if (!updated?.length) back({ error: "Someone else completed this sheet a moment ago. Refresh to see it." });
  } else {
    const { error } = await ctx.supabase
      .from("show_night_monies")
      .insert({ business_id: ctx.business.id, show_date, island, status: "draft", ...patch });
    if (error) {
      back({
        error: /duplicate|unique/i.test(error.message)
          ? "Someone else started this sheet a moment ago. Refresh and try again."
          : tableMissing(error.message)
            ? "The monies sheet is not set up in the database yet."
            : error.message,
      });
    }
  }

  revalidatePath("/dashboard/show-ops/door");
  revalidatePath("/dashboard/show-ops/reports");
  back({ message: intent === "complete" ? "completed" : "saved" });
}

/** Monies sheets access (Joel's chosen people): unlock a completed sheet for a correction. The old figures stay in history. */
export async function reopenNightMoniesAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("booker", ["monies"]);
  const { show_date, island } = readNight(formData, ctx);
  const who = await staffName(ctx);
  const now = new Date().toISOString();
  const { data: current, error: readErr } = await ctx.supabase
    .from("show_night_monies")
    .select("id,status,history,reception_cash,reception_card,cash_paid_out,actual_cash,actual_card,completed_by_name,completed_at")
    .eq("business_id", ctx.business.id)
    .eq("show_date", show_date)
    .eq("island", island)
    .maybeSingle();
  if (readErr || !current || current.status !== "completed") {
    redirect(nightMoniesHref(show_date, island, { error: readErr?.message ?? "Only a completed sheet can be reopened." }));
  }
  const history = [
    ...(((current.history as NightMoniesHistoryEntry[] | null) ?? []).slice(-49)),
    { at: now, by: who, action: "reopened", values: nightMoniesManualFrom(current) } satisfies NightMoniesHistoryEntry,
  ];
  const { error } = await ctx.supabase
    .from("show_night_monies")
    .update({
      status: "draft",
      door_snapshot: null,
      completed_by: null,
      completed_by_name: null,
      completed_at: null,
      history,
      updated_by: ctx.user.id,
      updated_by_name: who,
      updated_at: now,
    })
    .eq("id", current.id)
    .eq("business_id", ctx.business.id)
    .eq("status", "completed");
  if (error) redirect(nightMoniesHref(show_date, island, { error: error.message }));
  revalidatePath("/dashboard/show-ops/door");
  revalidatePath("/dashboard/show-ops/reports");
  redirect(nightMoniesHref(show_date, island, { message: "reopened" }));
}
