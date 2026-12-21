import { isoWeekday } from "@/lib/show-ops/nights";

const DAY_ALIAS: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

/** Parse "Tue,Fri" / "Monday" into UTC weekday numbers (0=Sun). */
export function parseStopRunsOn(runsOn: string | null | undefined): number[] {
  if (!runsOn?.trim()) return [];
  const parts = runsOn.split(/[,&/]+/).map((p) => p.trim().toLowerCase()).filter(Boolean);
  const days: number[] = [];
  for (const part of parts) {
    const key = part.replace(/[^a-z]/g, "");
    const n = DAY_ALIAS[key] ?? DAY_ALIAS[key.slice(0, 3)];
    if (n == null || days.includes(n)) continue;
    days.push(n);
  }
  return days;
}

/**
 * Stops with no runs_on appear every night. Dated stops only appear on those
 * weekdays, except on an extra one-off night (a show's "Extra one-off nights",
 * e.g. a Sunday special): then every stop on the island runs (Joel, 21 Dec 2026).
 */
export function stopRunsOnDate(
  runsOn: string | null | undefined,
  showDate: string | null | undefined,
  extraNights?: Iterable<string> | null,
): boolean {
  const days = parseStopRunsOn(runsOn);
  if (!days.length || !showDate) return true;
  if (isExtraNight(showDate, extraNights)) return true;
  return days.includes(isoWeekday(showDate));
}

/** True when showDate is one of the given extra one-off nights (YYYY-MM-DD, any time part ignored). */
export function isExtraNight(showDate: string | null | undefined, extraNights?: Iterable<string> | null): boolean {
  if (!showDate || !extraNights) return false;
  const day = showDate.slice(0, 10);
  for (const d of extraNights) if (String(d).slice(0, 10) === day) return true;
  return false;
}

/**
 * Resorts the coach never picks up from. Puerto del Carmen is where the venue
 * is, so PDC guests walk in (Joel, 2 Nov 2026: "get rid of PDC completely for
 * the buses"). Their stops stay in the database but never show on a bus.
 */
export const NO_BUS_ZONES = new Set(["PDC"]);

export function isNoBusStop(stop: { zone?: string | null; resort?: string | null } | null | undefined): boolean {
  if (!stop) return false;
  if (stop.zone && NO_BUS_ZONES.has(stop.zone.trim().toUpperCase())) return true;
  return /^\s*puerto del carmen\b/i.test(stop.resort ?? "");
}

type PickupFilterStop = {
  id: string;
  island?: string | null;
  runs_on?: string | null;
  zone?: string | null;
  resort?: string | null;
};

/** Booking / list dropdown: same island, runs that night, always keep the already-chosen stop. */
export function pickupStopOffered(
  stop: PickupFilterStop,
  opts: {
    island?: string | null;
    showDate?: string | null;
    selectedId?: string | null;
    /** The show's extra one-off nights: every stop runs on those. */
    extraNights?: Iterable<string> | null;
  },
): boolean {
  if (opts.selectedId && stop.id === opts.selectedId) return true;
  if (isNoBusStop(stop)) return false;
  if (opts.island && stop.island && stop.island !== opts.island) return false;
  return stopRunsOnDate(stop.runs_on, opts.showDate, opts.extraNights);
}

/**
 * A show's extra one-off nights that fall outside its regular run days, e.g.
 * Lanzarote's Sunday 3 Jan 2027 special. Pick-up day limits are lifted on these.
 */
export function showExtraNights(
  product: { run_weekdays?: number[] | null; run_dates?: string[] | null } | null | undefined,
): string[] {
  if (!product?.run_dates?.length) return [];
  const regular = new Set(product.run_weekdays ?? []);
  return product.run_dates
    .map((d) => String(d).slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !regular.has(isoWeekday(d)));
}
