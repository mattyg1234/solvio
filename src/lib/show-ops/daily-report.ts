import { brandingFromBusiness, parseShowOpsConfig } from "@/lib/show-ops/config";
import {
  addDaysIso,
  buildDailyDigest,
  buildWeekAhead,
  isoDateInTimeZone,
  type DigestWeekAheadBooking,
  type DigestWeekAheadProduct,
} from "@/lib/show-ops/digest";
import { paxTotal } from "@/lib/show-ops/calc";
import { sendShowOpsHtmlEmail } from "@/lib/notifications/show-ops-emails";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

const OFFICE_TZ = "Atlantic/Canary";
/** How far ahead to look for each show's next 4 nights. */
const WEEK_AHEAD_DAYS = 42;

/** The business columns the digest needs — same select the cron and the "send me a sample" button use. */
export const DIGEST_BUSINESS_SELECT = "id,name,show_ops_enabled,show_ops_config,show_ops_display_name";

export type DigestBusinessRow = {
  id: string;
  name: string;
  show_ops_enabled: boolean;
  show_ops_config: unknown;
  show_ops_display_name: string | null;
};

export type BuiltShowOpsDigest = {
  reportDate: string;
  today: string;
  displayName: string;
  /** office_report_emails from the workspace config — who the 07:00 run goes to. */
  emails: string[];
  digest: { subject: string; text: string; html: string };
};

/**
 * Build one workspace's morning digest (yesterday's bookings, last night, tonight's
 * buses, week ahead per show) as of `now`. No invoices: it goes to the whole team. Pure read; sending is the caller's job.
 */
export async function buildShowOpsDigestForBusiness(
  admin: ReturnType<typeof createSupabaseServiceRoleClient>,
  b: DigestBusinessRow,
  now = new Date(),
): Promise<BuiltShowOpsDigest> {
  const today = isoDateInTimeZone(now, OFFICE_TZ);
  const reportDate = addDaysIso(today, -1);
  const takenStart = `${reportDate}T00:00:00`;
  const takenEnd = `${today}T00:00:00`;
  const config = parseShowOpsConfig(b.show_ops_config);
  const branding = brandingFromBusiness(b);
  const aheadEnd = addDaysIso(today, WEEK_AHEAD_DAYS);

  const [{ data: taken }, { data: lastNight }, { data: tonightOrders }, { data: tonightBookings }, { data: aheadProducts }, { data: aheadBookings }] =
    await Promise.all([
      admin
        .from("show_bookings")
        .select(
          "booking_ref,guest_name,show_name,show_date,island,supplier_name,adults,children,infants,total_cost,nett_total,billing_mode,payment_status,created_at",
        )
        .eq("business_id", b.id)
        .is("cancelled_at", null)
        .gte("created_at", `${takenStart}+00:00`)
        .lt("created_at", `${takenEnd}+00:00`),
      admin
        .from("show_bookings")
        .select(
          "booking_ref,guest_name,show_name,show_date,island,supplier_name,adults,children,infants,total_cost,nett_total,billing_mode,payment_status,created_at",
        )
        .eq("business_id", b.id)
        .is("cancelled_at", null)
        .eq("show_date", reportDate),
      admin
        .from("show_bus_orders")
        .select("island,seats_ordered,cost_total")
        .eq("business_id", b.id)
        .eq("show_date", today),
      admin
        .from("show_bookings")
        .select("island,adults,children,infants,transport_required")
        .eq("business_id", b.id)
        .eq("show_date", today)
        .eq("transport_required", true)
        .is("cancelled_at", null),
      admin
        .from("show_products")
        .select("id,name,island,capacity,run_weekdays,run_dates,dark_dates,active")
        .eq("business_id", b.id)
        .eq("active", true),
      admin
        .from("show_bookings")
        .select("show_date,product_id,show_name,island,adults,children,infants")
        .eq("business_id", b.id)
        .is("cancelled_at", null)
        .gte("show_date", today)
        .lte("show_date", aheadEnd)
        .limit(20000),
    ]);

  const busPax = new Map<string, number>();
  for (const row of tonightBookings ?? []) {
    busPax.set(row.island, (busPax.get(row.island) ?? 0) + paxTotal(row.adults, row.children, row.infants));
  }

  const weekAhead = buildWeekAhead({
    from: today,
    horizonDays: WEEK_AHEAD_DAYS,
    products: (aheadProducts ?? []) as DigestWeekAheadProduct[],
    bookings: (aheadBookings ?? []) as DigestWeekAheadBooking[],
  });

  const digest = buildDailyDigest({
    reportDate,
    currency: config.currency,
    merchantName: branding.displayName,
    takenYesterday: taken ?? [],
    lastNightShows: lastNight ?? [],
    tonightBus: (tonightOrders ?? []).map((o) => ({
      island: o.island,
      seats_ordered: Number(o.seats_ordered) || 0,
      cost_total: Number(o.cost_total) || 0,
      bus_pax: busPax.get(o.island) ?? 0,
    })),
    weekAhead,
  });

  return { reportDate, today, displayName: branding.displayName, emails: config.office_report_emails, digest };
}

export async function runShowOpsDailyDigests(now = new Date()): Promise<{ sent: number; skipped: number; errors: string[] }> {
  const admin = createSupabaseServiceRoleClient();

  const { data: businesses, error } = await admin
    .from("businesses")
    .select(DIGEST_BUSINESS_SELECT)
    .eq("show_ops_enabled", true);
  if (error) return { sent: 0, skipped: 0, errors: [error.message] };

  let sent = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const b of (businesses ?? []) as DigestBusinessRow[]) {
    const emails = parseShowOpsConfig(b.show_ops_config).office_report_emails;
    if (!emails.length) {
      skipped += 1;
      continue;
    }
    try {
      const built = await buildShowOpsDigestForBusiness(admin, b, now);
      const result = await sendShowOpsHtmlEmail({
        to: built.emails,
        subject: built.digest.subject,
        html: built.digest.html,
        text: built.digest.text,
        log: { businessId: b.id, kind: "daily_report" },
      });
      if (result.ok) sent += 1;
      else errors.push(`${built.displayName}: ${result.message}`);
    } catch (e) {
      errors.push(`${b.show_ops_display_name || b.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return { sent, skipped, errors };
}
