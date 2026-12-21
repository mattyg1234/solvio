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

/** Stops with no runs_on appear every night. Dated stops only appear on those weekdays. */
export function stopRunsOnDate(runsOn: string | null | undefined, showDate: string | null | undefined): boolean {
  const days = parseStopRunsOn(runsOn);
  if (!days.length || !showDate) return true;
  return days.includes(isoWeekday(showDate));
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
    /** Special nights on this stop's island (see specialNightPickups). */
    specials?: SpecialNights | null;
  },
): boolean {
  if (opts.selectedId && stop.id === opts.selectedId) return true;
  if (isNoBusStop(stop)) return false;
  if (opts.island && stop.island && stop.island !== opts.island) return false;
  return stopRunsOnNight(stop, opts.showDate, opts.specials);
}

/**
 * Special nights (a show's "Extra one-off nights", e.g. Lanzarote's Sunday
 * 3 Jan 2027). Joel, 21 Dec 2026: "add a special show, does it need a bus, yes,
 * if so which bus". Saved per show as extra_night_buses: date -> the resorts
 * the coach picks up from that night ([] = no bus).
 */
export type SpecialNightBuses = Record<string, string[]>;

/** date -> resorts picked up that night, or null for every stop on the island. */
export type SpecialNights = Map<string, string[] | null>;

type SpecialShow = {
  island?: string | null;
  run_weekdays?: number[] | null;
  run_dates?: string[] | null;
  extra_night_buses?: SpecialNightBuses | null;
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A show's special nights. A night with a bus choice saved uses it. A night
 * without one that falls outside the regular run days opens every stop, so a
 * special added before this choice existed still gets its bus.
 */
export function specialNightPickups(product: SpecialShow | null | undefined): SpecialNights {
  const out: SpecialNights = new Map();
  if (!product?.run_dates?.length) return out;
  const regular = new Set(product.run_weekdays ?? []);
  const chosen = product.extra_night_buses ?? {};
  for (const raw of product.run_dates) {
    const day = String(raw).slice(0, 10);
    if (!ISO_DAY.test(day)) continue;
    const picked = chosen[day];
    if (Array.isArray(picked)) out.set(day, picked.map(String));
    else if (!regular.has(isoWeekday(day))) out.set(day, null);
  }
  return out;
}

/** Merge several shows' special nights per island (null = every stop wins). */
export function specialNightPickupsByIsland(products: SpecialShow[] | null | undefined): Map<string, SpecialNights> {
  const byIsland = new Map<string, SpecialNights>();
  for (const p of products ?? []) {
    const island = p.island ?? "";
    const merged = byIsland.get(island) ?? new Map();
    for (const [day, resorts] of specialNightPickups(p)) {
      const had = merged.get(day);
      if (!merged.has(day)) merged.set(day, resorts);
      else if (had === null || resorts === null) merged.set(day, null);
      else merged.set(day, [...new Set([...had, ...resorts])]);
    }
    byIsland.set(island, merged);
  }
  return byIsland;
}

/** Does this stop get a coach on showDate? Special nights first, then the stop's own days. */
export function stopRunsOnNight(
  stop: { runs_on?: string | null; resort?: string | null },
  showDate: string | null | undefined,
  specials?: SpecialNights | null,
): boolean {
  const day = showDate ? showDate.slice(0, 10) : "";
  if (day && specials?.has(day)) {
    const resorts = specials.get(day);
    if (resorts == null) return true;
    const mine = (stop.resort ?? "").trim().toLowerCase();
    return resorts.some((r) => r.trim().toLowerCase() === mine);
  }
  return stopRunsOnDate(stop.runs_on, showDate);
}

/** Resorts with a coach on an island, for the special-night bus picker (PDC and untimed stops never). */
export function busResortsByIsland(
  stops:
    | {
        island?: string | null;
        resort?: string | null;
        zone?: string | null;
        active?: boolean | null;
        pickup_time?: string | null;
      }[]
    | null
    | undefined,
): Record<string, string[]> {
  const out: Record<string, Set<string>> = {};
  for (const s of stops ?? []) {
    if (s.active === false || !s.island || !s.resort?.trim() || isNoBusStop(s)) continue;
    // A stop with no pick-up time isn't a coach stop (Tenerife's "Guest to make own way").
    if (!s.pickup_time) continue;
    (out[s.island] ??= new Set()).add(s.resort.trim());
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v].sort()]));
}

/** Clean a submitted {date: resorts[]} map: valid dates on the show only, strings only. */
export function cleanSpecialNightBuses(raw: unknown, runDates: string[]): SpecialNightBuses {
  const out: SpecialNightBuses = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const allowed = new Set(runDates.map((d) => String(d).slice(0, 10)));
  for (const [day, resorts] of Object.entries(raw as Record<string, unknown>)) {
    if (!ISO_DAY.test(day) || !allowed.has(day) || !Array.isArray(resorts)) continue;
    out[day] = [...new Set(resorts.map((r) => String(r).trim()).filter(Boolean))].slice(0, 20);
  }
  return out;
}
