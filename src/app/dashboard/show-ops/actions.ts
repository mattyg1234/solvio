"use server";

import { billingPatchFromForm, composeBillingAddress, type PartnerBilling } from "@/lib/show-ops/partner-billing";
import { uploadBusinessLogo, validateLogoFile } from "@/lib/business-logo";
import { bookingRefSeries, isPartnerLinkToken, isUniqueViolation, nextBookingRefWithoutSession, partnerLinkUrl } from "@/lib/show-ops/partner-link";
import { sendShowOpsPartnerLinkEmail } from "@/lib/notifications/show-ops-emails";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { pushInvoiceToHoldedAction, syncHoldedInvoicesAction } from "@/app/dashboard/show-ops/actions-holded";
import { bookingExtrasSummary, invoiceSupplements } from "@/lib/show-ops/invoice-supplements";
import { collectPartnerPages } from "@/lib/show-ops/partner-analytics";
import { redirect, unstable_rethrow } from "next/navigation";

import { cookies } from "next/headers";

import {
  requireShowOpsContext,
  requireShowOpsAction,
  requireGlobalShowOpsAdmin,
  requirePartnerAdmin,
  requireShowOpsRole,
  requireShowOpsSellerContext,
  requireShowOpsStaffOrSeller,
  SHOW_OPS_WORKSPACE_COOKIE,
} from "@/lib/show-ops/access";
import {
  addDaysIso,
  applyNoShowBilling,
  arrivalFlagPatch,
  computeBookingMoney,
  hasPricingSnapshot,
  type ShowOpsPricingSnapshot,
  parsePaxCount,
  paymentStatusAfter,
  paxTotal,
  resolveArrivedPax,
  resolveNoShowCharge,
  formatShowOpsDoorTime,
  formatShowOpsMoney,
  round2,
  showOpsAmountDue,
} from "@/lib/show-ops/calc";
import { MAX_BUSES, parseSeatsByBus } from "@/lib/show-ops/bus-seats";
import { cancelReasonText, cancellationRequestWindow, cancelledChargeNote, parseCancelSource, showOpsTodayIso } from "@/lib/show-ops/cancellation";
import { normalisePartnerIslands } from "@/lib/show-ops/partners";
import { createShowOpsDepositCheckoutSession } from "@/lib/show-ops/deposit-checkout";
import {
  sendShowOpsHtmlEmail,
  sendShowOpsInvoiceEmail,
  sendShowOpsPaymentLinkEmail,
  sendShowOpsSellerInviteEmail,
} from "@/lib/notifications/show-ops-emails";
import { sendGuestTicket } from "@/lib/notifications/show-ops-guest-ticket";
import { canaryToday, guestFacingChanges } from "@/lib/show-ops/booking-changes";
import { getDeploymentSiteUrl } from "@/lib/deployment-site-url";
import { showOpsAllowedPages, SHOW_OPS_PAGE_KEYS } from "@/lib/show-ops/nav";
import { parseTicketTokenFromScan, showOpsTicketUrl } from "@/lib/show-ops/ticket-token";
import { saleBlockedForPartner, type CloseKind } from "@/lib/show-ops/calendar";
import { cleanSpecialNightBuses, parseStopRunsOn, specialNightPickups, stopRunsOnNight } from "@/lib/show-ops/bus";
import { showRunsOnDate } from "@/lib/show-ops/nights";
import { showOpsDayName } from "@/lib/show-ops/calc";
import { isReceptionPartner } from "@/lib/show-ops/partners";
import { CLOSE_SALE_EMAILS_ON, closeSaleCopy, closeSaleRecipients } from "@/lib/show-ops/close-sale";
import { isSaleStatusField, type SaleStatusField } from "@/lib/show-ops/sale-status";
import { filterShowOpsOutboundTo } from "@/lib/show-ops/outbound";
import { islandAllowed, parseMemberIslands, isGlobalShowOpsAdmin, assertWorkspaceOnlyStaffAccount } from "@/lib/show-ops/island-access";
import { calculateExtras, parseExtraSelections, sameExtraSelection, type ExtraSnapshot, type ShowExtra } from "@/lib/show-ops/extras";
import { applyTicketType, ticketBookingSnapshotPatch, ticketTransportAvailable, type ShowTicketType } from "@/lib/show-ops/ticket-types";
import { invitePartnerSeller, assertRemovableSeller } from "@/lib/show-ops/partner-invitations";
import { partnerBookingErrorMessage } from "@/lib/show-ops/partner-booking";
import { normaliseTableNumber, parseRoomTables } from "@/lib/show-ops/table-number";
import { genericSeedConfig, mhtSeedConfig, showOpsCurrencyFor, slugifyQuestionId, parseShowOpsConfig, brandingFromBusiness } from "@/lib/show-ops/config";
import {
  buildVerifactuPayload,
  formatInvoiceNumber,
  invoiceIsLocked,
  nextInvoiceSequence,
  recalcInvoiceLine,
  sumInvoiceLines,
} from "@/lib/show-ops/invoice";
import { submitVerifactuInvoice } from "@/lib/show-ops/verifactu";
import { paidOnBooking } from "@/lib/show-ops/booking-paid";
import { pushChannelAvailability } from "@/lib/show-ops/gyg-data";
import { loadRatePrices, loadRatePricesForProduct, loadSaleRateUnit, pickRatePrice, type RatePriceRow } from "@/lib/show-ops/rate-cards";
import { scanArrivalPlan, ticketIsForTonight, scanArrivalPlanWithCount } from "@/lib/show-ops/ticket-scan";
import { masterBulkTargets, masterBulkTickError, masterRowSaveTargets } from "@/lib/show-ops/master-bulk";
import {
  normaliseZone,
  parsePickupKind,
  parsePrivateAccommodation,
  privatePickupLabel,
  PRIVATE_ACCOMMODATION_LABELS,
  PRIVATE_HOTEL_OPTION,
  type PrivateAccommodation,
} from "@/lib/show-ops/private-pickup";
import { tidyPhone } from "@/lib/phone-country";
import { type ShowOpsBillingTier, type ShowOpsCurrency, type ShowOpsMemberRole, parseShowOpsPaymentMethod } from "@/lib/show-ops/types";
import type {
  ShowOpsBookingQuestion,
  ShowOpsBookingQuestionType,
  ShowOpsConfig,
  ShowOpsBillingMode,
  ShowOpsSalesChannel,
} from "@/lib/show-ops/types";

function revalidateShowOps() {
  revalidatePath("/dashboard/show-ops", "layout");
  revalidatePath("/dashboard/show-ops/master");
  revalidatePath("/dashboard/show-ops/calendar");
  revalidatePath("/dashboard/show-ops/outlook");
  revalidatePath("/dashboard/show-ops/door");
  revalidatePath("/partner");
}

function safeShowOpsNext(raw: string): string | null {
  const next = raw.trim();
  if (!next.startsWith("/dashboard/show-ops") && !next.startsWith("/partner")) return null;
  if (next.includes("://") || next.includes("\\") || next.includes("\n")) return null;
  return next;
}

const MASTER_TABS = new Set(["shows", "partners", "rates", "hotels", "stops"]);

function masterTabFromForm(formData: FormData, fallback: string) {
  const tab = String(formData.get("tab") ?? fallback).trim();
  return MASTER_TABS.has(tab) ? tab : fallback;
}

function redirectMaster(
  tab: string,
  opts?: { saved?: "1" | "bulk" | "exists"; created?: string; error?: string },
): never {
  const q = new URLSearchParams();
  q.set("tab", tab);
  if (opts?.saved) q.set("saved", opts.saved);
  if (opts?.created) q.set("created", opts.created);
  if (opts?.error) q.set("error", opts.error.slice(0, 180));
  redirect(`/dashboard/show-ops/master?${q.toString()}`);
}

export async function switchShowOpsWorkspaceAction(businessId: string): Promise<void> {
  const ctx = await requireShowOpsContext();
  const allowed = ctx.workspaces.some((w) => w.businessId === businessId);
  if (!allowed) throw new Error("You do not have access to that workspace.");
  const cookieStore = await cookies();
  cookieStore.set(SHOW_OPS_WORKSPACE_COOKIE, businessId, {
    path: "/",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 365,
  });
  revalidateShowOps();
  revalidatePath("/dashboard");
}

export async function enableShowOpsAction(formData: FormData): Promise<void> {
  const ctx = await requireGlobalShowOpsAdmin();
  const seedPreset = String(formData.get("seed_preset") ?? "generic");
  const displayName = String(formData.get("display_name") ?? ctx.business.name).trim();
  const locationsRaw = String(formData.get("locations") ?? "");
  const locations = locationsRaw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

  const config =
    seedPreset === "mht"
      ? mhtSeedConfig()
      : genericSeedConfig(locations.length ? locations : undefined);
  const { data: existing } = await ctx.supabase
    .from("businesses")
    .select("platform_capabilities")
    .eq("id", ctx.business.id)
    .maybeSingle();
  const prev =
    existing?.platform_capabilities && typeof existing.platform_capabilities === "object"
      ? (existing.platform_capabilities as Record<string, boolean>)
      : {};
  const caps = { ...prev, show_ops: true };

  const { error } = await ctx.supabase
    .from("businesses")
    .update({
      show_ops_enabled: true,
      show_ops_billing_tier: "finance",
      show_ops_config: config,
      show_ops_display_name: displayName || ctx.business.name,
      platform_capabilities: caps,
      updated_at: new Date().toISOString(),
    })
    .eq("id", ctx.business.id);

  if (error) throw new Error(error.message);
  revalidateShowOps();
  revalidatePath("/dashboard");
  redirect("/dashboard/show-ops");
}

type GuestTicketRow = Record<string, unknown>;

/** Booking row → guest ticket payload. Shared by create, resend and pick-up-change notifications. */
function guestTicketFromBooking(
  ctx: Awaited<ReturnType<typeof requireShowOpsContext>>,
  f: GuestTicketRow,
  opts?: { updated?: boolean; amended?: boolean },
) {
  const token = typeof f.ticket_token === "string" ? f.ticket_token : null;
  return {
    merchantName: ctx.branding.displayName,
    bookingRef: String(f.booking_ref ?? ""),
    guestName: String(f.guest_name ?? ""),
    guestEmail: (f.guest_email as string | null) ?? null,
    guestMobile: (f.guest_mobile as string | null) ?? null,
    showName: String(f.show_name ?? ""),
    extrasSummary: bookingExtrasSummary(f.extras_snapshot),
    showDate: String(f.show_date ?? ""),
    adults: Number(f.adults) || 0,
    children: Number(f.children) || 0,
    infants: Number(f.infants) || 0,
    hotelName: (f.hotel_name as string | null) ?? null,
    transportRequired: Boolean(f.transport_required),
    pickupStopName: (f.pickup_stop_name as string | null) ?? null,
    pickupTime: (f.pickup_time as string | null) ?? null,
    billingMode: String(f.billing_mode ?? "deposit"),
    totalCost: f.total_cost == null ? null : Number(f.total_cost),
    depositAmount: f.deposit_amount == null ? null : Number(f.deposit_amount),
    balanceRemaining: f.balance_remaining == null ? null : Number(f.balance_remaining),
    currency: showOpsCurrencyFor(ctx.config, (f as { island?: string | null }).island ?? null),
    dietaryNotes: (f.dietary_notes as string | null) ?? null,
    ticketUrl: token ? showOpsTicketUrl(getDeploymentSiteUrl(), token) : null,
    showTime: (f.ampm as string | null) ?? null,
    pickupKind: (f.pickup_kind as string | null) ?? null,
    privateZone: (f.private_zone as string | null) ?? null,
    updated: opts?.updated ?? false,
    amended: opts?.amended ?? false,
    island: (f as { island?: string | null }).island ?? null,
    logoUrl: ctx.branding.logoUrl ?? null,
    businessId: ctx.business.id,
    bookingId: typeof f.id === "string" ? f.id : null,
  };
}

const TICKET_FIELDS =
  "id,booking_ref,guest_name,guest_email,guest_mobile,show_name,show_date,ampm,adults,children,infants,hotel_name,transport_required,pickup_kind,private_zone,pickup_stop_name,pickup_time,billing_mode,total_cost,deposit_amount,balance_remaining,dietary_notes,cancelled_at,ticket_token,island,extras_snapshot";

/** Send (or re-send) one guest their ticket from the booking record. */
export async function resendGuestTicketAction(
  formData: FormData,
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const ctx = await requireShowOpsAction("booker", ["bookings", "door", "lists"]);
  const id = String(formData.get("booking_id") ?? "").trim();
  if (!id) return { ok: false, message: "Missing booking." };

  const { data: booking } = await ctx.supabase
    .from("show_bookings")
    .select(TICKET_FIELDS)
    .eq("id", id)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!booking) return { ok: false, message: "Booking not found." };
  if (booking.cancelled_at) return { ok: false, message: "This booking is cancelled." };
  if (!booking.guest_email && !booking.guest_mobile) {
    return { ok: false, message: "No email or mobile on this booking." };
  }

  const res = await sendGuestTicket(
    guestTicketFromBooking(ctx, booking as GuestTicketRow, { updated: String(formData.get("updated") ?? "") === "1" }),
  );
  const sent = [res.email?.ok ? "email" : null, res.sms?.ok ? "text" : null].filter(Boolean);
  if (!sent.length) {
    return { ok: false, message: res.email?.ok === false ? res.email.message : res.sms?.ok === false ? res.sms.message : "Nothing sent." };
  }
  revalidateShowOps();
  return { ok: true, message: `Ticket sent by ${sent.join(" and ")}.` };
}

export type TicketScanResult = {
  ok: boolean;
  alreadyIn: boolean;
  /** Lookup only: the door still has to choose a headcount and confirm. */
  needsHeadcount?: boolean;
  booked?: number;
  arrivedPax?: number;
  bookingId?: string;
  bookingRef?: string;
  guestName?: string;
  pax?: string;
  showName?: string;
  /** Richard, 21 Dec: the night's table, or null when unallocated (sit anywhere). */
  tableNumber?: string | null;
  /** The booking's office-list comment, shown on the scan pop-up. */
  comments?: string | null;
  /** Special meal text, when the booking has one. */
  dietary?: string | null;
  /** A ticket photo (partner voucher) is already on the booking. */
  hasTicketPhoto?: boolean;
  outstanding?: number;
  /** Joel, 20 Dec: money still to take at the Door, so the scan screen can offer Paid cash / Paid on card. */
  payDue?: boolean;
  /** The balance in the booking's own currency, e.g. "€34.00". */
  outstandingLabel?: string;
  currency?: ShowOpsCurrency;
  /** Rich, 20 Dec: a minus balance (guest overpaid after an amendment) the Door can hand back in cash. */
  refundDue?: boolean;
  /** The refund in the booking's own currency, e.g. "€49.00" (shown as a positive amount). */
  refundLabel?: string;
  /** Check-in only: how the balance was taken (or the refund given) with this scan. */
  paidWith?: "cash" | "card" | "refund_cash" | "split";
  arrivedAt?: string | null;
  showDate?: string;
  island?: string;
  message: string;
};

/** What a scanned ticket points at, before anything is written. */
async function loadScannedTicket(ctx: Awaited<ReturnType<typeof requireShowOpsContext>>, formData: FormData) {
  const token = parseTicketTokenFromScan(String(formData.get("scan") ?? ""));
  if (!token) return { ok: false as const, result: { ok: false, alreadyIn: false, message: "Not a valid ticket QR." } as TicketScanResult };
  const { data: booking } = await ctx.supabase
    .from("show_bookings")
    .select(
      "id,booking_ref,guest_name,show_name,show_date,island,cancelled_at,arrived_at,arrived_pax,adults,children,infants,total_cost,balance_remaining,billing_mode,supplier_id,invoice_id,no_show_charge,door_pay_method,legacy_id,table_number,office_comments,dietary_required,dietary_notes,no_show_proof_path",
    )
    .eq("ticket_token", token)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!booking) return { ok: false as const, result: { ok: false, alreadyIn: false, message: "Ticket not found for this workspace." } as TicketScanResult };
  if (booking.cancelled_at) return { ok: false as const, result: { ok: false, alreadyIn: false, message: `${booking.booking_ref} is cancelled.` } as TicketScanResult };
  const booked = paxTotal(booking.adults, booking.children, booking.infants);
  const outstanding = Number(booking.balance_remaining || 0);
  // Same rule as the Door list's pay buttons: deposit bookings with money owing and nothing taken yet.
  // Joel, 20 Dec: a booking amended up after a Door payment owes again, so offer the buttons again.
  const payDue = booking.billing_mode === "deposit" && outstanding > 0.009;
  const refundDue = booking.billing_mode === "deposit" && outstanding < -0.009;
  const currency = showOpsCurrencyFor(ctx.config, booking.island ?? null);
  const base = {
    bookingId: booking.id as string,
    bookingRef: booking.booking_ref as string,
    guestName: booking.guest_name as string,
    pax: `${booked} guest${booked === 1 ? "" : "s"}`,
    showName: booking.show_name as string,
    // Richard, 21 Dec: the table goes on the slip handed over at check-in; Matty: the office comment shows too.
    tableNumber: (booking.table_number as string | null) || null,
    comments: ((booking.office_comments as string | null) ?? "").trim() || null,
    // Joel, 1 Jan 2027: the pop-up can take the ticket photo before Cash / Card / All in.
    hasTicketPhoto: Boolean(booking.no_show_proof_path),
    dietary: booking.dietary_required
      ? ((booking.dietary_notes as string | null) ?? "").trim().replace(/^(yes|y|si|sí|true)$/i, "") || "Special meal (see comments)"
      : null,
    outstanding,
    payDue,
    outstandingLabel: formatShowOpsMoney(outstanding, currency),
    currency,
    refundDue,
    refundLabel: formatShowOpsMoney(Math.abs(outstanding), currency),
    showDate: booking.show_date as string,
    island: booking.island as string,
    booked,
    arrivedPax: booking.arrived_at ? Math.max(0, Math.trunc(Number(booking.arrived_pax ?? booked))) : 0,
  };
  // A ticket for another night is not admitted by a scan. The office can still mark the
  // party in by hand from the booking if they genuinely turned up on the wrong night.
  if (!ticketIsForTonight(String(booking.show_date)) && String(formData.get("allow_other_night") ?? "") !== "1") {
    return {
      ok: false as const,
      result: {
        ok: false,
        alreadyIn: false,
        ...base,
        message: `${booking.guest_name} · ${booking.booking_ref} is for ${booking.show_date}, not tonight. Not admitted.`,
      } as TicketScanResult,
    };
  }
  return { ok: true as const, booking, booked, outstanding, base };
}

/**
 * Joel (17 Sept): scan, choose how many turned up, confirm. Step one: what the
 * ticket is, with nothing written. The door then confirms a headcount.
 */
export async function lookupShowOpsTicketAction(formData: FormData): Promise<TicketScanResult> {
  const ctx = await requireShowOpsAction("booker", ["door", "lists"]);
  const loaded = await loadScannedTicket(ctx, formData);
  if (!loaded.ok) return loaded.result;
  const { booking, booked, base } = loaded;
  const plan = scanArrivalPlan({ booked, arrivedAt: booking.arrived_at, arrivedPax: booking.arrived_pax });
  if (plan.kind === "already_in") {
    return {
      ok: true,
      alreadyIn: true,
      ...base,
      arrivedAt: booking.arrived_at,
      message: `${booking.guest_name} · ${booking.booking_ref} already in${booking.arrived_at ? ` · ${formatShowOpsDoorTime(booking.arrived_at)}` : ""}${base.payDue ? ` · ${base.outstandingLabel} balance outstanding` : base.refundDue ? ` · refund due ${base.refundLabel}` : ""}.`,
    };
  }
  return {
    ok: true,
    alreadyIn: false,
    needsHeadcount: true,
    ...base,
    arrivedAt: booking.arrived_at,
    message: `${booking.guest_name} · ${booking.booking_ref} · ${base.pax} booked${base.arrivedPax ? ` · ${base.arrivedPax} already in` : ""}. How many turned up?`,
  };
}

/** Door scan: mark the party arrived — the whole party, or the headcount the door confirmed (`arrived_pax`). */
export async function checkInShowOpsTicketAction(formData: FormData): Promise<TicketScanResult> {
  const ctx = await requireShowOpsAction("booker", ["door", "lists"]);
  const loaded = await loadScannedTicket(ctx, formData);
  if (!loaded.ok) return loaded.result;
  const { booking, booked, base } = loaded;
  const pax = base.pax;
  // Joel, 20 Dec: "Paid cash" / "Paid on card" on the scan screen checks the party in
  // and takes the balance in one tap, so the queue doesn't wait while staff hunt the list.
  const payRaw = String(formData.get("pay_method") ?? "").trim();
  const payMethod =
    payRaw === "cash" || payRaw === "card" || payRaw === "refund_cash" || payRaw === "split" ? payRaw : null;
  if (payRaw && !payMethod) return { ok: false, alreadyIn: false, ...base, message: "Choose cash or card." };
  if (payMethod === "refund_cash" && !base.refundDue) {
    return { ok: false, alreadyIn: false, ...base, message: "No refund is due on this booking." };
  }
  if ((payMethod === "cash" || payMethod === "card" || payMethod === "split") && !base.payDue) {
    return { ok: false, alreadyIn: false, ...base, message: "Nothing to take at the Door on this booking." };
  }
  const split = payMethod === "split" ? parseDoorSplit(formData) : null;
  if (split && "error" in split) return { ok: false, alreadyIn: false, ...base, message: split.error };

  const chosenRaw = String(formData.get("arrived_pax") ?? "").trim();
  const plan = scanArrivalPlanWithCount(
    { booked, arrivedAt: booking.arrived_at, arrivedPax: booking.arrived_pax },
    chosenRaw === "" ? null : Number(chosenRaw),
  );
  if (plan.kind === "invalid") return { ok: false, alreadyIn: false, ...base, message: plan.message };
  if (plan.kind === "already_in") {
    // Party already in but still owing (e.g. confirmed in earlier without paying): take the money now.
    if (payMethod) {
      const paid = await takeDoorMoneyOnScan(ctx, booking, payMethod, split && !("error" in split) ? split.parts : null);
      if (!paid.ok) return { ok: false, alreadyIn: true, ...base, message: paid.message };
      revalidateShowOps();
      return {
        ok: true,
        alreadyIn: true,
        ...base,
        payDue: false,
        refundDue: false,
        paidWith: payMethod,
        arrivedAt: booking.arrived_at,
        message: `${booking.guest_name} · ${booking.booking_ref} already in · ${paid.phrase}.`,
      };
    }
    return {
      ok: true,
      alreadyIn: true,
      ...base,
      arrivedAt: booking.arrived_at,
      message: `${booking.guest_name} · ${booking.booking_ref} already in${booking.arrived_at ? ` · ${formatShowOpsDoorTime(booking.arrived_at)}` : ""}.`,
    };
  }

  const now = new Date().toISOString();
  const flags = arrivalFlagPatch(plan.arrivedPax, booked, now, booking.arrived_at);
  const decision = await arrivalNoShowDecisionPatch(ctx, booking, plan.arrivedPax, booked, now);
  // Conditional write: two phones scanning the same ticket cannot both report "first in".
  let update = ctx.supabase
    .from("show_bookings")
    .update({
      ...flags,
      ...decision,
      updated_at: now,
      updated_by: ctx.user.id,
      list_checked_by: ctx.user.id,
    })
    .eq("id", booking.id)
    .eq("business_id", ctx.business.id);
  update = plan.kind === "first" ? update.is("arrived_at", null) : update.eq("arrived_pax", booking.arrived_pax ?? 0);
  const { data: updated, error } = await update.select("id");
  if (error) return { ok: false, alreadyIn: false, message: error.message };
  if (!updated?.length) {
    // Someone else's scan landed first: report the party as in rather than claiming a second entry.
    const { data: fresh } = await ctx.supabase.from("show_bookings").select("arrived_at").eq("id", booking.id).maybeSingle();
    return {
      ok: true,
      alreadyIn: true,
      ...base,
      arrivedAt: fresh?.arrived_at ?? now,
      message: `${booking.guest_name} · ${booking.booking_ref} already in${fresh?.arrived_at ? ` · ${formatShowOpsDoorTime(fresh.arrived_at)}` : ""}.`,
    };
  }

  // The guests are in. Take the balance too when the door chose cash or card.
  let paidNote = "";
  let paidWith: "cash" | "card" | "refund_cash" | "split" | undefined;
  if (payMethod) {
    const paid = await takeDoorMoneyOnScan(ctx, booking, payMethod, split && !("error" in split) ? split.parts : null);
    if (!paid.ok) {
      revalidateShowOps();
      return {
        ok: false,
        alreadyIn: false,
        ...base,
        arrivedAt: now,
        message:
          payMethod === "refund_cash"
            ? `${booking.guest_name} is checked in, but the refund didn't save: ${paid.message} Ask the office to add the refund.`
            : `${booking.guest_name} is checked in, but the payment didn't save: ${paid.message} Use Paid cash / Paid on card on the list.`,
      };
    }
    paidNote = ` · ${paid.phrase}`;
    paidWith = payMethod;
  }

  revalidateShowOps();
  const payNote = paidNote
    ? paidNote
    : base.payDue
      ? ` · ${base.outstandingLabel} balance outstanding`
      : base.refundDue
        ? ` · refund due ${base.refundLabel}`
        : "";
  const who =
    plan.kind === "complete_party"
      ? `${plan.remaining} more guest${plan.remaining === 1 ? "" : "s"} (${plan.arrivedPax} of ${booked})`
      : plan.arrivedPax < booked
        ? `${plan.arrivedPax} of ${booked}`
        : pax;
  return {
    ok: true,
    alreadyIn: false,
    ...base,
    ...(paidWith ? { payDue: false, refundDue: false, paidWith } : {}),
    arrivedAt: now,
    message: `${booking.guest_name} · ${who} in at ${formatShowOpsDoorTime(now)} · ${booking.booking_ref}${base.tableNumber ? ` · Table ${base.tableNumber}` : ""}${payNote}`,
  };
}

type DoorPart = { method: "cash" | "card"; amount: number };

/** Split payment boxes: cash and card amounts, at least one above zero. Checked against the balance later. */
function parseDoorSplit(formData: FormData): { parts: DoorPart[] } | { error: string } {
  const read = (k: string) => {
    const t = String(formData.get(k) ?? "").trim().replace(/[€£\s]/g, "").replace(",", ".");
    return t ? round2(Number(t)) : 0;
  };
  const cash = read("cash_amount");
  const card = read("card_amount");
  if (!Number.isFinite(cash) || !Number.isFinite(card) || cash < 0 || card < 0) {
    return { error: "Type the cash and card amounts, e.g. 20 and 9." };
  }
  const parts: DoorPart[] = [];
  if (cash > 0) parts.push({ method: "cash", amount: cash });
  if (card > 0) parts.push({ method: "card", amount: card });
  if (!parts.length) return { error: "Type how much was paid by cash and by card." };
  return { parts };
}

async function takeDoorMoneyOnScan(
  ctx: Awaited<ReturnType<typeof requireShowOpsContext>>,
  booking: Parameters<typeof takeDoorPayments>[1],
  method: "cash" | "card" | "refund_cash" | "split",
  splitParts: DoorPart[] | null = null,
): Promise<{ ok: true; phrase: string } | { ok: false; message: string }> {
  if (method === "refund_cash") {
    const r = await giveDoorRefundOnScan(ctx, booking);
    return r.ok ? { ok: true, phrase: `${r.label} refunded cash` } : r;
  }
  const r = await takeDoorPayments(ctx, booking, method === "split" ? (splitParts ?? []) : method);
  return r.ok ? { ok: true, phrase: r.phrase } : r;
}

/**
 * Rich, 20 Dec: a guest with a minus balance (booking cut after they paid) gets the
 * difference back in cash at the Door. Stored as a minus cash row with a "Door ·"
 * note, so the monies sheet takes it off the night's cash. The database refund guard
 * is office-only for signed-in users, so this one insert uses the service role after
 * the Door access check above; the guard still caps it at what was overpaid, which
 * also stops a second phone refunding twice.
 */
async function giveDoorRefundOnScan(
  ctx: Awaited<ReturnType<typeof requireShowOpsContext>>,
  booking: Parameters<typeof takeDoorPayments>[1],
): Promise<{ ok: true; label: string } | { ok: false; message: string }> {
  const paidSum = await paidOnBooking(ctx.supabase, booking);
  const { balance } = paymentStatusAfter(Number(booking.total_cost), paidSum);
  if (!(balance < -0.009)) return { ok: false, message: "No refund is due on this booking." };
  const refund = round2(-balance);
  const { error } = await createSupabaseServiceRoleClient().from("show_booking_payments").insert({
    business_id: ctx.business.id,
    booking_id: booking.id,
    amount: -refund,
    method: "cash",
    created_by: ctx.user.id,
    note: "Door · refund cash",
  });
  if (error) {
    return {
      ok: false,
      message: /EXCEEDS_OVERPAID/.test(error.message) ? "The refund was already given." : error.message,
    };
  }
  return { ok: true, label: formatShowOpsMoney(refund, showOpsCurrencyFor(ctx.config, booking.island ?? null)) };
}

/**
 * The Door's Paid cash / Paid on card / Split, from the scan screen or the list:
 * the balance into the ledger with a "Door · …" note, so the monies sheet and
 * reports count it. A split must add up to the balance. door_pay_method is claimed
 * first, so two phones can't both take the money (a split records the bigger part).
 */
async function takeDoorPayments(
  ctx: Awaited<ReturnType<typeof requireShowOpsContext>>,
  booking: {
    id: string;
    island?: string | null;
    total_cost: number | string | null;
    balance_remaining: number | string | null;
    legacy_id?: string | number | null;
  },
  what: "cash" | "card" | DoorPart[],
): Promise<{ ok: true; label: string; phrase: string } | { ok: false; message: string }> {
  const paidSum = await paidOnBooking(ctx.supabase, booking);
  const { balance: outstanding } = paymentStatusAfter(Number(booking.total_cost), paidSum);
  if (!(outstanding > 0.009)) return { ok: false, message: "Nothing left to pay on this booking." };
  const currency = showOpsCurrencyFor(ctx.config, booking.island ?? null);
  const fmt = (n: number) => formatShowOpsMoney(n, currency);
  const isSplit = Array.isArray(what);
  const parts: DoorPart[] = isSplit ? what : [{ method: what, amount: round2(outstanding) }];
  if (isSplit) {
    const sum = round2(parts.reduce((n, p) => n + p.amount, 0));
    if (Math.abs(sum - outstanding) > 0.009) {
      return { ok: false, message: `Cash + card must add up to ${fmt(outstanding)} (they add up to ${fmt(sum)}).` };
    }
  }
  const main = [...parts].sort((a, b) => b.amount - a.amount)[0].method;
  const now = new Date().toISOString();
  // The database payment guard locks the booking and refuses more than is owed,
  // so two phones can't both take the same balance.
  let done = 0;
  for (const p of parts) {
    const { error } = await ctx.supabase.from("show_booking_payments").insert({
      business_id: ctx.business.id,
      booking_id: booking.id,
      amount: p.amount,
      method: p.method,
      created_by: ctx.user.id,
      note: `Door · ${isSplit ? "split" : "paid"} ${p.method}`,
    });
    if (error) {
      if (done === 0) {
        return {
          ok: false,
          message: /EXCEEDS_OUTSTANDING/.test(error.message) ? "That balance was already taken." : error.message,
        };
      }
      return { ok: false, message: `The cash part saved but the card part didn't (${error.message}). Ask the office to add it.` };
    }
    done += 1;
  }
  await ctx.supabase
    .from("show_bookings")
    .update({ door_pay_method: main, updated_at: now, updated_by: ctx.user.id, list_checked_by: ctx.user.id })
    .eq("id", booking.id)
    .eq("business_id", ctx.business.id);
  const phrase = parts.map((p) => `${fmt(p.amount)} ${p.method === "cash" ? "cash" : "card"}`).join(" + ");
  return { ok: true, label: fmt(outstanding), phrase: `paid ${phrase}` };
}

/** The signed-in person's own display name — drives "Welcome back, Joel" and the sidebar card. */
export async function updateShowOpsMyNameAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsContext();
  const fullName = String(formData.get("full_name") ?? "").trim();
  const { error } = await ctx.supabase
    .from("profiles")
    .update({ full_name: fullName || null })
    .eq("id", ctx.user.id);
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard", "layout");
  revalidateShowOps();
  return;
}

export async function updateShowOpsBrandingAction(formData: FormData): Promise<void> {
  const ctx = await requireGlobalShowOpsAdmin();
  // A new logo file replaces the stored one; no file keeps whatever is there.
  let logoUrl = ctx.business.show_ops_logo_url;
  const logoFile = formData.get("logo");
  if (logoFile instanceof File && logoFile.size > 0) {
    const logo = await validateLogoFile(logoFile);
    // Service role: the admin check above is the authorisation; storage policies are belt-and-braces.
    logoUrl = (await uploadBusinessLogo(createSupabaseServiceRoleClient().storage, ctx.business.id, logo)).publicUrl;
  }
  const { error } = await ctx.supabase
    .from("businesses")
    .update({
      show_ops_display_name: String(formData.get("display_name") ?? "").trim() || null,
      show_ops_logo_url: logoUrl,
      show_ops_primary_color: String(formData.get("primary_color") ?? "").trim() || null,
      show_ops_accent_color: String(formData.get("accent_color") ?? "").trim() || null,
      show_ops_custom_domain: String(formData.get("custom_domain") ?? "").trim().toLowerCase() || null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", ctx.business.id);
  if (error) throw new Error(error.message);
  revalidateShowOps();
  return;
}

function splitLines(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function updateShowOpsIslandsAction(formData: FormData): Promise<void> {
  const ctx = await requireGlobalShowOpsAdmin();
  const islands = splitLines(String(formData.get("islands") ?? ""));
  const config = { ...ctx.config, islands: islands.length ? islands : ctx.config.islands };
  const { error } = await ctx.supabase
    .from("businesses")
    .update({ show_ops_config: config, updated_at: new Date().toISOString() })
    .eq("id", ctx.business.id);
  if (error) throw new Error(error.message);
  revalidateShowOps();
  return;
}

/** Full ops customisation: labels, channels, dietary, custom booking questions. */
export async function updateShowOpsOpsConfigAction(formData: FormData): Promise<void> {
  const ctx = await requireGlobalShowOpsAdmin();
  const islands = splitLines(String(formData.get("islands") ?? ""));
  const partner_types = splitLines(String(formData.get("partner_types") ?? ""));
  const sales_channels = splitLines(String(formData.get("sales_channels") ?? ""));
  const dietary_options = splitLines(String(formData.get("dietary_options") ?? ""));
  const dietary_mode = String(formData.get("dietary_mode") ?? "free_text") === "options" ? "options" : "free_text";

  const qLabels = formData.getAll("q_label").map(String);
  const qTypes = formData.getAll("q_type").map(String);
  const qOptions = formData.getAll("q_options").map(String);
  const qIds = formData.getAll("q_id").map(String);
  const booking_questions: ShowOpsBookingQuestion[] = [];
  for (let i = 0; i < qLabels.length; i++) {
    const label = qLabels[i]?.trim();
    if (!label) continue;
    const type = (["text", "textarea", "select", "checkbox", "number"].includes(qTypes[i])
      ? qTypes[i]
      : "text") as ShowOpsBookingQuestionType;
    const id = (qIds[i]?.trim() || slugifyQuestionId(label)).slice(0, 40);
    const options = type === "select" ? splitLines(qOptions[i] || "") : undefined;
    booking_questions.push({
      id,
      label,
      type,
      required: String(formData.get(`q_required_${i}`) ?? "") === "1",
      options,
      show_on_office_list: String(formData.get(`q_office_list_${i}`) ?? "") === "1",
    });
  }

  const config = {
    ...ctx.config,
    islands: islands.length ? islands : ctx.config.islands,
    location_label: String(formData.get("location_label") ?? ctx.config.location_label).trim() || "Region",
    product_label: String(formData.get("product_label") ?? ctx.config.product_label).trim() || "Trip / ticket",
    partner_types: partner_types.length ? partner_types : ctx.config.partner_types,
    sales_channels: sales_channels.length ? sales_channels : ctx.config.sales_channels,
    dietary_mode,
    dietary_options,
    booking_questions,
    currency: (["eur", "gbp", "usd"].includes(String(formData.get("currency")))
      ? String(formData.get("currency"))
      : ctx.config.currency) as ShowOpsConfig["currency"],
    guest_stripe_enabled: String(formData.get("guest_stripe_enabled") ?? "") === "1",
    partner_stripe_enabled: ctx.config.partner_stripe_enabled,
    transport_supplement: (() => {
      const v = Number(formData.get("transport_supplement"));
      return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : ctx.config.transport_supplement;
    })(),
    invoice: {
      series: String(formData.get("invoice_series") ?? ctx.config.invoice.series).trim() || ctx.config.invoice.series,
      defaultVatRate: (() => {
        const v = Number(formData.get("invoice_vat_rate"));
        return Number.isFinite(v) && v >= 0 ? v : ctx.config.invoice.defaultVatRate;
      })(),
      pricesIncludeTax: (() => {
        const v = String(formData.get("invoice_prices_include_tax") ?? "");
        return v === "1" ? true : v === "0" ? false : ctx.config.invoice.pricesIncludeTax;
      })(),
      issuerName: String(formData.get("invoice_issuer_name") ?? "").trim(),
      issuerTaxId: String(formData.get("invoice_issuer_tax_id") ?? "").trim(),
      issuerAddress: String(formData.get("invoice_issuer_address") ?? "").trim(),
      taxLabel: String(formData.get("invoice_tax_label") ?? "").trim().slice(0, 12) || ctx.config.invoice.taxLabel,
      footerNote: String(formData.get("invoice_footer_note") ?? "").trim().slice(0, 600),
      thankYouName: String(formData.get("invoice_thank_you_name") ?? "").trim().slice(0, 60),
    },
  };

  const { error } = await ctx.supabase
    .from("businesses")
    .update({ show_ops_config: config, updated_at: new Date().toISOString() })
    .eq("id", ctx.business.id);
  if (error) throw new Error(error.message);
  revalidateShowOps();
  return;
}

async function nextRef(ctx: Awaited<ReturnType<typeof requireShowOpsContext>>): Promise<string> {
  const { data, error } = await ctx.supabase.rpc("show_ops_next_booking_ref", {
    p_business_id: ctx.business.id,
  });
  // Never fall back to a different numbering series: a booking with a made-up reference
  // breaks the MHT sequence Lanzasoft handed over. Fail loudly and let the desk retry.
  if (error || !data) {
    throw new Error(`Could not allocate a booking reference${error ? `: ${error.message}` : ""}. Try again.`);
  }
  return String(data);
}

/** A reference clash between two desks racing for the same number is retried with the next one. */
function isBookingRefClash(error: { code?: string; message?: string; details?: string } | null | undefined): boolean {
  return isUniqueViolation(error) && /booking_ref/i.test(`${error?.message ?? ""} ${error?.details ?? ""}`);
}

export async function upsertSupplierAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("admin", "partners");
  const tab = masterTabFromForm(formData, "partners");
  const id = String(formData.get("id") ?? "").trim();
  const emailRaw = String(formData.get("email") ?? "").trim().toLowerCase();
  if (emailRaw && !emailRaw.includes("@")) redirectMaster(tab, { error: "Supplier email looks invalid." });
  // Invoicing details: a NIF that is entered must be a real one (Holded and Verifactu reject the rest).
  const billing = billingPatchFromForm((k) => formData.get(k));
  if (!billing.ok) redirectMaster(tab, { error: billing.error });
  const row = {
    business_id: ctx.business.id,
    name: String(formData.get("name") ?? "").trim(),
    partner_type: String(formData.get("partner_type") ?? "agency").trim(),
    island: String(formData.get("island") ?? "").trim() || null,
    billing_mode: String(formData.get("billing_mode") ?? "deposit"),
    can_choose_billing_mode: formData.get("can_choose_billing_mode") === "1",
    deposit_percent: Number(formData.get("deposit_percent") ?? 30),
    invoice_nett_percent: Number(formData.get("invoice_nett_percent") ?? 100),
    email: emailRaw || null,
    ...(billing.ok ? billing.patch : {}),
    no_show_policy: resolveNoShowCharge(String(formData.get("no_show_policy") ?? ""), null),
    active: String(formData.get("active") ?? "1") === "1",
    updated_at: new Date().toISOString(),
  };
  if (row.name.length < 2) redirectMaster(tab, { error: "Supplier name required." });
  if (id) {
    const { error } = await ctx.supabase.from("show_suppliers").update(row).eq("id", id).eq("business_id", ctx.business.id);
    if (error) redirectMaster(tab, { error: error.message });
    revalidateShowOps();
    redirectMaster(tab, { saved: "1", created: id });
  }
  // Same name on another island is a different partner (names no longer carry TFS/ACE/LPA), so only
  // an active partner with this name on the same island counts as "already exists".
  const sameName = ctx.supabase
    .from("show_suppliers")
    .select("id")
    .eq("business_id", ctx.business.id)
    .eq("active", true)
    .ilike("name", row.name);
  const { data: existing } = await (row.island ? sameName.eq("island", row.island) : sameName.is("island", null))
    .limit(1)
    .maybeSingle();
  if (existing?.id) {
    revalidateShowOps();
    redirectMaster(tab, { saved: "exists", created: existing.id });
  }
  const { data, error } = await ctx.supabase.from("show_suppliers").insert(row).select("id").single();
  if (error) redirectMaster(tab, { error: error.message });
  revalidateShowOps();
  redirectMaster(tab, { saved: "1", created: data?.id });
}

export async function upsertProductAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("admin", "shows");
  const tab = masterTabFromForm(formData, "shows");
  const id = String(formData.get("id") ?? "").trim();
  const row = productRowFromForm(formData, ctx.business.id, "");
  if (!row.name || !row.island) redirectMaster(tab, { error: "Show name and island required." });
  if (id) {
    const { error } = await ctx.supabase.from("show_products").update(row).eq("id", id).eq("business_id", ctx.business.id);
    if (error) redirectMaster(tab, { error: error.message });
    revalidateShowOps();
    redirectMaster(tab, { saved: "1", created: id });
  }
  const { data: existing } = await ctx.supabase
    .from("show_products")
    .select("id")
    .eq("business_id", ctx.business.id)
    .eq("active", true)
    .eq("island", row.island)
    .ilike("name", row.name)
    .limit(1)
    .maybeSingle();
  if (existing?.id) {
    revalidateShowOps();
    redirectMaster(tab, { saved: "exists", created: existing.id });
  }
  const { data, error } = await ctx.supabase.from("show_products").insert(row).select("id").single();
  if (error) redirectMaster(tab, { error: error.message });
  revalidateShowOps();
  redirectMaster(tab, { saved: "1", created: data?.id });
}

/** "2026-12-24, 2026-12-31" / one per line → sorted unique ISO dates. Anything else is dropped. */
function parseDateList(raw: FormDataEntryValue | null): string[] {
  const out = new Set<string>();
  for (const part of String(raw ?? "").split(/[\s,;]+/)) {
    const d = part.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(new Date(`${d}T12:00:00Z`).getTime())) out.add(d);
  }
  return [...out].sort();
}

function productRowFromForm(formData: FormData, businessId: string, prefix: string) {
  const g = (k: string) => formData.get(prefix + k);
  const numOrNull = (k: string) => {
    const raw = String(g(k) ?? "").trim();
    return raw ? Number(raw) : null;
  };
  const run_dates = parseDateList(g("run_dates"));
  // Special-night bus choice (Joel, 21 Dec 2026). Only the show editor sends it.
  const busesRaw = g("extra_night_buses");
  let extraNightBuses: Record<string, string[]> | undefined;
  if (busesRaw != null) {
    try {
      extraNightBuses = cleanSpecialNightBuses(JSON.parse(String(busesRaw) || "{}"), run_dates ?? []);
    } catch {
      extraNightBuses = {};
    }
  }
  return {
    ...(extraNightBuses ? { extra_night_buses: extraNightBuses } : {}),
    business_id: businessId,
    name: String(g("name") ?? "").trim(),
    island: String(g("island") ?? "").trim(),
    ticket_type: String(g("ticket_type") ?? "standard").trim(),
    adult_price: Number(g("adult_price") ?? 0),
    child_price: Number(g("child_price") ?? 0),
    infant_price: Number(g("infant_price") ?? 0),
    adult_price_no_transport: null,
    child_price_no_transport: null,
    infant_price_no_transport: null,
    transport_available: String(g("transport_available") ?? (prefix ? "" : "1")) === "1",
    show_time: String(g("show_time") ?? "").trim() || null,
    run_weekdays: (() => {
      const days = formData
        .getAll(prefix + "run_weekday")
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
      return days.length ? [...new Set(days)].sort((a, b) => a - b) : null;
    })(),
    run_dates,
    dark_dates: parseDateList(g("dark_dates")),
    capacity: numOrNull("capacity"),
    active: String(g("active") ?? (prefix ? "" : "1")) === "1",
    updated_at: new Date().toISOString(),
  };
}

export async function applyMasterProductsBulkAction(formData: FormData): Promise<void> {
  formData.set("intent", "bulk");
  return saveMasterProductsAction(formData);
}

export async function saveMasterProductsAllAction(formData: FormData): Promise<void> {
  formData.set("intent", "save_all");
  return saveMasterProductsAction(formData);
}

export async function saveMasterProductOneAction(productId: string, formData: FormData): Promise<void> {
  formData.set("intent", `save:${productId}`);
  return saveMasterProductsAction(formData);
}

export async function repriceUninvoicedBoundAction(productId: string, formData: FormData): Promise<void> {
  formData.set("product_id", productId);
  return repriceUninvoicedForProductAction(formData);
}

export async function saveMasterProductsAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("admin", "shows");
  const intent = String(formData.get("intent") ?? "");
  const ids = formData.getAll("product_ids").map(String).filter(Boolean);
  const ticked = formData.getAll("ticked").map(String).filter(Boolean);
  const tab = String(formData.get("tab") ?? "shows");

  if (intent === "bulk") {
    const target = masterBulkTargets(ticked, ids);
    const tickError = masterBulkTickError(target);
    if (tickError) throw new Error(tickError);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    const island = String(formData.get("bulk_island") ?? "").trim();
    if (island) patch.island = island;
    const ticketType = String(formData.get("bulk_ticket_type") ?? "").trim();
    if (ticketType) patch.ticket_type = ticketType;
    for (const key of ["adult_price", "child_price", "infant_price", "capacity"] as const) {
      const raw = String(formData.get(`bulk_${key}`) ?? "").trim();
      if (raw) patch[key] = Number(raw);
    }
    const transport = String(formData.get("bulk_transport") ?? "");
    if (transport === "1" || transport === "0") patch.transport_available = transport === "1";
    const active = String(formData.get("bulk_active") ?? "");
    if (active === "1" || active === "0") patch.active = active === "1";
    if (Object.keys(patch).length <= 1) throw new Error("Fill at least one bulk field to apply.");
    const { error } = await ctx.supabase
      .from("show_products")
      .update(patch)
      .eq("business_id", ctx.business.id)
      .in("id", target);
    if (error) throw new Error(error.message);
    revalidateShowOps();
    redirect(`/dashboard/show-ops/master?tab=${encodeURIComponent(tab)}&saved=bulk`);
  }

  const one = intent.startsWith("save:") ? intent.slice(5) : "";
  if (one && !ids.includes(one)) throw new Error("That show is not on this list.");
  const toSave = masterRowSaveTargets(intent, ids);
  if (!toSave.length) throw new Error("Nothing to save.");
  for (const id of toSave) {
    const row = productRowFromForm(formData, ctx.business.id, `${id}::`);
    if (!row.name || !row.island) throw new Error("Show name and island required.");
    const { error } = await ctx.supabase
      .from("show_products")
      .update(row)
      .eq("id", id)
      .eq("business_id", ctx.business.id);
    if (error) throw new Error(error.message);
  }
  revalidateShowOps();
  redirect(`/dashboard/show-ops/master?tab=${encodeURIComponent(tab)}&saved=1`);
}

export async function applyMasterSuppliersBulkAction(formData: FormData): Promise<void> {
  formData.set("intent", "bulk");
  return saveMasterSuppliersAction(formData);
}

export async function saveMasterSuppliersAllAction(formData: FormData): Promise<void> {
  formData.set("intent", "save_all");
  return saveMasterSuppliersAction(formData);
}

export async function saveMasterSupplierOneAction(supplierId: string, formData: FormData): Promise<void> {
  formData.set("intent", `save:${supplierId}`);
  return saveMasterSuppliersAction(formData);
}

export async function saveMasterSuppliersAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("admin", "partners");
  const intent = String(formData.get("intent") ?? "");
  const ids = formData.getAll("supplier_id").map(String).filter(Boolean);
  const ticked = formData.getAll("ticked").map(String).filter(Boolean);
  const tab = String(formData.get("tab") ?? "partners");

  if (intent === "bulk") {
    const target = masterBulkTargets(ticked, ids);
    const tickError = masterBulkTickError(target);
    if (tickError) throw new Error(tickError);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    const billing = String(formData.get("bulk_billing_mode") ?? "").trim();
    if (billing) patch.billing_mode = billing;
    const deposit = String(formData.get("bulk_deposit_percent") ?? "").trim();
    if (deposit) patch.deposit_percent = Number(deposit);
    const nett = String(formData.get("bulk_invoice_nett_percent") ?? "").trim();
    if (nett) patch.invoice_nett_percent = Number(nett);
    const noShow = String(formData.get("bulk_no_show_policy") ?? "").trim();
    if (noShow === "charge" || noShow === "write_off") patch.no_show_policy = noShow;
    const active = String(formData.get("bulk_active") ?? "");
    if (active === "1" || active === "0") patch.active = active === "1";
    const addIsland = String(formData.get("bulk_add_island") ?? "").trim();
    if (Object.keys(patch).length <= 1 && !addIsland) throw new Error("Fill at least one bulk field to apply.");
    if (Object.keys(patch).length > 1) {
      const { error } = await ctx.supabase
        .from("show_suppliers")
        .update(patch)
        .eq("business_id", ctx.business.id)
        .in("id", target);
      if (error) throw new Error(error.message);
    }
    if (addIsland) {
      // Adds the location alongside whatever the partner already sells; a partner on All is left alone.
      const { data: rows, error: readError } = await ctx.supabase
        .from("show_suppliers")
        .select("id,island")
        .eq("business_id", ctx.business.id)
        .in("id", target);
      if (readError) throw new Error(readError.message);
      for (const row of rows ?? []) {
        const current = String(row.island ?? "").split(",").map((x) => x.trim()).filter(Boolean);
        if (current.some((x) => x.toUpperCase() === "ALL") || current.includes(addIsland)) continue;
        const { error } = await ctx.supabase
          .from("show_suppliers")
          .update({ island: normalisePartnerIslands([...current, addIsland]), updated_at: new Date().toISOString() })
          .eq("id", row.id)
          .eq("business_id", ctx.business.id);
        if (error) throw new Error(error.message);
      }
    }
    revalidateShowOps();
    redirect(`/dashboard/show-ops/master?tab=${encodeURIComponent(tab)}&saved=bulk`);
  }

  const one = intent.startsWith("save:") ? intent.slice(5) : "";
  if (one && !ids.includes(one)) throw new Error("That partner is not on this list.");
  const toSave = masterRowSaveTargets(intent, ids);
  if (!toSave.length) throw new Error("Nothing to save.");
  for (const id of toSave) {
    const p = `${id}::`;
    const row = {
      name: String(formData.get(p + "name") ?? "").trim(),
      partner_type: String(formData.get(p + "partner_type") ?? "agency").trim(),
      island: normalisePartnerIslands(formData.getAll(p + "island").map(String)),
      can_choose_billing_mode: String(formData.get(p + "can_choose_billing_mode") ?? "") === "1",
      billing_mode: String(formData.get(p + "billing_mode") ?? "deposit"),
      deposit_percent: Number(formData.get(p + "deposit_percent") ?? 30),
      invoice_nett_percent: Number(formData.get(p + "invoice_nett_percent") ?? 100),
      no_show_policy: resolveNoShowCharge(String(formData.get(p + "no_show_policy") ?? ""), null),
      sale_rate_id: String(formData.get(p + "sale_rate_id") ?? "").trim() || null,
      invoice_rate_id: String(formData.get(p + "invoice_rate_id") ?? "").trim() || null,
      email: (() => {
        const raw = String(formData.get(p + "email") ?? "").trim().toLowerCase();
        if (!raw) return null;
        if (raw && !raw.includes("@")) throw new Error("Supplier email looks invalid.");
        return raw || null;
      })(),
      ...(() => {
        const billing = billingPatchFromForm((k) => formData.get(k), p);
        if (!billing.ok) throw new Error(billing.error);
        return billing.patch;
      })(),
      active: String(formData.get(p + "active") ?? "") === "1",
      updated_at: new Date().toISOString(),
    };
    if (row.name.length < 2) throw new Error("Supplier name required.");
    const { error } = await ctx.supabase
      .from("show_suppliers")
      .update(row)
      .eq("id", id)
      .eq("business_id", ctx.business.id);
    if (error) throw new Error(error.message);
  }
  // A partner linked to Holded keeps its Holded contact in step: best effort, the Hub save already stands.
  let holdedNote = "";
  if (one) {
    const { data: linked } = await ctx.supabase.from("show_suppliers").select("holded_contact_id").eq("id", one).eq("business_id", ctx.business.id).maybeSingle();
    if (linked?.holded_contact_id) {
      const { holdedClientFor, safeHoldedMessage, sendPartnerToHolded } = await import("@/lib/show-ops/holded-partner-sync");
      try {
        const client = await holdedClientFor(ctx);
        if (client) {
          const res = await sendPartnerToHolded(ctx, client, one);
          holdedNote = res.ok ? "ok" : res.message;
        }
      } catch (err) {
        holdedNote = safeHoldedMessage(err);
      }
    }
  }
  revalidateShowOps();
  redirect(`/dashboard/show-ops/master?tab=${encodeURIComponent(tab)}&saved=1${holdedNote ? `&holded=${encodeURIComponent(holdedNote)}` : ""}`);
}

export type ShowOpsNightLoad = {
  island: string;
  show_name: string;
  seats_ordered: number | null;
  bus_pax: number;
  bus_free: number | null;
  show_pax: number;
  show_adults: number;
  show_children: number;
  show_infants: number;
  capacity: number | null;
  show_free: number | null;
  close_kind: CloseKind | null;
};

/** Live night stats for the booking cockpit: bus load for the island-night + pax vs capacity for the show. */
export async function getNightLoadAction(
  productId: string,
  showDate: string,
): Promise<{ ok: true; load: ShowOpsNightLoad } | { ok: false; message: string }> {
  const ctx = await requireShowOpsStaffOrSeller();
  const date = showDate.trim();
  if (!productId.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, message: "Pick a show and date." };

  const { createSupabaseServiceRoleClient } = await import("@/lib/supabase/server");
  const db = createSupabaseServiceRoleClient();

  const { data: product } = await ctx.supabase
    .from("show_products")
    .select("id,name,island,capacity")
    .eq("id", productId.trim())
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (product && !islandAllowed(ctx.allowedIslands, product.island)) return { ok: false, message: "You do not have access to this island." };
  if (!product) return { ok: false, message: "Show not found." };

  const [{ data: bookings }, { data: order }, { data: closes }] = await Promise.all([
    collectPartnerPages<{ adults: number; children: number; infants: number; transport_required: boolean; product_id: string | null; island: string }>(async (offset, limit) => {
      const { data, error } = await db.from("show_bookings")
        .select("adults,children,infants,transport_required,product_id,island")
        .eq("business_id", ctx.business.id).eq("show_date", date).is("cancelled_at", null)
        .order("id").range(offset, offset + limit - 1);
      if (error) throw new Error("Could not check current capacity. Please retry.");
      return data ?? [];
    }).then((data) => ({ data })),
    db
      .from("show_bus_orders")
      .select("seats_ordered")
      .eq("business_id", ctx.business.id)
      .eq("show_date", date)
      .eq("island", product.island)
      .maybeSingle(),
    db
      .from("show_night_closes")
      .select("product_id,close_kind")
      .eq("business_id", ctx.business.id)
      .eq("show_date", date)
      .eq("island", product.island),
  ]);

  let busPax = 0;
  let showPax = 0;
  let showAdults = 0;
  let showChildren = 0;
  let showInfants = 0;
  for (const b of bookings ?? []) {
    const pax = paxTotal(b.adults, b.children, b.infants);
    if (b.transport_required && b.island === product.island) busPax += pax;
    if (b.product_id === product.id) {
      showPax += pax;
      showAdults += Number(b.adults) || 0;
      showChildren += Number(b.children) || 0;
      showInfants += Number(b.infants) || 0;
    }
  }
  const seats = order ? Number(order.seats_ordered) : null;
  const capacity = product.capacity == null ? null : Number(product.capacity);
  return {
    ok: true,
    load: {
      island: product.island,
      show_name: product.name,
      seats_ordered: seats,
      bus_pax: busPax,
      bus_free: seats == null ? null : seats - busPax,
      show_pax: showPax,
      show_adults: showAdults,
      show_children: showChildren,
      show_infants: showInfants,
      capacity,
      show_free: capacity == null ? null : capacity - showPax,
      close_kind: saleBlockedForPartner(
        (closes ?? []).map((c) => ({
          show_date: date,
          island: product.island,
          product_id: c.product_id,
          close_kind: c.close_kind as CloseKind,
        })),
        { showDate: date, island: product.island, productId: product.id },
      )
        ? "full"
        : ((closes ?? []).find((c) => c.product_id === product.id || c.product_id == null)?.close_kind as CloseKind | null) ??
          null,
    },
  };
}

export async function repriceUninvoicedForProductAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("admin", "shows");
  const productId = String(formData.get("product_id") ?? "").trim();
  if (!productId) throw new Error("Show required.");

  const { data: product } = await ctx.supabase
    .from("show_products")
    .select("*")
    .eq("id", productId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!product) throw new Error("Show not found.");

  const { data: bookings } = await ctx.supabase
    .from("show_bookings")
    .select(
      "id,legacy_id,ticket_type_id,extras_snapshot,adults,children,infants,supplier_id,transport_required,billing_mode,invoice_id,cancelled_at,total_cost,balance_remaining,pricing_snapshot",
    )
    .eq("business_id", ctx.business.id)
    .eq("product_id", productId)
    .is("invoice_id", null)
    .is("legacy_id", null) // imported Lanzasoft bookings keep the money they were sold at
    .is("cancelled_at", null);

  const supplierIds = [...new Set((bookings ?? []).map((b) => b.supplier_id).filter(Boolean))] as string[];
  const { data: suppliers } = supplierIds.length
    ? await ctx.supabase.from("show_suppliers").select("*").eq("business_id", ctx.business.id).in("id", supplierIds)
    : { data: [] as Array<Record<string, unknown>> };
  const supplierById = new Map((suppliers ?? []).map((s) => [s.id as string, s]));
  const { data: ticketTypes, error: typesError } = await ctx.supabase.from("show_ticket_types").select("*").eq("business_id", ctx.business.id).eq("product_id", productId);
  if (typesError) throw new Error("Could not load ticket prices. Nothing repriced.");
  const byTicketType = new Map((ticketTypes ?? []).map((t) => [t.id, t as ShowTicketType]));
  if ((bookings ?? []).some((b) => b.ticket_type_id && !byTicketType.has(b.ticket_type_id))) throw new Error("A booking has an unavailable ticket type. Review it before repricing.");
  const { data: extrasCatalogue, error: extrasError } = await ctx.supabase.from("show_extras").select("*").eq("business_id", ctx.business.id).eq("product_id", productId);
  if (extrasError) throw new Error("Could not load extras. Nothing repriced.");
  const repricedExtras = new Map((bookings ?? []).map((b) => {
    const supplier = b.supplier_id ? supplierById.get(b.supplier_id) : null;
    return [b.id, calculateExtras((extrasCatalogue ?? []) as ShowExtra[], (b.extras_snapshot ?? []).map((line: ExtraSnapshot) => ({ id: line.id, quantity: line.charge_basis === "quantity" ? line.quantity : 1 })), b.adults + b.children + b.infants, Number(supplier?.invoice_nett_percent ?? 100), { allowArchived: true })];
  }));
  const now = new Date().toISOString();
  const rateCards = await loadRatePricesForProduct(
    ctx.supabase,
    ctx.business.id,
    (suppliers ?? []).map((s) => String(s.sale_rate_id ?? "")).filter(Boolean),
    productId,
  );

  for (const b of bookings ?? []) {
    const supplier = b.supplier_id ? supplierById.get(b.supplier_id) ?? null : null;
    const pricedProduct = applyTicketType(product as import("@/lib/show-ops/types").ShowProduct, b.ticket_type_id ? byTicketType.get(b.ticket_type_id)! : null);
    const extras = repricedExtras.get(b.id) ?? [];
    const saleCard = supplier?.sale_rate_id ? rateCards.get(String(supplier.sale_rate_id)) ?? null : null;
    const money = computeBookingMoney({
      extras,
      adults: b.adults,
      children: b.children,
      infants: b.infants,
      product: pricedProduct as never,
      supplier: supplier as never,
      transportRequired: Boolean(b.transport_required),
      transportSupplement: ctx.config.transport_supplement,
      rateCard: saleCard ? pickRatePrice(saleCard.rows, productId, Boolean(b.transport_required), saleCard.card) : null,
      roundUpDeposit: Boolean((b.pricing_snapshot as ShowOpsPricingSnapshot | null)?.deposit_round_up),
    });
    const patch: Record<string, unknown> = {
      show_name: pricedProduct.name,
      ticket_type_name: b.ticket_type_id ? byTicketType.get(b.ticket_type_id)!.name : null,
      pricing_snapshot: { ...money.pricing_snapshot, priced_at: now },
      island: product.island,
      total_cost: money.total_cost,
      deposit_amount: money.deposit_amount,
      nett_total: money.nett_total,
      adult_nett_total: money.adult_nett_total,
      child_nett_total: money.child_nett_total,
      infant_nett_total: money.infant_nett_total,
      extras_snapshot: extras,
      billing_mode: money.billing_mode,
      updated_at: now,
      updated_by: ctx.user.id,
    };
    if (money.billing_mode === "deposit") {
      const paid = await paidOnBooking(ctx.supabase, b);
      const next = paymentStatusAfter(money.total_cost, paid);
      patch.balance_remaining = next.balance;
      patch.payment_status = next.payment_status;
    } else {
      patch.balance_remaining = 0;
      patch.payment_status = "n_a";
    }
    const { error } = await ctx.supabase
      .from("show_bookings")
      .update(patch)
      .eq("id", b.id)
      .eq("business_id", ctx.business.id)
      .is("invoice_id", null);
    if (error) throw new Error(error.message);
  }
  revalidateShowOps();
}

/** http(s) links only; anything else is dropped rather than printed on the run sheet. */
function cleanHttpUrl(raw: unknown): string | null {
  const v = String(raw ?? "").trim();
  if (!v) return null;
  return /^https?:\/\/\S+$/i.test(v) ? v.slice(0, 2000) : null;
}

export async function upsertBusStopAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("admin", "hotels");
  const id = String(formData.get("id") ?? "").trim();
  const pickup = String(formData.get("pickup_time") ?? "").trim();
  const row = {
    business_id: ctx.business.id,
    island: String(formData.get("island") ?? "").trim(),
    resort: String(formData.get("resort") ?? "").trim(),
    stop_name: String(formData.get("stop_name") ?? "").trim(),
    pickup_time: pickup || null,
    sort_order: Number(formData.get("sort_order") ?? 0),
    guide_notes: String(formData.get("guide_notes") ?? "").trim() || null,
    updated_at: new Date().toISOString(),
  } as {
    business_id: string;
    island: string;
    resort: string;
    stop_name: string;
    pickup_time: string | null;
    sort_order: number;
    guide_notes: string | null;
    active: boolean;
    updated_at: string;
    runs_on?: string | null;
    map_url?: string | null;
    photo_url?: string | null;
    bus_no?: number;
  };
  if (formData.has("bus_no")) {
    row.bus_no = Math.min(4, Math.max(1, Math.trunc(Number(formData.get("bus_no")) || 1)));
  }
  if (formData.has("runs_on")) {
    row.runs_on = String(formData.get("runs_on") ?? "").trim() || null;
  }
  // Map / photo links only move when the form that carries them is the one saving
  // (the bus-board time form does not, so it never wipes them).
  if (formData.has("map_url")) row.map_url = cleanHttpUrl(formData.get("map_url"));
  if (formData.has("photo_url")) row.photo_url = cleanHttpUrl(formData.get("photo_url"));
  const tab = masterTabFromForm(formData, "hotels");
  // The Bus board opens this form in place; send it back there rather than to the master page.
  const nextRaw = String(formData.get("next") ?? "").trim();
  const nextPath = nextRaw.startsWith("/dashboard/show-ops/") && !nextRaw.includes("//") ? nextRaw : null;
  const back = (opts?: { saved?: "1" | "bulk" | "exists"; created?: string; error?: string }): never => {
    if (!nextPath) redirectMaster(tab, opts);
    const url = new URL(nextPath, "http://x");
    if (opts?.saved) url.searchParams.set("saved", opts.saved);
    if (opts?.created) url.searchParams.set("created", opts.created);
    if (opts?.error) url.searchParams.set("error", opts.error.slice(0, 180));
    redirect(`${url.pathname}${url.search}`);
  };
  if (!row.island || !row.resort || !row.stop_name) back({ error: "Island, resort and stop required." });
  row.active = id ? formData.get("active") === "1" : formData.get("active") !== "0";
  if (id) {
    const { data: before } = await ctx.supabase
      .from("show_bus_stops")
      .select("pickup_time")
      .eq("id", id)
      .eq("business_id", ctx.business.id)
      .maybeSingle();
    const timeChanged = (before?.pickup_time ?? null) !== row.pickup_time;

    const { error } = await ctx.supabase.from("show_bus_stops").update(row).eq("id", id).eq("business_id", ctx.business.id);
    if (error) back({ error: error.message });
    const label = `${row.resort} · ${row.stop_name}`;
    await ctx.supabase
      .from("show_bookings")
      .update({ pickup_stop_name: label, pickup_time: row.pickup_time, updated_at: row.updated_at })
      .eq("business_id", ctx.business.id)
      .eq("pickup_stop_id", id);

    // Opt-in: tell guests still to travel that their pick-up moved. Future dates only, never the past.
    if (timeChanged && String(formData.get("notify_guests") ?? "") === "1") {
      const todayIso = new Date().toISOString().slice(0, 10);
      const { data: affected } = await ctx.supabase
        .from("show_bookings")
        .select(TICKET_FIELDS)
        .eq("business_id", ctx.business.id)
        .eq("pickup_stop_id", id)
        .gte("show_date", todayIso)
        .is("cancelled_at", null)
        .limit(300);
      // Sent after the response so the save returns at once, however many guests are on the stop.
      after(async () => {
        for (const b of affected ?? []) {
          if (!b.guest_email && !b.guest_mobile) continue;
          await sendGuestTicket(guestTicketFromBooking(ctx, b as GuestTicketRow, { updated: true }));
        }
      });
    }
  } else {
    const { data, error } = await ctx.supabase.from("show_bus_stops").insert(row).select("id").single();
    if (error) back({ error: error.message });
    revalidateShowOps();
    back({ saved: "1", created: data?.id });
  }
  revalidateShowOps();
  back({ saved: "1", created: id });
}

export async function nudgeBusStopAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("admin", "hotels");
  const id = String(formData.get("id") ?? "").trim();
  const dir = String(formData.get("dir") ?? "") === "up" ? -1 : 1;
  if (!id) throw new Error("Stop required.");

  const { data: current } = await ctx.supabase
    .from("show_bus_stops")
    .select("id,island,sort_order")
    .eq("id", id)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!current) throw new Error("Stop not found.");

  const { data: siblings } = await ctx.supabase
    .from("show_bus_stops")
    .select("id,sort_order")
    .eq("business_id", ctx.business.id)
    .eq("island", current.island)
    .order("sort_order")
    .order("stop_name");
  const list = siblings ?? [];
  const idx = list.findIndex((s) => s.id === id);
  const swapWith = list[idx + dir];
  if (idx < 0 || !swapWith) {
    revalidateShowOps();
    return;
  }

  const a = Number(current.sort_order);
  const b = Number(swapWith.sort_order);
  const now = new Date().toISOString();
  await ctx.supabase
    .from("show_bus_stops")
    .update({ sort_order: b, updated_at: now })
    .eq("id", current.id)
    .eq("business_id", ctx.business.id);
  await ctx.supabase
    .from("show_bus_stops")
    .update({ sort_order: a, updated_at: now })
    .eq("id", swapWith.id)
    .eq("business_id", ctx.business.id);
  revalidateShowOps();
}

export async function reorderBusStopsAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("admin", "hotels");
  const island = String(formData.get("island") ?? "").trim();
  const ids = String(formData.get("ordered_ids") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!island || !ids.length) throw new Error("Stop order required.");
  const now = new Date().toISOString();
  await Promise.all(
    ids.map((id, i) =>
      ctx.supabase
        .from("show_bus_stops")
        .update({ sort_order: (i + 1) * 10, updated_at: now })
        .eq("id", id)
        .eq("business_id", ctx.business.id)
        .eq("island", island),
    ),
  );
  revalidateShowOps();
}

export async function setBookingPickupAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("booker", ["bookings", "lists", "buses"]);
  const bookingId = String(formData.get("booking_id") ?? "").trim();
  const stopId = String(formData.get("pickup_stop_id") ?? "").trim();
  if (!bookingId) throw new Error("Booking required.");

  const { data: booking } = await ctx.supabase
    .from("show_bookings")
    .select("id,cancelled_at,transport_required,pickup_kind")
    .eq("id", bookingId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!booking) throw new Error("Booking not found.");
  if (booking.cancelled_at) throw new Error("Cancelled bookings stay off the bus list.");
  // The quick setter moves an existing bus passenger between stops. Putting an own-way or
  // private-pickup guest on a bus changes what they pay, so that goes through Edit booking.
  if (stopId && (!booking.transport_required || (booking.pickup_kind && booking.pickup_kind !== "bus"))) {
    throw new Error("This booking has no bus. Use Edit booking to add transport so the price and supplement update.");
  }

  if (!stopId) {
    await ctx.supabase
      .from("show_bookings")
      .update({
        pickup_stop_id: null,
        pickup_stop_name: null,
        pickup_time: null,
        updated_at: new Date().toISOString(),
        updated_by: ctx.user.id,
      })
      .eq("id", bookingId)
      .eq("business_id", ctx.business.id);
    revalidateShowOps();
    return;
  }

  const { data: stop } = await ctx.supabase
    .from("show_bus_stops")
    .select("id,resort,stop_name,pickup_time")
    .eq("id", stopId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!stop) throw new Error("Stop not found — nothing was deleted.");

  await ctx.supabase
    .from("show_bookings")
    .update({
      pickup_stop_id: stop.id,
      pickup_stop_name: `${stop.resort} · ${stop.stop_name}`,
      pickup_time: stop.pickup_time,
      transport_required: true,
      updated_at: new Date().toISOString(),
      updated_by: ctx.user.id,
    })
    .eq("id", bookingId)
    .eq("business_id", ctx.business.id);
  revalidateShowOps();
}

export async function markListFlagAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("booker", ["door", "lists"]);
  const bookingId = String(formData.get("booking_id") ?? "").trim();
  const flag = String(formData.get("flag") ?? "").trim();
  if (!bookingId) throw new Error("Booking required.");

  const { data: booking } = await ctx.supabase
    .from("show_bookings")
    .select("id,island,legacy_id,cancelled_at,arrived_at,arrived_pax,door_pay_method,no_show,billing_mode,total_cost,balance_remaining,adults,children,infants,supplier_id,invoice_id,no_show_charge")
    .eq("id", bookingId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!booking) throw new Error("Booking not found.");
  if (booking.cancelled_at) throw new Error("This booking is cancelled.");

  const now = new Date().toISOString();
  const booked = paxTotal(booking.adults, booking.children, booking.infants);
  const patch: Record<string, unknown> = {
    updated_at: now,
    updated_by: ctx.user.id,
    list_checked_by: ctx.user.id,
  };
  if (flag === "refund_cash") {
    // Rich/Joel, 20 Dec: give a refund due back in cash from the Door card too, not only the scan.
    const r = await giveDoorRefundOnScan(ctx, booking);
    // A second tap (or another phone that already gave it) finds nothing due: just
    // refresh the list instead of sending the Door to an error page.
    if (!r.ok && !/No refund is due|already given/.test(r.message)) throw new Error(r.message);
    revalidateShowOps();
    return;
  }
  if (flag === "split") {
    // Joel/Matty, 20 Dec: a group splits the balance between cash and card.
    const split = parseDoorSplit(formData);
    if ("error" in split) throw new Error(split.error);
    const taken = await takeDoorPayments(ctx, booking, split.parts);
    // 1 Jan 2027: a double tap on Split (or another phone that already took the money)
    // found "Nothing left to pay" and sent the Door to an error page. Treat it like the
    // cash/card buttons do when it's already paid: no payment, still check the guest in.
    if (!taken.ok && !/Nothing left to pay/.test(taken.message)) throw new Error(taken.message);
    if (!booking.arrived_at && !booking.no_show) {
      await ctx.supabase
        .from("show_bookings")
        .update({ arrived_at: now, updated_at: now, updated_by: ctx.user.id, list_checked_by: ctx.user.id })
        .eq("id", bookingId)
        .eq("business_id", ctx.business.id);
    }
    revalidateShowOps();
    return;
  }
  if (flag === "arrived") {
    const turningOn = !booking.arrived_at;
    Object.assign(patch, arrivalFlagPatch(turningOn ? booked : null, booked, now, turningOn ? booking.arrived_at : null));
  } else if (flag === "cash" || flag === "card") {
    // Deposit bookings: each tap takes whatever is still owed (a booking amended up after
    // a Door payment owes again). A ledger payment is never undone here.
    const turningOn = booking.billing_mode === "deposit" || booking.door_pay_method !== flag;
    patch.door_pay_method = turningOn ? flag : null;
    if (turningOn && !booking.no_show) patch.arrived_at = booking.arrived_at || now;
    if (turningOn && booking.billing_mode === "deposit") {
      // Ledger plus the imported opening balance — a paid-in-Lanzasoft guest owes the remainder, not the full ticket.
      const paidSum = await paidOnBooking(ctx.supabase, booking);
      const { balance: outstanding } = paymentStatusAfter(Number(booking.total_cost), paidSum);
      if (outstanding <= 0) {
        // Already paid in full (or a €0 booking): there is nothing to take at the door.
        // Don't stop the door with an error page; just check the guest in, with no payment.
        delete patch.door_pay_method;
      } else {
        const { error: payErr } = await ctx.supabase.from("show_booking_payments").insert({
          business_id: ctx.business.id,
          booking_id: bookingId,
          amount: outstanding,
          method: flag,
          created_by: ctx.user.id,
          note: flag === "cash" ? "Door · paid cash" : "Door · paid card",
        });
        if (payErr) throw new Error(payErr.message);
        const { error: summaryError } = await ctx.supabase
          .from("show_bookings")
          .update({
            door_pay_method: flag,
            arrived_at: booking.arrived_at || now,
            updated_at: now,
            updated_by: ctx.user.id,
            list_checked_by: ctx.user.id,
          })
          .eq("id", bookingId)
          .eq("business_id", ctx.business.id);
        if (summaryError) throw new Error("Payment recorded, but the door status could not be saved. Refresh before retrying.");
        revalidateShowOps();
        return;
      }
    }
  } else if (flag === "no_show") {
    const turningOn = !booking.no_show;
    Object.assign(patch, arrivalFlagPatch(turningOn ? 0 : null, booked, now, booking.arrived_at));
  } else throw new Error("Unknown list action.");

  const arrivedAfter =
    typeof patch.arrived_pax === "number" || patch.arrived_pax === null
      ? (patch.arrived_pax as number | null)
      : booking.arrived_pax;
  Object.assign(patch, await arrivalNoShowDecisionPatch(ctx, booking, arrivedAfter, booked, now));

  const { error } = await ctx.supabase
    .from("show_bookings")
    .update(patch)
    .eq("id", bookingId)
    .eq("business_id", ctx.business.id);
  if (error) throw new Error(error.message);
  revalidateShowOps();
}

/**
 * Richard, 21 Dec: reception sets each booking's table for the night after doing the
 * table plan (Smith on 22, the vegetarian on 16). Blank clears it = unallocated.
 * Returns a result instead of throwing so the little box on the list can say why.
 */
export async function setBookingTableAction(
  bookingId: string,
  raw: string,
  /**
   * Matty, 21 Dec: a taken table isn't saved over. "check" refuses and says who has it;
   * "move" takes the table and makes the other party Unallocated (to be given a new one);
   * "share" puts both on it.
   */
  mode: "check" | "move" | "share" = "check",
): Promise<
  | { ok: true; table: string | null; moved?: Array<{ id: string; name: string; pax: number }>; sharedWith?: string }
  | { ok: false; message: string; takenBy?: string }
> {
  const ctx = await requireShowOpsAction("booker", ["bookings", "door", "lists"]);
  const id = String(bookingId ?? "").trim();
  if (!id) return { ok: false, message: "Booking required." };
  const table = normaliseTableNumber(raw);
  if (table && table.length > 20) return { ok: false, message: "Keep the table to 20 characters." };
  // The page check above is the permission. Door/lists-only staff can't change other booking
  // columns through the database guard, and table_number isn't on its list, so this one
  // column is written with the service role, scoped to this workspace.
  // Read it with the staff member's own session first, so island limits still apply.
  const { data: visible } = await ctx.supabase
    .from("show_bookings")
    .select("id,show_date,island")
    .eq("id", id)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!visible) return { ok: false, message: "Booking not found." };
  let moved: Array<{ id: string; name: string; pax: number }> = [];
  let sharedWith = "";
  // Joel, 1 Jan 2027: MHT has a lot of shared tables, so the Door and lists save straight
  // onto a table someone else has ("share") and just say who's on it too.
  if (table) {
    // Same night, same island: someone already on this table? Don't double it up silently.
    let clash = createSupabaseServiceRoleClient()
      .from("show_bookings")
      .select("id,guest_name,adults,children,infants")
      .eq("business_id", ctx.business.id)
      .eq("show_date", visible.show_date)
      .is("cancelled_at", null)
      .neq("id", id)
      .ilike("table_number", table.replace(/[\\%_]/g, (c) => `\\${c}`))
      .limit(5);
    if (visible.island) clash = clash.eq("island", visible.island);
    const { data: others } = await clash;
    if (others?.length && mode === "move") {
      moved = others.map((o) => ({
        id: o.id as string,
        name: o.guest_name as string,
        pax: Number(o.adults || 0) + Number(o.children || 0) + Number(o.infants || 0),
      }));
      const { error: moveErr } = await createSupabaseServiceRoleClient()
        .from("show_bookings")
        .update({ table_number: null, updated_at: new Date().toISOString(), updated_by: ctx.user.id })
        .eq("business_id", ctx.business.id)
        .in("id", moved.map((m) => m.id));
      if (moveErr) return { ok: false, message: moveErr.message };
    } else if (others?.length && mode === "share") {
      sharedWith = others
        .map((o) => `${o.guest_name} (${Number(o.adults || 0) + Number(o.children || 0) + Number(o.infants || 0)})`)
        .join(", ");
    } else if (others?.length) {
      const takenBy = others
        .map((o) => `${o.guest_name} (${Number(o.adults || 0) + Number(o.children || 0) + Number(o.infants || 0)})`)
        .join(", ");
      return { ok: false, message: `Table ${table} is already taken by ${takenBy}.`, takenBy };
    }
  }
  const admin = createSupabaseServiceRoleClient();
  const { data, error } = await admin
    .from("show_bookings")
    .update({ table_number: table, updated_at: new Date().toISOString(), updated_by: ctx.user.id })
    .eq("id", id)
    .eq("business_id", ctx.business.id)
    .is("cancelled_at", null)
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, message: error.message };
  if (!data) return { ok: false, message: "Booking not found, or it is cancelled." };
  revalidateShowOps();
  return { ok: true, table, ...(moved.length ? { moved } : {}), ...(sharedWith ? { sharedWith } : {}) };
}

/**
 * Joel/Matty, 21 Dec: the room's table numbers per venue ("2-60 even"), set once on the
 * Door Tables page for everyone. Only this key of the config is changed, read fresh so
 * a settings save in between isn't overwritten.
 */
export async function setRoomTablesAction(
  island: string,
  spec: string,
): Promise<{ ok: true; tables: string[] } | { ok: false; message: string }> {
  const ctx = await requireShowOpsAction("booker", ["door"]);
  const key = String(island ?? "").trim() || "all";
  if (key !== "all" && !ctx.config.islands.includes(key)) return { ok: false, message: "Unknown island." };
  const text = String(spec ?? "").trim().slice(0, 500);
  const tables = parseRoomTables(text);
  if (text && !tables.length) return { ok: false, message: 'Type table numbers like "2-60 even" or "2, 4, 6".' };
  const admin = createSupabaseServiceRoleClient();
  const { data: biz, error: readErr } = await admin
    .from("businesses")
    .select("show_ops_config")
    .eq("id", ctx.business.id)
    .maybeSingle();
  if (readErr || !biz) return { ok: false, message: readErr?.message ?? "Workspace not found." };
  const current = (biz.show_ops_config && typeof biz.show_ops_config === "object" ? biz.show_ops_config : {}) as Record<string, unknown>;
  const room = { ...((current.room_tables as Record<string, string> | undefined) ?? {}) };
  if (text) room[key] = text;
  else delete room[key];
  const { error } = await admin
    .from("businesses")
    .update({ show_ops_config: { ...current, room_tables: room }, updated_at: new Date().toISOString() })
    .eq("id", ctx.business.id);
  if (error) return { ok: false, message: error.message };
  revalidateShowOps();
  return { ok: true, tables };
}

export async function markArrivedPaxAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("booker", ["bookings", "door", "lists"]);
  const bookingId = String(formData.get("booking_id") ?? "").trim();
  const intent = String(formData.get("intent") ?? "count").trim() || "count";
  if (!bookingId) throw new Error("Booking required.");

  const { data: booking } = await ctx.supabase
    .from("show_bookings")
    .select("id,cancelled_at,arrived_at,adults,children,infants,supplier_id,invoice_id,no_show_charge")
    .eq("id", bookingId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!booking) throw new Error("Booking not found.");
  if (booking.cancelled_at) throw new Error("This booking is cancelled.");

  const booked = paxTotal(booking.adults, booking.children, booking.infants);
  let arrived: number | null = null;
  if (intent === "clear") arrived = null;
  else if (intent === "all") arrived = booked;
  else if (intent === "none") arrived = 0;
  else {
    const parsed = parsePaxCount(formData.get("arrived_pax"), "How many showed");
    if (!parsed.ok) throw new Error(parsed.error);
    if (parsed.value > booked) {
      throw new Error(`Only ${booked} people are booked on this ticket.`);
    }
    arrived = parsed.value;
  }

  const now = new Date().toISOString();
  const flags = arrivalFlagPatch(arrived, booked, now, booking.arrived_at);
  const decision = await arrivalNoShowDecisionPatch(ctx, booking, arrived, booked, now);
  const { error } = await ctx.supabase
    .from("show_bookings")
    .update({
      ...flags,
      ...decision,
      updated_at: now,
      updated_by: ctx.user.id,
      list_checked_by: ctx.user.id,
    })
    .eq("id", bookingId)
    .eq("business_id", ctx.business.id);
  if (error) throw new Error(error.message);
  revalidateShowOps();
}

export async function markArrivedPaxAllAction(formData: FormData): Promise<void> {
  formData.set("intent", "all");
  return markArrivedPaxAction(formData);
}

export async function markArrivedPaxNoneAction(formData: FormData): Promise<void> {
  formData.set("intent", "none");
  return markArrivedPaxAction(formData);
}

export async function markArrivedPaxClearAction(formData: FormData): Promise<void> {
  formData.set("intent", "clear");
  return markArrivedPaxAction(formData);
}

export async function markArrivedPaxCountAction(formData: FormData): Promise<void> {
  formData.set("intent", "count");
  return markArrivedPaxAction(formData);
}

async function arrivalNoShowDecisionPatch(
  ctx: Awaited<ReturnType<typeof requireShowOpsContext>>,
  booking: {
    supplier_id?: string | null;
    invoice_id?: string | null;
    no_show_charge?: string | null;
  },
  arrived: number | null,
  booked: number,
  now: string,
): Promise<Record<string, unknown>> {
  if (arrived == null || booked - arrived <= 0) {
    return {
      no_show_charge: null,
      no_show_decided_at: null,
      no_show_decided_by: null,
    };
  }
  if (booking.invoice_id) return {};
  if (booking.no_show_charge === "charge" || booking.no_show_charge === "write_off") return {};
  let policy: string | null = null;
  if (booking.supplier_id) {
    const { data } = await ctx.supabase
      .from("show_suppliers")
      .select("no_show_policy")
      .eq("id", booking.supplier_id)
      .eq("business_id", ctx.business.id)
      .maybeSingle();
    policy = (data as { no_show_policy?: string | null } | null)?.no_show_policy ?? null;
  }
  return {
    no_show_charge: resolveNoShowCharge(null, policy),
    no_show_decided_at: now,
    no_show_decided_by: ctx.user.id,
  };
}

export async function decideNoShowChargeAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("booker", ["bookings", "door", "lists"]);
  const bookingId = String(formData.get("booking_id") ?? "").trim();
  const charge = resolveNoShowCharge(String(formData.get("charge") ?? ""), null);
  if (!bookingId) throw new Error("Booking required.");

  const { data: booking } = await ctx.supabase
    .from("show_bookings")
    .select("id,cancelled_at,invoice_id,adults,children,infants,arrived_pax,arrived_at,no_show")
    .eq("id", bookingId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!booking) throw new Error("Booking not found.");
  if (booking.cancelled_at) throw new Error("This booking is cancelled.");
  if (booking.invoice_id) throw new Error("Void the invoice pack before changing this.");

  const arrival = resolveArrivedPax({
    adults: booking.adults,
    children: booking.children,
    infants: booking.infants,
    arrivedPax: booking.arrived_pax,
    arrivedAt: booking.arrived_at,
    noShow: booking.no_show,
  });
  if (arrival.arrived == null || arrival.arrived >= arrival.booked) {
    throw new Error("Mark who showed first — there is no missing pax to charge or write off.");
  }

  const now = new Date().toISOString();
  const { error } = await ctx.supabase
    .from("show_bookings")
    .update({
      no_show_charge: charge,
      no_show_decided_at: now,
      no_show_decided_by: ctx.user.id,
      updated_at: now,
      updated_by: ctx.user.id,
      list_checked_by: ctx.user.id,
    })
    .eq("id", bookingId)
    .eq("business_id", ctx.business.id);
  if (error) throw new Error(error.message);
  revalidateShowOps();
}

const NO_SHOW_PROOF_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
};

/** A file off a form, or null when the field was left empty (browsers send an empty File then). */
function pickedPhoto(formData: FormData, field: string): File | null {
  const file = formData.get(field) as unknown;
  // Duck-typed on purpose: the action tests evaluate this file in a sandbox without a File global.
  if (!file || typeof file === "string") return null;
  const f = file as { size?: unknown; arrayBuffer?: unknown; type?: unknown };
  return typeof f.arrayBuffer === "function" && Number(f.size) > 0 ? (file as File) : null;
}

/**
 * Joel (17 Sept): a photo on a booking — the partner's paper voucher, or
 * whatever the office snaps — seen on the booking, the night lists and the
 * door. One attach path for the desk, the partner link and the lists. The
 * column keeps its old name; the invoice pack already delivers it.
 */
async function attachBookingPhoto(
  client: { storage: { from: (b: string) => { upload: (p: string, body: Buffer, o: { contentType: string; upsert: boolean }) => Promise<{ error: { message: string } | null }> } }; from: (t: string) => unknown },
  opts: { businessId: string; bookingId: string; file: File; updatedBy: string | null },
): Promise<void> {
  const { file } = opts;
  if (file.size > 5 * 1024 * 1024) throw new Error("Photo must be 5 MB or smaller.");
  const ext = NO_SHOW_PROOF_TYPES[file.type];
  if (!ext) throw new Error("Use a JPEG, PNG, WebP or HEIC photo.");
  const path = `${opts.businessId}/${opts.bookingId}/${crypto.randomUUID()}.${ext}`;
  const buf = Buffer.from(await file.arrayBuffer());
  const { error: upErr } = await client.storage.from("show-ops-proofs").upload(path, buf, { contentType: file.type, upsert: false });
  if (upErr) throw new Error(upErr.message);
  const table = (client as unknown as { from: (t: string) => { update: (v: Record<string, unknown>) => { eq: (c: string, v: string) => { eq: (c: string, v: string) => Promise<{ error: { message: string } | null }> } } } }).from("show_bookings");
  const { error } = await table
    .update({ no_show_proof_path: path, updated_at: new Date().toISOString(), ...(opts.updatedBy ? { updated_by: opts.updatedBy } : {}) })
    .eq("id", opts.bookingId)
    .eq("business_id", opts.businessId);
  if (error) throw new Error(error.message);
}

export async function uploadNoShowProofAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("booker", ["bookings", "door", "lists"]);
  const bookingId = String(formData.get("booking_id") ?? "").trim();
  const file = pickedPhoto(formData, "proof");
  if (!bookingId) throw new Error("Booking required.");
  if (!file) throw new Error("Choose a ticket photo.");

  const { data: booking } = await ctx.supabase
    .from("show_bookings")
    .select("id,cancelled_at")
    .eq("id", bookingId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!booking) throw new Error("Booking not found.");
  if (booking.cancelled_at) throw new Error("This booking is cancelled.");

  await attachBookingPhoto(ctx.supabase as never, { businessId: ctx.business.id, bookingId, file, updatedBy: ctx.user.id });
  revalidateShowOps();
}

export async function upsertHotelAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("admin", "hotels");
  const tab = masterTabFromForm(formData, "hotels");
  const id = String(formData.get("id") ?? "").trim();
  const row = {
    business_id: ctx.business.id,
    name: String(formData.get("name") ?? "").trim(),
    island: String(formData.get("island") ?? "").trim(),
    bus_stop_id: String(formData.get("bus_stop_id") ?? "").trim() || null,
    // An unticked checkbox sends nothing, so on an edit "missing" means OFF.
    // (Defaulting to "1" made Active impossible to switch off — Joel, 20 Dec 2026.)
    active: id ? formData.get("active") === "1" : formData.get("active") !== "0",
    updated_at: new Date().toISOString(),
  };
  if (!row.name || !row.island) redirectMaster(tab, { error: "Hotel name and island required." });
  if (id) {
    const { error } = await ctx.supabase.from("show_hotels").update(row).eq("id", id).eq("business_id", ctx.business.id);
    if (error) redirectMaster(tab, { error: error.message });
    revalidateShowOps();
    redirectMaster(tab, { saved: "1", created: id });
  }
  const { data, error } = await ctx.supabase.from("show_hotels").insert(row).select("id").single();
  if (error) redirectMaster(tab, { error: error.message });
  revalidateShowOps();
  redirectMaster(tab, { saved: "1", created: data?.id });
}

/**
 * Joel: "delete option" on shows and partners. Only rows that nothing points
 * at can go — a show or partner with bookings, prices or invoices stays and
 * gets switched off instead, so history never loses its labels.
 */
export async function deleteProductAction(productId: string, formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("admin", "shows");
  const tab = masterTabFromForm(formData, "shows");
  const id = productId.trim();
  if (!id) redirectMaster(tab, { error: "Show required." });
  const { count } = await ctx.supabase
    .from("show_bookings")
    .select("id", { count: "exact", head: true })
    .eq("business_id", ctx.business.id)
    .eq("product_id", id);
  if ((count ?? 0) > 0) {
    redirectMaster(tab, { error: `This show has ${count} booking${count === 1 ? "" : "s"} against it — untick Active instead of deleting.` });
  }
  await ctx.supabase.from("show_rate_prices").delete().eq("business_id", ctx.business.id).eq("product_id", id);
  const { error } = await ctx.supabase.from("show_products").delete().eq("business_id", ctx.business.id).eq("id", id);
  if (error) redirectMaster(tab, { error: error.message });
  revalidateShowOps();
  redirectMaster(tab, { saved: "1" });
}

export async function deleteSupplierAction(supplierId: string, formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("admin", "partners");
  const tab = masterTabFromForm(formData, "partners");
  const id = supplierId.trim();
  if (!id) redirectMaster(tab, { error: "Partner required." });
  const [{ count: bookings }, { count: invoices }] = await Promise.all([
    ctx.supabase.from("show_bookings").select("id", { count: "exact", head: true }).eq("business_id", ctx.business.id).eq("supplier_id", id),
    ctx.supabase.from("show_invoices").select("id", { count: "exact", head: true }).eq("business_id", ctx.business.id).eq("supplier_id", id),
  ]);
  if ((bookings ?? 0) > 0 || (invoices ?? 0) > 0) {
    redirectMaster(tab, {
      error: `This partner has ${bookings ?? 0} booking${bookings === 1 ? "" : "s"} and ${invoices ?? 0} invoice${invoices === 1 ? "" : "s"} — untick Active instead of deleting.`,
    });
  }
  await ctx.supabase.from("show_ops_members").update({ supplier_id: null }).eq("business_id", ctx.business.id).eq("supplier_id", id);
  const { error } = await ctx.supabase.from("show_suppliers").delete().eq("business_id", ctx.business.id).eq("id", id);
  if (error) redirectMaster(tab, { error: error.message });
  revalidateShowOps();
  redirectMaster(tab, { saved: "1" });
}

function busCostFromForm(raw: FormDataEntryValue | null): number {
  const n = Number(String(raw ?? "").trim().replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}

export async function upsertBusOrderAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("office", "buses");
  const tab = masterTabFromForm(formData, "hotels");
  const next = safeShowOpsNext(String(formData.get("next") ?? ""));
  const row = {
    business_id: ctx.business.id,
    show_date: String(formData.get("show_date") ?? "").trim(),
    island: String(formData.get("island") ?? "").trim(),
    seats_ordered: Number(formData.get("seats_ordered") ?? 0),
    // How many coaches, not just seats — LPA runs two on a busy night.
    bus_count: Math.min(MAX_BUSES, Math.max(1, Math.trunc(Number(formData.get("bus_count") ?? 1) || 1))),
    // Gran Canaria: seats per coach. Null = the total shared evenly.
    seats_by_bus: null as number[] | null,
    // Bus cost is money: "450,50" or "450.5" both save as 450.50.
    cost_total: busCostFromForm(formData.get("cost_total")),
    notes: String(formData.get("notes") ?? "").trim() || null,
    updated_at: new Date().toISOString(),
    // Only the bus board sends a guide; other forms must not blank it.
    ...(formData.has("guide_name") ? { guide_name: String(formData.get("guide_name") ?? "").trim() || null } : {}),
  };
  if (!row.show_date || !row.island) {
    if (next) redirect(`${next}${next.includes("?") ? "&" : "?"}error=${encodeURIComponent("Date and island required.")}`);
    redirectMaster(tab, { error: "Date and island required." });
  }
  const split = parseSeatsByBus((name) => formData.get(name), row.bus_count);
  if (split) {
    row.seats_by_bus = split;
    row.seats_ordered = split.reduce((s, n) => s + n, 0);
  }
  const { data, error } = await ctx.supabase
    .from("show_bus_orders")
    .upsert(row, {
      onConflict: "business_id,show_date,island",
    })
    .select("id")
    .single();
  if (error) {
    if (next) redirect(`${next}${next.includes("?") ? "&" : "?"}error=${encodeURIComponent(error.message.slice(0, 180))}`);
    redirectMaster(tab, { error: error.message });
  }
  revalidateShowOps();
  if (next) {
    const joiner = next.includes("?") ? "&" : "?";
    redirect(`${next}${joiner}saved=1`);
  }
  redirectMaster(tab, { saved: "1", created: data?.id });
}

async function buildBookingFields(
  ctx: Awaited<ReturnType<typeof requireShowOpsContext>>,
  formData: FormData,
  existingTicketTypeId?: string | null,
  existingTransport?: { product_id: string | null; ticket_type_id: string | null; transport_required: boolean; extras_snapshot?: unknown; adults?: number; children?: number; infants?: number; supplier_id?: string | null; billing_mode?: string; pricing_snapshot?: unknown },
) {
  const supplierId = String(formData.get("supplier_id") ?? "").trim() || null;
  const productId = String(formData.get("product_id") ?? "").trim() || null;
  const ticketTypeId = String(formData.get("ticket_type_id") ?? "").trim() || null;
  const rawHotelId = String(formData.get("hotel_id") ?? "").trim();
  const privateStay = rawHotelId === PRIVATE_HOTEL_OPTION;
  const hotelId = privateStay ? null : rawHotelId || null;
  const adultsParsed = parsePaxCount(formData.get("adults") ?? 0, "Adults");
  const childrenParsed = parsePaxCount(formData.get("children") ?? 0, "Children");
  const infantsParsed = parsePaxCount(formData.get("infants") ?? 0, "Infants");
  if (!adultsParsed.ok) return { ok: false as const, error: adultsParsed.error };
  if (!childrenParsed.ok) return { ok: false as const, error: childrenParsed.error };
  if (!infantsParsed.ok) return { ok: false as const, error: infantsParsed.error };
  const adults = adultsParsed.value;
  const children = childrenParsed.value;
  const infants = infantsParsed.value;
  if (adults + children + infants < 1) {
    return { ok: false as const, error: "Need at least one guest." };
  }
  // Bus / Private / Own way. Old forms only send transport_required — honour that.
  const pickupKind = parsePickupKind(formData.get("pickup_kind"), String(formData.get("transport_required") ?? "") === "1");
  const transport = pickupKind === "bus";
  const dietary = String(formData.get("dietary_required") ?? "") === "1";

  const [{ data: supplier }, { data: baseProduct }, { data: hotel }] = await Promise.all([
    supplierId
      ? ctx.supabase.from("show_suppliers").select("*").eq("id", supplierId).eq("business_id", ctx.business.id).maybeSingle()
      : Promise.resolve({ data: null }),
    productId
      ? ctx.supabase.from("show_products").select("*").eq("id", productId).eq("business_id", ctx.business.id).maybeSingle()
      : Promise.resolve({ data: null }),
    hotelId
      ? ctx.supabase.from("show_hotels").select("*").eq("id", hotelId).eq("business_id", ctx.business.id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  let ticketType: ShowTicketType | null = null;
  if (ticketTypeId) {
    const { data, error } = await ctx.supabase.from("show_ticket_types").select("*")
      .eq("id", ticketTypeId).eq("business_id", ctx.business.id).eq("product_id", productId ?? "").maybeSingle();
    if (error || !data || (!data.active && ticketTypeId !== existingTicketTypeId)) {
      return { ok: false as const, error: "This ticket type is unavailable for the selected show. Choose an active ticket type." };
    }
    ticketType = data as ShowTicketType;
  }
  const product = baseProduct ? applyTicketType(baseProduct as import("@/lib/show-ops/types").ShowProduct, ticketType) : null;

  const show_date = String(formData.get("show_date") ?? "").trim();
  const guest_name = String(formData.get("guest_name") ?? "").trim();
  if (!show_date || !guest_name) return { ok: false as const, error: "Guest name and show date required." };
  if (!product) return { ok: false as const, error: "Select a show / ticket product." };
  const guest_email = String(formData.get("guest_email") ?? "").trim() || null;
  if (!guest_email && String(formData.get("no_email") ?? "") !== "1") {
    return { ok: false as const, error: "Guest email required — or tick “Guest has no email”." };
  }
  if (!supplierId || !supplier) return { ok: false as const, error: "Choose the partner / supplier this booking is for." };
  if (hotelId && !hotel) return { ok: false as const, error: "That hotel is missing — pick another, or Private." };

  if (transport && !ticketTransportAvailable(product.transport_available, productId, ticketTypeId, existingTransport)) {
    return { ok: false as const, error: "This show does not include transport." };
  }

  // The show must actually run that night: weekly days + one-off nights − dark nights.
  // A night that already has a live booking for this show still counts (moved/legacy nights).
  if (!showRunsOnDate(baseProduct as { run_weekdays?: number[] | null; run_dates?: string[] | null; dark_dates?: string[] | null }, show_date)) {
    const { count } = await ctx.supabase
      .from("show_bookings")
      .select("id", { count: "exact", head: true })
      .eq("business_id", ctx.business.id)
      .eq("product_id", productId ?? "")
      .eq("show_date", show_date)
      .is("cancelled_at", null);
    if (!count) {
      return { ok: false as const, error: `No show on ${showOpsDayName(show_date) ?? ""} ${show_date}${product.island ? ` on ${product.island}` : ""}. Pick a night the show runs.` };
    }
  }

  let pickup_stop_id: string | null = null;
  let pickup_stop_name: string | null = null;
  let pickup_time: string | null = null;
  if (transport) {
    const overrideStop = String(formData.get("pickup_stop_id") ?? "").trim();
    const stopId = overrideStop || hotel?.bus_stop_id || "";
    if (!stopId) {
      return { ok: false as const, error: "Transport needs a pickup stop — pick one or set it on the hotel." };
    }
    const { data: stop } = await ctx.supabase
      .from("show_bus_stops")
      .select("*")
      .eq("id", stopId)
      .eq("business_id", ctx.business.id)
      .maybeSingle();
    if (!stop) {
      return { ok: false as const, error: "That pickup stop is missing — pick another. The stop list itself is not deleted." };
    }
    const specials = specialNightPickups(baseProduct as Parameters<typeof specialNightPickups>[0]);
    if (!stopRunsOnNight(stop, show_date, specials)) {
      const area = stop.resort || stop.stop_name;
      if (specials.has(show_date.slice(0, 10))) {
        return { ok: false as const, error: `No coach from ${area} on this special night. Pick another pick-up, or set the guest to own way / private transfer.` };
      }
      const days = parseStopRunsOn(stop.runs_on).sort((a, b) => a - b).map((n) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][n]).join(", ");
      return { ok: false as const, error: `No pick-up from ${area} on ${showOpsDayName(show_date) ?? "that day"}s (${area} pick-ups: ${days}). Change the date, or set the guest to own way / private transfer.` };
    }
    pickup_stop_id = stop.id;
    pickup_stop_name = `${stop.resort} · ${stop.stop_name}`;
    pickup_time = stop.pickup_time;
  }

  // Private transfer: no stop, no time. The Office list, Door and desk all print
  // pickup_stop_name, so the "Private PDC · Villa" wording lives in that column.
  let private_accommodation: PrivateAccommodation | null = null;
  let private_zone: string | null = null;
  if (privateStay || pickupKind === "private") {
    private_accommodation = parsePrivateAccommodation(formData.get("private_accommodation"));
    private_zone = normaliseZone(formData.get("private_zone"));
    // Own way with no listed hotel: nothing to pick up, so "Staying at" may be left
    // blank and is saved as Unknown (Richard, 20 Dec 2026).
    if (!hotelId && !private_accommodation && pickupKind === "own_way") private_accommodation = "unknown";
    if (pickupKind === "private") pickup_stop_name = privatePickupLabel(private_zone, private_accommodation);
  }
  if (!hotelId && !private_accommodation) {
    return { ok: false as const, error: "Where is the guest staying? Pick a hotel, or Private and say Airbnb / villa / friends & family / unknown." };
  }
  // No listed hotel: the lists still need a "hotel" column — show what they told us.
  const privateHotelName = !hotelId && private_accommodation
    ? `Private${private_zone ? ` ${private_zone}` : ""} · ${PRIVATE_ACCOMMODATION_LABELS[private_accommodation]}`
    : null;

  /*
   * Deposit or invoice. The partner record decides unless the operator has ticked
   * "let the desk pick" on that partner — a form field alone must never be able
   * to move a booking off the billing its partner is set up for.
   */
  const requestedBilling = String(formData.get("billing_mode") ?? "").trim();
  const billingMode =
    supplier?.can_choose_billing_mode && (requestedBilling === "deposit" || requestedBilling === "invoice")
      ? (requestedBilling as ShowOpsBillingMode)
      : undefined;

  /*
   * Prices. An edit that keeps the same show, ticket type, partner and bus choice
   * re-uses the prices the booking was sold at (its snapshot) — moving pax must
   * never quietly reprice a booking at today's master price. Otherwise the
   * partner's rate card decides the price, and the master price + bus supplement
   * is only the fallback for partners with no card row for this show.
   */
  const sameMoneyShape = Boolean(existingTransport)
    && existingTransport!.product_id === productId
    && existingTransport!.ticket_type_id === ticketTypeId
    && (existingTransport!.supplier_id ?? null) === supplierId
    && existingTransport!.transport_required === transport;
  const frozen = sameMoneyShape && hasPricingSnapshot(existingTransport?.pricing_snapshot)
    ? (existingTransport!.pricing_snapshot as ShowOpsPricingSnapshot)
    : null;
  let rateCard: Awaited<ReturnType<typeof loadSaleRateUnit>> = null;
  if (!frozen) {
    try {
      rateCard = await loadSaleRateUnit(ctx.supabase, ctx.business.id, supplier, productId, transport);
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "Could not load the partner's rate card." };
    }
  }

  let extras: ExtraSnapshot[];
  try {
    const selection = parseExtraSelections(formData.get("extras") ?? "[]");
    const historical = existingTransport?.product_id === productId && Array.isArray(existingTransport.extras_snapshot) ? existingTransport.extras_snapshot as ExtraSnapshot[] : [];
    const historicalSelection = historical.map((line) => ({ id: line.id, quantity: line.charge_basis === "quantity" ? line.quantity : 1 }));
    const preserveExtras = existingTransport
      && existingTransport.product_id === productId && existingTransport.ticket_type_id === ticketTypeId
      && existingTransport.supplier_id === supplierId && existingTransport.adults === adults
      && existingTransport.children === children && existingTransport.infants === infants
      && existingTransport.transport_required === transport
      && existingTransport.billing_mode === (billingMode ?? supplier?.billing_mode ?? "deposit")
      && sameExtraSelection(selection, historicalSelection);
    if (preserveExtras) {
      extras = historical;
    } else {
      const { data: catalogue, error: extrasError } = selection.length
        ? await ctx.supabase.from("show_extras").select("*").eq("business_id", ctx.business.id).eq("product_id", productId ?? "").in("id", selection.map((line) => line.id))
        : { data: [], error: null };
      if (extrasError) throw new Error("Could not load extras. Please retry.");
      extras = calculateExtras((catalogue ?? []) as ShowExtra[], selection, adults + children + infants, Number(supplier?.invoice_nett_percent ?? 100), { allowArchived: true });
      for (const line of extras) {
        if (!(catalogue ?? []).find((item) => item.id === line.id)?.active && !historical.some((old) => old.id === line.id && old.quantity === line.quantity)) throw new Error("An archived extra cannot be newly selected or changed.");
      }
    }
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : "Invalid extras." };
  }

  /*
   * "Round up deposit" tick on the booking form. The form sends a marker with the
   * tick so a form without it (locked money, partner portal) keeps what the
   * booking already had instead of silently clearing it.
   */
  const roundUpDeposit = formData.get("deposit_round_up_field") === "1"
    ? formData.get("deposit_round_up") === "1"
    : undefined;

  const priced = computeBookingMoney({
    adults,
    children,
    infants,
    extras,
    product: product as never,
    supplier: supplier as never,
    billingMode,
    transportRequired: transport,
    transportSupplement: ctx.config.transport_supplement,
    rateCard,
    frozen,
    roundUpDeposit,
  });
  // Widened so a reception "amount paid" can overwrite the deposit/balance/status below.
  const money = priced as Omit<typeof priced, "payment_status"> & {
    payment_status: typeof priced.payment_status | ReturnType<typeof paymentStatusAfter>["payment_status"];
  };
  // Reception desks record what the guest actually paid (€), not a % deposit.
  // Only on create: later payments go through the ledger like any other booking.
  let receptionPaid: number | null = null;
  if (!existingTransport && isReceptionPartner(supplier?.partner_type) && money.billing_mode === "deposit" && formData.has("amount_paid")) {
    const raw = Number(String(formData.get("amount_paid") ?? "").trim() || 0);
    if (!Number.isFinite(raw) || raw < 0) return { ok: false as const, error: "Amount paid must be 0 or more." };
    if (raw - money.total_cost > 0.009) return { ok: false as const, error: `Amount paid (${raw.toFixed(2)}) is more than the booking total (${money.total_cost.toFixed(2)}).` };
    receptionPaid = round2(raw);
    const after = paymentStatusAfter(money.total_cost, receptionPaid);
    money.deposit_amount = receptionPaid;
    money.balance_remaining = after.balance;
    money.payment_status = after.payment_status;
  }

  // Per-attendee rows (name/type/note) — drives special-meal and door lists.
  const attendees: Array<{ name: string; type: string; note: string }> = [];
  for (let i = 0; i < adults + children + infants && i < 20; i += 1) {
    const name = String(formData.get(`attendee_name_${i}`) ?? "").trim();
    const note = String(formData.get(`attendee_note_${i}`) ?? "").trim();
    const type = i < adults ? "adult" : i < adults + children ? "child" : "infant";
    if (name || note) attendees.push({ name, type, note });
  }

  const custom_answers: Record<string, string | boolean | number> = {};
  for (const q of ctx.config.booking_questions) {
    const key = `cq_${q.id}`;
    if (q.type === "checkbox") {
      custom_answers[q.id] = String(formData.get(key) ?? "") === "1";
      if (q.required && !custom_answers[q.id]) {
        return { ok: false as const, error: `${q.label} is required.` };
      }
      continue;
    }
    const raw = String(formData.get(key) ?? "").trim();
    if (q.required && !raw) {
      return { ok: false as const, error: `${q.label} is required.` };
    }
    if (q.type === "number" && raw) {
      custom_answers[q.id] = Number(raw);
    } else if (raw) {
      custom_answers[q.id] = raw;
    }
  }

  const channelRaw = String(formData.get("sales_channel") ?? "direct").trim() || "direct";
  const sales_channel = channelRaw as ShowOpsSalesChannel;

  let dietary_notes: string | null = null;
  if (dietary) {
    if (ctx.config.dietary_mode === "options") {
      const picked = formData.getAll("dietary_option").map(String).filter(Boolean);
      const extra = String(formData.get("dietary_notes") ?? "").trim();
      dietary_notes = [...picked, extra].filter(Boolean).join("; ") || null;
    } else {
      dietary_notes = String(formData.get("dietary_notes") ?? "").trim() || null;
    }
    if (!dietary_notes) {
      return { ok: false as const, error: "Dietary requirements is Yes: type what they are (or choose No)." };
    }
  }

  return {
    ok: true as const,
    fields: {
      show_date,
      guest_name,
      guest_mobile: tidyPhone(String(formData.get("guest_mobile") ?? "")) || null,
      guest_email,
      hotel_id: hotelId,
      hotel_name: (hotel?.name ?? privateHotelName ?? String(formData.get("hotel_name") ?? "").trim()) || null,
      transport_required: transport,
      pickup_kind: pickupKind,
      private_accommodation,
      private_zone,
      pickup_stop_id,
      pickup_stop_name,
      pickup_time,
      dietary_required: dietary,
      dietary_notes,
      supplier_id: supplierId,
      supplier_name: supplier?.name ?? null,
      billing_mode: money.billing_mode,
      product_id: productId,
      ticket_type_id: ticketTypeId,
      ticket_type_name: ticketType?.name ?? null,
      show_name: product.name,
      island: product.island,
      adults,
      children,
      infants,
      total_cost: money.total_cost,
      deposit_amount: money.deposit_amount,
      balance_remaining: money.balance_remaining,
      nett_total: money.nett_total,
      adult_nett_total: money.adult_nett_total,
      child_nett_total: money.child_nett_total,
      supplier_ticket_number: String(formData.get("supplier_ticket_number") ?? "").trim() || null,
      office_comments: String(formData.get("office_comments") ?? "").trim() || null,
      office_only_comments: String(formData.get("office_only_comments") ?? "").trim() || null,
      sales_channel,
      payment_method: parseShowOpsPaymentMethod(formData.get("payment_method")),
      custom_answers,
      attendees: attendees.length ? attendees : null,
      payment_status: money.payment_status,
      // Freeze the rates behind these numbers. Editing a partner nett or a show
      // price later must not move money on a booking already taken.
      extras_snapshot: extras,
      infant_nett_total: money.infant_nett_total,
      pricing_snapshot: { ...money.pricing_snapshot, priced_at: new Date().toISOString() },
      updated_by: ctx.user.id,
      updated_at: new Date().toISOString(),
    },
    /** Reception: opening receipt to write to the payments ledger once the booking exists. */
    receptionPaid,
  };
}

/**
 * The "Send the guest their ticket" box is on the staff, seller and partner-link
 * forms alike; every create path honours it the same way. Never blocks the booking.
 */
async function sendGuestTicketIfRequested(
  formData: FormData,
  ctx: { branding: { displayName: string; logoUrl?: string | null }; config: ShowOpsConfig; business?: { id: string } },
  f: Record<string, unknown>,
  booking_ref: string,
  token: string | null,
  bookingId?: string | null,
): Promise<void> {
  if (String(formData.get("send_ticket") ?? "") !== "1") return;
  try {
    await sendGuestTicket({
      merchantName: ctx.branding.displayName,
      bookingRef: booking_ref,
      guestName: String(f.guest_name ?? ""),
      guestEmail: (f.guest_email as string | null) ?? null,
      guestMobile: (f.guest_mobile as string | null) ?? null,
      showName: String(f.show_name ?? ""),
      extrasSummary: bookingExtrasSummary(f.extras_snapshot),
      showDate: String(f.show_date ?? ""),
      adults: Number(f.adults) || 0,
      children: Number(f.children) || 0,
      infants: Number(f.infants) || 0,
      hotelName: (f.hotel_name as string | null) ?? null,
      transportRequired: Boolean(f.transport_required),
      pickupStopName: (f.pickup_stop_name as string | null) ?? null,
      pickupTime: (f.pickup_time as string | null) ?? null,
      billingMode: String(f.billing_mode ?? "deposit"),
      totalCost: f.total_cost == null ? null : Number(f.total_cost),
      depositAmount: f.deposit_amount == null ? null : Number(f.deposit_amount),
      balanceRemaining: f.balance_remaining == null ? null : Number(f.balance_remaining),
      currency: showOpsCurrencyFor(ctx.config, (f as { island?: string | null }).island ?? null),
      dietaryNotes: (f.dietary_notes as string | null) ?? null,
      ticketUrl: token ? showOpsTicketUrl(getDeploymentSiteUrl(), token) : null,
      showTime: (f.ampm as string | null) ?? null,
      pickupKind: (f.pickup_kind as string | null) ?? null,
      privateZone: (f.private_zone as string | null) ?? null,
      island: (f as { island?: string | null }).island ?? null,
      logoUrl: ctx.branding.logoUrl ?? null,
      businessId: ctx.business?.id ?? null,
      bookingId: bookingId ?? null,
    });
  } catch (err) {
    console.error("[guest-ticket] send failed for", booking_ref, err instanceof Error ? err.message : err);
  }
}

export async function createBookingAction(
  formData: FormData,
): Promise<{ ok: true; id?: string; message?: string } | { ok: false; message: string }> {
  const ctx = await requireShowOpsAction("booker", "bookings");
  const built = await buildBookingFields(ctx, formData);
  if (!built.ok) return { ok: false, message: built.error };

  type CreatedBooking = { id: string; ticket_token: string | null };
  let booking_ref = "";
  let data = null as CreatedBooking | null;
  for (let attempt = 0; attempt < 5; attempt++) {
    booking_ref = await nextRef(ctx);
    const res = await ctx.supabase
      .from("show_bookings")
      .insert({
        ...built.fields,
        business_id: ctx.business.id,
        booking_ref,
        created_by: ctx.user.id,
      })
      .select("id,ticket_token")
      .maybeSingle();
    if (!res.error) {
      data = res.data as CreatedBooking | null;
      break;
    }
    if (isBookingRefClash(res.error) && attempt < 4) continue;
    return { ok: false, message: res.error.message };
  }

  // Reception desk: the amount the guest paid becomes the opening ledger receipt, so
  // later edits and top-ups (which read the ledger) keep the right balance.
  if (built.receptionPaid != null && built.receptionPaid > 0 && data?.id) {
    const pm = built.fields.payment_method;
    // "direct" (PayPal / Stripe) is stored in the ledger as 'transfer', like Add payment.
    const method = pm === "cash" || pm === "card" || pm === "transfer" ? pm : pm === "direct" ? "transfer" : "other";
    const { error: payErr } = await ctx.supabase.from("show_booking_payments").insert({
      business_id: ctx.business.id,
      booking_id: data.id,
      amount: built.receptionPaid,
      method,
      created_by: ctx.user.id,
    });
    if (payErr) console.error("[reception] opening payment not recorded for", booking_ref, payErr.message);
  }

  if (data?.id) {
    await recordPartnerDeposit({
      businessId: ctx.business.id,
      bookingId: data.id,
      bookingRef: booking_ref,
      fields: built.fields,
      reception: built.receptionPaid != null || isReceptionPartner(String(built.fields.sales_channel ?? "")),
      createdBy: ctx.user.id,
    });
  }

  // Ticket photo picked on the form (partner voucher). The booking is saved either way.
  const photo = pickedPhoto(formData, "ticket_photo");
  let photoNote = "";
  if (photo && data?.id) {
    try {
      await attachBookingPhoto(ctx.supabase as never, { businessId: ctx.business.id, bookingId: data.id, file: photo, updatedBy: ctx.user.id });
    } catch (err) {
      photoNote = ` (photo not attached: ${err instanceof Error ? err.message : "upload failed"})`;
    }
  }

  // Guest ticket by email/SMS on save (opt-out checkbox on the form). Never blocks the booking.
  after(() => sendGuestTicketIfRequested(formData, ctx, built.fields as Record<string, unknown>, booking_ref, data?.ticket_token ? String(data.ticket_token) : null, data?.id ? String(data.id) : null));
  after(() => pushChannelAvailability(ctx.business.id, { productId: built.fields.product_id }, [built.fields.show_date]));

  revalidateShowOps();
  return { ok: true, id: data?.id, message: `${booking_ref}${photoNote}` };
}

/** The rate card the desk form prices from once a partner is picked. */
export async function loadSupplierRatePricesAction(
  supplierId: string,
): Promise<{ card: { id: string; name: string | null } | null; rows: RatePriceRow[] }> {
  const ctx = await requireShowOpsAction("booker", "bookings");
  const id = String(supplierId ?? "").trim();
  if (!id) return { card: null, rows: [] };
  const { data: supplier } = await ctx.supabase
    .from("show_suppliers")
    .select("sale_rate_id")
    .eq("id", id)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  return loadRatePrices(ctx.supabase, ctx.business.id, supplier?.sale_rate_id ? String(supplier.sale_rate_id) : null);
}

/**
 * One history row per save that changed something. Never blocks the save —
 * a failed audit line is logged, not surfaced to the desk.
 */
export async function updateBookingAction(
  formData: FormData,
): Promise<{ ok: true; id?: string; message?: string } | { ok: false; message: string }> {
  const ctx = await requireShowOpsAction("booker", "bookings");
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return { ok: false, message: "Missing booking id." };

  const { data: existing } = await ctx.supabase
    .from("show_bookings")
    .select(
      "id,legacy_id,booking_ref,payment_status,invoice_id,billing_mode,adults,children,infants,product_id,ticket_type_id,ticket_type_name,supplier_id,transport_required,total_cost,deposit_amount,balance_remaining,nett_total,adult_nett_total,child_nett_total,infant_nett_total,extras_snapshot,pricing_snapshot,cancelled_at,arrived_pax,arrived_at,no_show,guest_name,guest_mobile,guest_email,show_name,show_date,hotel_name,pickup_stop_name,pickup_time,pickup_kind,private_accommodation,private_zone,supplier_name,dietary_required,dietary_notes,office_comments,office_only_comments,payment_method,supplier_ticket_number,ampm,island",
    )
    .eq("id", id)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!existing) return { ok: false, message: "Booking not found." };
  if (existing.cancelled_at) return { ok: false, message: "This booking is cancelled." };

  if (!formData.has("ticket_type_id")) formData.set("ticket_type_id", existing.ticket_type_id ?? "");
  if (!formData.has("extras")) formData.set("extras", JSON.stringify((existing.extras_snapshot ?? []).map((line: ExtraSnapshot) => ({ id: line.id, quantity: line.charge_basis === "quantity" ? line.quantity : 1 }))));
  const built = await buildBookingFields(ctx, formData, existing.ticket_type_id, existing);
  if (!built.ok) return { ok: false, message: built.error };

  const moneyTouched =
    existing.billing_mode !== built.fields.billing_mode ||
    !sameExtraSelection(existing.extras_snapshot ?? [], built.fields.extras_snapshot) ||
    existing.adults !== built.fields.adults ||
    existing.children !== built.fields.children ||
    existing.infants !== built.fields.infants ||
    existing.product_id !== built.fields.product_id ||
    existing.ticket_type_id !== built.fields.ticket_type_id ||
    existing.supplier_id !== built.fields.supplier_id ||
    existing.transport_required !== built.fields.transport_required;

  if (existing.invoice_id && moneyTouched) {
    return {
      ok: false,
      message: "This booking is on an invoice pack — void the invoice first to change pax, show, supplier or transport.",
    };
  }

  let payment_status: "unpaid" | "partial" | "paid" | "n_a" = moneyTouched
    ? built.fields.payment_status
    : (existing.payment_status as "unpaid" | "partial" | "paid" | "n_a");
  let balance_remaining = moneyTouched ? built.fields.balance_remaining : Number(existing.balance_remaining);
  const total_cost = moneyTouched ? built.fields.total_cost : Number(existing.total_cost);
  const deposit_amount = moneyTouched ? built.fields.deposit_amount : Number(existing.deposit_amount);
  const nett_total = moneyTouched ? built.fields.nett_total : Number(existing.nett_total);
  const adult_nett_total = moneyTouched ? built.fields.adult_nett_total : Number(existing.adult_nett_total);
  const child_nett_total = moneyTouched ? built.fields.child_nett_total : Number(existing.child_nett_total);

  if (existing.billing_mode === "deposit" || built.fields.billing_mode === "deposit") {
    // Imported bookings recorded their paid amount on the row with no ledger rows;
    // a note-only edit must never turn "paid 70 of 100" back into "owes 100".
    const paid = await paidOnBooking(ctx.supabase, existing);
    if (paid > 0 && built.fields.billing_mode === "invoice") {
      return { ok: false, message: "This booking already has payments — keep it on deposit or refund first." };
    }
    if (built.fields.billing_mode === "deposit") {
      const next = paymentStatusAfter(total_cost, paid);
      balance_remaining = next.balance;
      payment_status = next.payment_status;
    } else {
      payment_status = "n_a";
      balance_remaining = 0;
    }
  }

  const newBooked = paxTotal(built.fields.adults, built.fields.children, built.fields.infants);
  const arrivalClamp =
    existing.arrived_pax != null && Number(existing.arrived_pax) > newBooked
      ? arrivalFlagPatch(newBooked, newBooked, new Date().toISOString(), existing.arrived_at)
      : null;

  // A comment tweak must not restamp the rates. The snapshot only moves when
  // pax / show / partner / transport moved, which is when the money moved too.
  const { pricing_snapshot: freshSnapshot, ...restFields } = built.fields;

  const patch = {
    ...restFields,
    extras_snapshot: moneyTouched ? restFields.extras_snapshot : existing.extras_snapshot ?? [],
    infant_nett_total: moneyTouched ? restFields.infant_nett_total : Number(existing.infant_nett_total ?? 0),
    ...ticketBookingSnapshotPatch(existing, {
      show_name: restFields.show_name,
      ticket_type_name: restFields.ticket_type_name,
      pricing_snapshot: freshSnapshot,
    }, moneyTouched),
    total_cost,
    deposit_amount,
    nett_total,
    adult_nett_total,
    child_nett_total,
    payment_status,
    balance_remaining,
    ...(arrivalClamp ?? {}),
  };
  const { error } = await ctx.supabase
    .from("show_bookings")
    .update(patch)
    .eq("id", id)
    .eq("business_id", ctx.business.id);
  if (error) return { ok: false, message: error.message };
  for (const productId of new Set([existing.product_id, built.fields.product_id])) {
    after(() => pushChannelAvailability(ctx.business.id, { productId }, [existing.show_date, built.fields.show_date]));
  }

  // Anything the guest sees changed → send them the updated booking (email + WhatsApp
  // booking template). A note-only save sends nothing; past shows are never re-sent.
  const changed = guestFacingChanges(existing as Record<string, unknown>, { ...existing, ...patch } as Record<string, unknown>);
  const willResend =
    String(formData.get("send_update") ?? "") === "1" &&
    changed.length > 0 &&
    String(patch.show_date ?? existing.show_date ?? "") >= canaryToday();
  if (willResend) {
    after(async () => {
      try {
        const { data: fresh } = await ctx.supabase
          .from("show_bookings")
          .select(TICKET_FIELDS)
          .eq("id", id)
          .eq("business_id", ctx.business.id)
          .maybeSingle();
        if (!fresh || fresh.cancelled_at || (!fresh.guest_email && !fresh.guest_mobile)) return;
        await sendGuestTicket(guestTicketFromBooking(ctx, fresh as GuestTicketRow, { amended: true }));
      } catch (err) {
        console.error("[guest-ticket] update resend failed for", existing.booking_ref, err instanceof Error ? err.message : err);
      }
    });
  }
  revalidateShowOps();
  return {
    ok: true,
    id,
    message: willResend ? `${existing.booking_ref} · updated details sent to the guest` : existing.booking_ref,
  };
}

export async function cancelBookingAction(
  formData: FormData,
): Promise<{ ok: true; id?: string; message?: string } | { ok: false; message: string }> {
  // Every desk role cancels (Joel, 27 Dec 2026): Reservation logins were getting the error page.
  const ctx = await requireShowOpsAction("booker", "bookings");
  const id = String(formData.get("id") ?? "").trim();
  const source = parseCancelSource(formData.get("cancel_source"));
  if (!id) return { ok: false, message: "Missing booking id." };
  if (!source) return { ok: false, message: "Choose who cancelled: guest direct, via platform, or supplier." };
  const reason = cancelReasonText(source, formData.get("cancel_reason"));
  const chargeRaw = String(formData.get("charge") ?? "").trim();

  const { data: existing } = await ctx.supabase
    .from("show_bookings")
    .select("id,booking_ref,invoice_id,cancelled_at,product_id,show_date,billing_mode")
    .eq("id", id)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!existing) return { ok: false, message: "Booking not found." };
  if (existing.cancelled_at) return { ok: false, message: "Already cancelled." };
  if (existing.invoice_id) {
    return { ok: false, message: "Void the invoice pack first, then cancel." };
  }

  const { error } = await ctx.supabase
    .from("show_bookings")
    .update({
      cancelled_at: new Date().toISOString(),
      cancelled_by: ctx.user.id,
      cancel_reason: reason,
      // Invoice partners: "charge" keeps it on their invoice in full (no refund).
      cancel_charge: existing.billing_mode === "invoice" && chargeRaw === "charge" ? "charge" : null,
      updated_by: ctx.user.id,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("business_id", ctx.business.id);
  if (error) return { ok: false, message: error.message };
  after(() => pushChannelAvailability(ctx.business.id, { productId: existing.product_id }, [existing.show_date ? String(existing.show_date) : null]));
  revalidateShowOps();
  return { ok: true, id, message: existing.booking_ref };
}

/** Form wrapper: resend the ticket, then report back on the booking page. */
export async function resendGuestTicketFormAction(formData: FormData): Promise<void> {
  const id = String(formData.get("booking_id") ?? "").trim();
  const res = await resendGuestTicketAction(formData);
  redirect(
    `/dashboard/show-ops/bookings/${id}?ticket=${res.ok ? "sent" : "failed"}&msg=${encodeURIComponent(res.message)}`,
  );
}

export async function cancelBookingFormAction(formData: FormData): Promise<void> {
  const res = await cancelBookingAction(formData);
  if (!res.ok) {
    // Say why on the booking page instead of the "That didn't go through" error screen.
    const id = String(formData.get("id") ?? "").trim();
    redirect(`/dashboard/show-ops/bookings/${id}?request=failed&msg=${encodeURIComponent(res.message)}`);
  }
  redirect("/dashboard/show-ops/bookings?cancelled=1");
}

/**
 * Office answers a partner's cancellation request. Approve cancels the booking
 * (off lists, seat freed); "charge" keeps it on the partner's invoice in full,
 * "write_off" drops it. Deny leaves the booking live and tells the partner why.
 */
export async function decideCancellationRequestAction(
  formData: FormData,
): Promise<{ ok: true; id: string; message: string } | { ok: false; message: string }> {
  const ctx = await requireShowOpsAction("booker", "bookings");
  const id = String(formData.get("id") ?? "").trim();
  const decision = String(formData.get("decision") ?? "").trim();
  const charge = String(formData.get("charge") ?? "").trim();
  const reply = String(formData.get("reply") ?? "").trim().slice(0, 500);
  if (!id) return { ok: false, message: "Missing booking id." };
  if (decision !== "approve" && decision !== "deny") return { ok: false, message: "Choose approve or decline." };

  const { data: existing } = await ctx.supabase
    .from("show_bookings")
    .select("id,booking_ref,invoice_id,cancelled_at,product_id,show_date,cancel_request_status,cancel_request_reason")
    .eq("id", id)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!existing) return { ok: false, message: "Booking not found." };
  if (existing.cancel_request_status !== "pending") return { ok: false, message: "No cancellation request is waiting on this booking." };
  if (existing.cancelled_at) return { ok: false, message: "Already cancelled." };

  const now = new Date().toISOString();
  if (decision === "deny") {
    const { error } = await ctx.supabase
      .from("show_bookings")
      .update({
        cancel_request_status: "denied",
        cancel_request_decided_at: now,
        cancel_request_decided_by: ctx.user.id,
        cancel_request_reply: reply || null,
        updated_by: ctx.user.id,
        updated_at: now,
      })
      .eq("id", id)
      .eq("business_id", ctx.business.id);
    if (error) return { ok: false, message: error.message };
    revalidateShowOps();
    return { ok: true, id, message: `${existing.booking_ref} stays booked — partner told.` };
  }

  if (existing.invoice_id) return { ok: false, message: "Void the invoice pack first, then approve." };
  if (charge !== "charge" && charge !== "write_off") return { ok: false, message: "Choose charge or write off." };
  const reason = `Partner request: ${existing.cancel_request_reason || "no reason given"}`;
  const { error } = await ctx.supabase
    .from("show_bookings")
    .update({
      cancelled_at: now,
      cancelled_by: ctx.user.id,
      cancel_reason: reason,
      cancel_charge: charge,
      cancel_request_status: "approved",
      cancel_request_decided_at: now,
      cancel_request_decided_by: ctx.user.id,
      cancel_request_reply: reply || null,
      updated_by: ctx.user.id,
      updated_at: now,
    })
    .eq("id", id)
    .eq("business_id", ctx.business.id);
  if (error) return { ok: false, message: error.message };
  after(() => pushChannelAvailability(ctx.business.id, { productId: existing.product_id }, [existing.show_date ? String(existing.show_date) : null]));
  revalidateShowOps();
  return {
    ok: true,
    id,
    message: charge === "charge" ? `${existing.booking_ref} cancelled — still charged in full.` : `${existing.booking_ref} cancelled — written off.`,
  };
}

export async function decideCancellationRequestFormAction(formData: FormData): Promise<void> {
  const id = String(formData.get("id") ?? "").trim();
  const res = await decideCancellationRequestAction(formData);
  redirect(`/dashboard/show-ops/bookings/${id}?request=${res.ok ? "done" : "failed"}&msg=${encodeURIComponent(res.message)}`);
}

async function provisionAndEmailSeller(opts: {
  businessId: string; supplierId: string; supplierName: string;
  email: string; merchantName: string; invitedBy?: string;
  ctx: import("@/lib/show-ops/access").ShowOpsContext;
  inviteIslands?: string[] | null;
}): Promise<{ userId: string }> {
  const { createSupabaseServiceRoleClient } = await import("@/lib/supabase/server");
  const { getSiteUrl } = await import("@/lib/site-url");
  const admin = createSupabaseServiceRoleClient();
  return invitePartnerSeller({ ...opts, siteUrl: await getSiteUrl() }, {
    deliveryAllowed: () => filterShowOpsOutboundTo(opts.email).length > 0,
    assertAuthorized: async () => {
      const client = opts.ctx.supabase;
      // Fresh authenticated reads deliberately bypass the request-cached context.
      const { data: owner, error: ownerError } = await client.from("businesses").select("owner_id")
        .eq("id", opts.businessId).maybeSingle();
      if (ownerError) throw new Error("Could not verify invitation permission. Please retry.");
      if (owner?.owner_id === opts.ctx.user.id) { opts.ctx.allowedIslands = null; return; }
      const { data: member, error } = await client.from("show_ops_members")
        .select("role,supplier_id,partner_admin,allowed_islands").eq("business_id", opts.businessId)
        .eq("user_id", opts.ctx.user.id).maybeSingle();
      if (error || !member || !( ["office", "finance", "admin"].includes(member.role)
        || (member.role === "seller" && member.partner_admin === true && member.supplier_id === opts.supplierId))) {
        throw new Error("Your invitation permission has changed. Refresh and ask your administrator for access.");
      }
      opts.ctx.allowedIslands = member.allowed_islands;
    },
    findUser: async (email) => {
      for (let page = 1; ; page++) {
        const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
        if (error) throw new Error("Could not check the invitation account. Please retry.");
        const hit = data.users.find((u) => u.email?.toLowerCase() === email);
        if (hit) return hit.id;
        if (data.users.length < 200) return null;
      }
    },
    memberships: async (userId) => {
      const { data, error } = await admin.from("show_ops_members")
        .select("business_id,supplier_id,role").eq("user_id", userId);
      if (error) throw new Error("Could not verify organisation membership. Please retry.");
      const { data: owned, error: ownedError } = await admin.from("businesses").select("id").eq("owner_id", userId).limit(1);
      if (ownedError) throw new Error("Could not verify account access. Please retry.");
      if (owned?.length) throw new Error("That email already belongs to a business owner account.");
      return data ?? [];
    },
    generateLink: async (email) => {
      const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
      if (error || !data.user || !data.properties?.hashed_token) throw new Error("Could not create a sign-in link. Please retry.");
      const verificationType: string = data.properties.verification_type;
      if (verificationType !== "signup" && verificationType !== "email" && verificationType !== "magiclink") {
        throw new Error("Could not create the expected sign-in link. Please retry.");
      }
      return { userId: data.user.id, tokenHash: data.properties.hashed_token, verificationType };
    },
    addMember: async (userId) => {
      const { error } = await opts.ctx.supabase.from("show_ops_members").insert({
        business_id: opts.businessId, user_id: userId, role: "seller", supplier_id: opts.supplierId, partner_admin: false, allowed_islands: opts.inviteIslands === undefined ? opts.ctx.allowedIslands : opts.inviteIslands,
      });
      if (error) throw new Error("Could not add the seller. Please retry or ask the office to check their existing access.");
    },
    send: (loginUrl) => sendShowOpsSellerInviteEmail({
      to: opts.email, sellerName: opts.supplierName, merchantName: opts.merchantName,
      loginUrl, email: opts.email, invitedBy: opts.invitedBy,
      log: { businessId: opts.businessId, kind: "seller_invite" },
    }),
  });
}

export async function inviteSellerPortalAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsRole("office");
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const supplierId = String(formData.get("supplier_id") ?? "").trim();
  if (!email || !email.includes("@")) throw new Error("Seller email required.");
  if (!supplierId) throw new Error("Pick a supplier / partner.");

  const { data: supplier } = await ctx.supabase
    .from("show_suppliers")
    .select("id,name")
    .eq("id", supplierId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!supplier) throw new Error("Supplier not found.");

  try {
    await provisionAndEmailSeller({
      ctx,
      inviteIslands: isGlobalShowOpsAdmin(ctx.role, ctx.allowedIslands) ? parseMemberIslands(formData, ctx.config.islands) : undefined,
      businessId: ctx.business.id, supplierId: supplier.id, supplierName: supplier.name,
      email, merchantName: ctx.branding.displayName,
    });
  } catch (error) {
    redirect(`/dashboard/show-ops/settings?seller_error=${encodeURIComponent(error instanceof Error ? error.message : "Invitation not sent. Please retry.")}`);
  }

  revalidateShowOps();
  redirect("/dashboard/show-ops/settings?seller=sent");
}

/**
 * "Email link" on a partner row: sends the partner's private booking link to their
 * invoice address. No account, no password — the link identifies them. Held in
 * test mode unless the address is on the outbound allowlist.
 */
export async function sendPartnerLinkAction(
  formData: FormData,
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  try {
    const ctx = await requireShowOpsRole("office");
    const supplierId = String(formData.get("supplier_id") ?? "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(supplierId)) return { ok: false, message: "Pick a partner first." };
    const { data: supplier, error } = await ctx.supabase
      .from("show_suppliers")
      .select("id,name,email,booking_token")
      .eq("id", supplierId)
      .eq("business_id", ctx.business.id)
      .maybeSingle();
    if (error || !supplier) return { ok: false, message: "Partner not found. Refresh and try again." };
    const email = String(supplier.email ?? "").trim().toLowerCase();
    if (!email.includes("@")) return { ok: false, message: "Add an invoice email to this partner first, then send the link." };
    if (!isPartnerLinkToken(supplier.booking_token)) return { ok: false, message: "This partner has no booking link yet. Save the partner once and try again." };
    if (!filterShowOpsOutboundTo(email).length) {
      return { ok: false, message: `Not sent: Show Ops is in test mode and ${email} is not on the allowlist.` };
    }
    const { getSiteUrl } = await import("@/lib/site-url");
    const sent = await sendShowOpsPartnerLinkEmail({
      to: email, partnerName: supplier.name, merchantName: ctx.branding.displayName,
      linkUrl: partnerLinkUrl(await getSiteUrl(), supplier.booking_token),
      log: { businessId: ctx.business.id, kind: "partner_link" },
    });
    if (!sent.ok) return { ok: false, message: `Not sent: ${sent.message || "email delivery failed."}` };
    return { ok: true, message: `Booking link emailed to ${email}.` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Link not sent. Please retry." };
  }
}

/**
 * Context for a booking made through a partner link: the service role stands in
 * for the session, scoped to the partner the token resolves to.
 */
export async function partnerLinkContext(token: unknown) {
  if (!isPartnerLinkToken(token)) return null;
  const { createSupabaseServiceRoleClient } = await import("@/lib/supabase/server");
  const admin = createSupabaseServiceRoleClient();
  const { data: supplier } = await admin.from("show_suppliers").select("*").eq("booking_token", token).eq("active", true).maybeSingle();
  if (!supplier) return null;
  const { data: business } = await admin.from("businesses").select(
    "id,name,owner_id,show_ops_enabled,show_ops_config,show_ops_billing_tier,show_ops_display_name,show_ops_logo_url,show_ops_primary_color,show_ops_accent_color,show_ops_custom_domain,logo_url,stripe_connect_account_id,stripe_connect_charges_enabled",
  ).eq("id", supplier.business_id).maybeSingle();
  if (!business || !business.show_ops_enabled) return null;
  const config = parseShowOpsConfig(business.show_ops_config);
  const ctx = {
    supabase: admin,
    user: { id: "partner-link" },
    business,
    config,
    branding: brandingFromBusiness(business),
    tier: (business.show_ops_billing_tier || "starter") as ShowOpsBillingTier,
    role: "seller" as const,
    isOwner: false,
    allowedPages: null,
    allowedIslands: null,
  } as unknown as Awaited<ReturnType<typeof requireShowOpsContext>>;
  return { ctx, supplier, admin };
}

/** Booking made through a partner link. The token, not a login, decides the partner. */
export async function createPartnerLinkBookingAction(
  formData: FormData,
): Promise<{ ok: true; id?: string; message?: string } | { ok: false; message: string }> {
  const link = await partnerLinkContext(formData.get("partner_token"));
  if (!link) return { ok: false, message: "This booking link is no longer valid. Ask the office for a new one." };
  const { ctx, supplier } = link;
  formData.set("supplier_id", supplier.id);
  formData.set("sales_channel", supplier.partner_type || "partner");
  formData.delete("office_only_comments");
  const built = await buildBookingFields(ctx, formData);
  if (!built.ok) {
    console.error("[partner-link] booking fields rejected:", supplier.id, built.error);
    return { ok: false, message: built.error };
  }
  if (built.fields.supplier_id !== supplier.id) return { ok: false, message: "You can only book as your company." };

  const { data: closes } = await ctx.supabase
    .from("show_night_closes")
    .select("show_date,island,product_id,close_kind")
    .eq("business_id", ctx.business.id)
    .eq("show_date", built.fields.show_date)
    .eq("island", built.fields.island);
  if (saleBlockedForPartner((closes ?? []) as never, { showDate: built.fields.show_date, island: built.fields.island, productId: built.fields.product_id })) {
    return { ok: false, message: "This night is fully closed — ring the office if you still need to add someone." };
  }

  const series = bookingRefSeries(ctx.config);
  const id = crypto.randomUUID();
  for (let attempt = 0; attempt < 5; attempt++) {
    const booking_ref = await nextBookingRefWithoutSession(ctx.supabase as never, ctx.business.id, series);
    const { error } = await ctx.supabase.rpc("show_ops_create_partner_link_booking", {
      p_token: String(formData.get("partner_token")),
      p_booking: {
        ...built.fields,
        id,
        business_id: ctx.business.id,
        booking_ref,
        created_by: null,
        updated_by: null,
      },
    });
    if (!error) {
      await recordPartnerDeposit({
        businessId: ctx.business.id,
        bookingId: id,
        bookingRef: booking_ref,
        fields: built.fields,
        reception: isReceptionPartner(supplier.partner_type),
        createdBy: null,
      });
      // Joel: inbound partner bookings carry the ticket picture.
      const photo = pickedPhoto(formData, "ticket_photo");
      if (photo) {
        try {
          await attachBookingPhoto(ctx.supabase as never, { businessId: ctx.business.id, bookingId: id, file: photo, updatedBy: null });
        } catch (err) {
          console.error("[partner-link] ticket photo not attached:", supplier.id, booking_ref, err instanceof Error ? err.message : err);
        }
      }
      const { data: created } = await ctx.supabase.from("show_bookings").select("ticket_token").eq("id", id).maybeSingle();
      after(() => sendGuestTicketIfRequested(formData, ctx, built.fields as Record<string, unknown>, booking_ref, created?.ticket_token ? String(created.ticket_token) : null));
      after(() => pushChannelAvailability(ctx.business.id, { productId: built.fields.product_id }, [built.fields.show_date]));
      revalidatePath(`/p/${String(formData.get("partner_token"))}`);
      revalidateShowOps();
      return { ok: true, id, message: booking_ref };
    }
    if (!isUniqueViolation(error)) {
      console.error("[partner-link] booking insert failed:", supplier.id, booking_ref, error.code, error.message, error.details ?? "");
      return { ok: false, message: partnerBookingErrorMessage(error) };
    }
  }
  console.error("[partner-link] booking ref contention after 5 attempts:", supplier.id);
  return { ok: false, message: "The desk is busy right now — please try again in a moment." };
}

/**
 * A partner asks to cancel one of their own bookings from their link page.
 * Allowed up to the day before the show; the office decides from Needs attention.
 */
export async function requestPartnerLinkCancellationAction(
  formData: FormData,
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const link = await partnerLinkContext(formData.get("partner_token"));
  if (!link) return { ok: false, message: "This booking link is no longer valid. Ask the office for a new one." };
  const { ctx, supplier, admin } = link;
  const bookingId = String(formData.get("booking_id") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 500);
  if (!/^[0-9a-f-]{36}$/i.test(bookingId)) return { ok: false, message: "Booking not found." };
  if (!reason) return { ok: false, message: "Tell the office why (a few words is fine)." };

  const { data: booking } = await admin
    .from("show_bookings")
    .select("id,booking_ref,show_date,cancelled_at,invoice_id,cancel_request_status")
    .eq("id", bookingId)
    .eq("business_id", ctx.business.id)
    .eq("supplier_id", supplier.id)
    .maybeSingle();
  if (!booking) return { ok: false, message: "Booking not found." };
  const window = cancellationRequestWindow(booking, showOpsTodayIso());
  if (!window.allowed) return { ok: false, message: window.reason };

  const now = new Date().toISOString();
  const { error } = await admin
    .from("show_bookings")
    .update({
      cancel_requested_at: now,
      cancel_request_reason: reason,
      cancel_request_status: "pending",
      cancel_request_decided_at: null,
      cancel_request_decided_by: null,
      cancel_request_reply: null,
      updated_at: now,
    })
    .eq("id", booking.id)
    .eq("business_id", ctx.business.id)
    .eq("supplier_id", supplier.id)
    .is("cancelled_at", null);
  if (error) {
    console.error("[partner-link] cancellation request failed:", supplier.id, booking.id, error.code, error.message);
    return { ok: false, message: "Could not send the request — please try again." };
  }
  revalidatePath(`/p/${String(formData.get("partner_token"))}`);
  revalidateShowOps();
  return { ok: true, message: `Cancellation requested for ${booking.booking_ref}. The office will confirm.` };
}

/** A partner attaches (or replaces) the ticket picture on one of their own bookings, from their link page. */
export async function attachPartnerLinkTicketPhotoFormAction(formData: FormData): Promise<void> {
  const token = String(formData.get("partner_token") ?? "");
  const back = (state: "sent" | "failed", msg: string) =>
    redirect(`/p/${encodeURIComponent(token)}?request=${state}&msg=${encodeURIComponent(msg)}#your-bookings`);
  const link = await partnerLinkContext(token);
  if (!link) back("failed", "This booking link is no longer valid. Ask the office for a new one.");
  const { ctx, supplier, admin } = link!;
  const bookingId = String(formData.get("booking_id") ?? "").trim();
  const file = pickedPhoto(formData, "ticket_photo");
  if (!/^[0-9a-f-]{36}$/i.test(bookingId)) back("failed", "Booking not found.");
  if (!file) back("failed", "Choose a photo of the ticket first.");
  const { data: booking } = await admin
    .from("show_bookings")
    .select("id,booking_ref,cancelled_at")
    .eq("id", bookingId)
    .eq("business_id", ctx.business.id)
    .eq("supplier_id", supplier.id)
    .maybeSingle();
  if (!booking) back("failed", "Booking not found.");
  if (booking!.cancelled_at) back("failed", "That booking is cancelled.");
  try {
    await attachBookingPhoto(admin as never, { businessId: ctx.business.id, bookingId: booking!.id, file: file!, updatedBy: null });
  } catch (err) {
    back("failed", err instanceof Error ? err.message : "Photo upload failed. Please try again.");
  }
  revalidatePath(`/p/${token}`);
  revalidateShowOps();
  back("sent", `Ticket photo attached to ${booking!.booking_ref}.`);
}

export async function requestPartnerLinkCancellationFormAction(formData: FormData): Promise<void> {
  const token = String(formData.get("partner_token") ?? "");
  const res = await requestPartnerLinkCancellationAction(formData);
  redirect(`/p/${encodeURIComponent(token)}?request=${res.ok ? "sent" : "failed"}&msg=${encodeURIComponent(res.message)}#your-bookings`);
}

export async function inviteSellerColleagueAction(
  formData: FormData,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const ctx = await requirePartnerAdmin();
    const email = String(formData.get("email") ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, message: "Type a valid email." };
    if (email === ctx.user.email?.toLowerCase()) return { ok: false, message: "That is already your login." };
    await provisionAndEmailSeller({
      ctx,
      businessId: ctx.business.id, supplierId: ctx.supplier.id, supplierName: ctx.supplier.name,
      email, merchantName: ctx.branding.displayName, invitedBy: ctx.user.email || ctx.supplier.name,
    });
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Invitation not sent. Please retry." };
  }
  revalidatePath("/partner/team");
  revalidateShowOps();
  return { ok: true };
}

export async function removeSellerColleagueAction(formData: FormData): Promise<void> {
  const ctx = await requirePartnerAdmin();
  const memberId = String(formData.get("member_id") ?? "").trim();
  if (!memberId) throw new Error("Person required.");
  // The authenticated client keeps the database admin guard authoritative during concurrent revocation.
  const { data: row, error: lookupError } = await ctx.supabase.from("show_ops_members")
    .select("id,business_id,user_id,role,supplier_id,partner_admin")
    .eq("id", memberId).eq("business_id", ctx.business.id).maybeSingle();
  if (lookupError) throw new Error("Could not check this seller.");
  assertRemovableSeller({ businessId: ctx.business.id, supplierId: ctx.supplier.id, userId: ctx.user.id }, row);
  const { data, error } = await ctx.supabase.from("show_ops_members").delete()
    .eq("id", memberId).eq("business_id", ctx.business.id).eq("supplier_id", ctx.supplier.id)
    .eq("role", "seller").eq("partner_admin", false).neq("user_id", ctx.user.id).select("id");
  if (error || !data?.length) throw new Error("Could not remove this seller. Refresh and check your administrator access.");
  revalidatePath("/partner/team");
  revalidateShowOps();
}

export async function setSellerPartnerAdminAction(formData: FormData): Promise<void> {
  const ctx = await requireGlobalShowOpsAdmin();
  const memberId = String(formData.get("member_id") ?? "").trim();
  const partnerAdmin = formData.get("partner_admin") === "true";
  if (!memberId) throw new Error("Person required.");
  const { data, error } = await ctx.supabase.from("show_ops_members")
    .update({ partner_admin: partnerAdmin }).eq("id", memberId).eq("business_id", ctx.business.id)
    .eq("role", "seller").not("supplier_id", "is", null).select("id");
  if (error || !data?.length) throw new Error("Could not change organisation administrator access.");
  revalidatePath("/partner/team");
  revalidateShowOps();
}

export async function createSellerBookingAction(
  formData: FormData,
): Promise<{ ok: true; id?: string; message?: string } | { ok: false; message: string }> {
  const ctx = await requireShowOpsSellerContext();
  formData.set("supplier_id", ctx.supplier.id);
  formData.set("sales_channel", ctx.supplier.partner_type || "partner");
  formData.delete("office_only_comments");
  const built = await buildBookingFields(ctx, formData);
  if (!built.ok) return { ok: false, message: built.error };
  if (built.fields.supplier_id !== ctx.supplier.id) {
    return { ok: false, message: "You can only book as your company." };
  }

  const { data: closes } = await ctx.supabase
    .from("show_night_closes")
    .select("show_date,island,product_id,close_kind")
    .eq("business_id", ctx.business.id)
    .eq("show_date", built.fields.show_date)
    .eq("island", built.fields.island);
  if (
    saleBlockedForPartner((closes ?? []) as never, {
      showDate: built.fields.show_date,
      island: built.fields.island,
      productId: built.fields.product_id,
    })
  ) {
    return { ok: false, message: "This night is fully closed — ring the office if you still need to add someone." };
  }

  const id = crypto.randomUUID();
  let booking_ref = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    booking_ref = await nextRef(ctx);
    const { error } = await ctx.supabase
      .from("show_bookings")
      .insert({
        ...built.fields,
        id,
        office_only_comments: null,
        business_id: ctx.business.id,
        booking_ref,
        created_by: ctx.user.id,
      });
    if (!error) break;
    if (isBookingRefClash(error) && attempt < 4) continue;
    return { ok: false, message: partnerBookingErrorMessage(error) };
  }
  await recordPartnerDeposit({
    businessId: ctx.business.id,
    bookingId: id,
    bookingRef: booking_ref,
    fields: built.fields,
    reception: isReceptionPartner(ctx.supplier.partner_type),
    createdBy: ctx.user.id,
  });
  const { data: created } = await ctx.supabase.from("show_bookings").select("ticket_token").eq("id", id).maybeSingle();
  after(() => sendGuestTicketIfRequested(formData, ctx, built.fields as Record<string, unknown>, booking_ref, created?.ticket_token ? String(created.ticket_token) : null));
  after(() => pushChannelAvailability(ctx.business.id, { productId: built.fields.product_id }, [built.fields.show_date]));
  revalidatePath("/partner");
  return { ok: true, id, message: booking_ref };
}

export async function inviteShowOpsMemberAction(formData: FormData): Promise<void> {
  const ctx = await requireGlobalShowOpsAdmin();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const role = String(formData.get("role") ?? "office").trim();
  if (!email) throw new Error("Email required.");
  if (!["booker", "office", "finance", "admin"].includes(role)) throw new Error("Invalid role.");

  const { createSupabaseServiceRoleClient } = await import("@/lib/supabase/server");
  const admin = createSupabaseServiceRoleClient();
  const { data: listed, error: listErr } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
  if (listErr) throw new Error(listErr.message);
  let userId = listed.users.find((u) => (u.email || "").toLowerCase() === email)?.id;
  if (!userId) {
    for (let page = 2; page <= 10 && !userId; page++) {
      const { data } = await admin.auth.admin.listUsers({ page, perPage: 200 });
      userId = data.users.find((u) => (u.email || "").toLowerCase() === email)?.id;
      if (data.users.length < 200) break;
    }
  }
  if (!userId) {
    throw new Error("No Solvio user with that email yet — ask them to sign up first, then invite.");
  }

  const { error } = await ctx.supabase.from("show_ops_members").upsert(
    {
      business_id: ctx.business.id,
      user_id: userId,
      role,
      allowed_islands: parseMemberIslands(formData, ctx.config.islands),
    },
    { onConflict: "business_id,user_id" },
  );
  if (error) throw new Error(error.message);
  revalidateShowOps();
}

/**
 * Create a staff login outright: email + password + the pages they may see.
 *
 * The old invite flow only worked for people who already had a Solvio account,
 * which is a dead end for venue door staff. This creates the auth user directly
 * with the service role, marks the email confirmed (nobody is checking a mailbox
 * on a bus stop), and files the membership with an explicit page allow-list.
 */
export async function createShowOpsStaffAction(formData: FormData): Promise<void> {
  const ctx = await requireGlobalShowOpsAdmin();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const displayName = String(formData.get("display_name") ?? "").trim();
  const role = String(formData.get("role") ?? "booker").trim();
  const pages = formData.getAll("pages").map((p) => String(p));

  if (!email || !email.includes("@")) throw new Error("A valid email is required.");
  if (password.length < 8) throw new Error("Password must be at least 8 characters.");
  if (!["booker", "office", "finance", "admin"].includes(role)) throw new Error("Invalid role.");

  const valid = pages.filter((p) => (SHOW_OPS_PAGE_KEYS as readonly string[]).includes(p));
  if (!valid.length) throw new Error("Pick at least one page this person can see.");
  // Catalogue pages and Settings cannot be granted below admin.
  const allowedPages = showOpsAllowedPages(role, valid);
  if (!allowedPages.length) throw new Error("Pick at least one page available to this role.");

  const allowedIslands = parseMemberIslands(formData, ctx.config.islands);
  const { createSupabaseServiceRoleClient } = await import("@/lib/supabase/server");
  const admin = createSupabaseServiceRoleClient();

  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: displayName || email.split("@")[0] },
  });

  const userId = created?.user?.id;
  if (createErr) {
    if (/already|registered|exists/i.test(createErr.message)) throw new Error("That email already has a Solvio account. Use the existing-account invitation instead; its password has not been changed.");
    throw new Error(createErr.message);
  }
  if (!userId) throw new Error("Could not create that login.");

  const { error } = await ctx.supabase.from("show_ops_members").upsert(
    {
      business_id: ctx.business.id,
      user_id: userId,
      role,
      allowed_islands: allowedIslands,
      allowed_pages: allowedPages,
      display_name: displayName || null,
      created_by: ctx.user.id,
    },
    { onConflict: "business_id,user_id" },
  );
  if (error) throw new Error(error.message);
  revalidateShowOps();
}

/** Change which pages an existing member can see. */
export async function updateShowOpsMemberPagesAction(formData: FormData): Promise<void> {
  const ctx = await requireGlobalShowOpsAdmin();
  const memberId = String(formData.get("member_id") ?? "").trim();
  if (!memberId) throw new Error("Member required.");
  const pages = formData.getAll("pages").map((p) => String(p));
  const valid = pages.filter((p) => (SHOW_OPS_PAGE_KEYS as readonly string[]).includes(p));
  if (!valid.length) throw new Error("Pick at least one page this person can see.");

  const { data: member } = await ctx.supabase
    .from("show_ops_members")
    .select("id,role")
    .eq("id", memberId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!member) throw new Error("Member not found in this workspace.");
  // Owners may move a staff member between roles (e.g. Door-only booker → Office) without recreating the login.
  const requestedRole = String(formData.get("role") ?? "").trim();
  const nextRole = (["booker", "office", "finance", "admin"] as const).find((r) => r === requestedRole) ?? (member.role as string);
  if (member.role === "seller" && nextRole !== "seller") throw new Error("Seller logins stay sellers; create a staff login instead.");
  const allowedPages = showOpsAllowedPages(nextRole as ShowOpsMemberRole, valid);
  if (!allowedPages.length) throw new Error("Pick at least one page available to this role.");

  /*
   * The partner this person books for. Sellers are locked to theirs by the portal,
   * so this only ever sets the desk's pre-selected partner for office staff.
   */
  const patch: Record<string, unknown> = { allowed_pages: allowedPages, role: nextRole };
  // Customer inbox: whole inbox or only their own chats. Owners and Superadmins always see it all.
  if (formData.has("inbox_all_field") && member.role !== "seller") {
    patch.inbox_all = nextRole !== "admin" && formData.get("inbox_all") === "on";
  }
  if (formData.has("default_supplier_id") && member.role !== "seller") {
    patch.supplier_id = String(formData.get("default_supplier_id") ?? "").trim() || null;
  }

  const { error } = await ctx.supabase
    .from("show_ops_members")
    .update(patch)
    .eq("id", memberId)
    .eq("business_id", ctx.business.id);
  if (error) throw new Error(error.message);
  revalidateShowOps();
}

/** Reset a staff password without deleting the account. */
export async function resetShowOpsStaffPasswordAction(formData: FormData): Promise<void> {
  const ctx = await requireGlobalShowOpsAdmin();
  const memberId = String(formData.get("member_id") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (password.length < 8) throw new Error("Password must be at least 8 characters.");

  const { createSupabaseServiceRoleClient } = await import("@/lib/supabase/server");
  const admin = createSupabaseServiceRoleClient();
  const { data: member } = await admin
    .from("show_ops_members")
    .select("user_id")
    .eq("id", memberId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!member) throw new Error("Member not found in this workspace.");
  const [{ data: memberships, error: membershipsError }, { data: owned, error: ownedError }] = await Promise.all([
    admin.from("show_ops_members").select("business_id,role").eq("user_id", member.user_id),
    admin.from("businesses").select("id").eq("owner_id", member.user_id).limit(1),
  ]);
  if (membershipsError || ownedError) throw new Error("Could not verify this account. No password was changed.");
  assertWorkspaceOnlyStaffAccount(ctx.business.id, memberships ?? [], Boolean(owned?.length));
  await requireGlobalShowOpsAdmin();
  const { error } = await admin.auth.admin.updateUserById(member.user_id, { password });
  if (error) throw new Error(error.message);
  revalidateShowOps();
}

export async function removeShowOpsMemberAction(formData: FormData): Promise<void> {
  const ctx = await requireGlobalShowOpsAdmin();
  const memberId = String(formData.get("member_id") ?? "").trim();
  if (!memberId) throw new Error("Member required.");
  const { error } = await ctx.supabase
    .from("show_ops_members")
    .delete()
    .eq("id", memberId)
    .eq("business_id", ctx.business.id);
  if (error) throw new Error(error.message);
  revalidateShowOps();
}

/** Ledger note on the deposit a ticket office / partner took from the guest. */
const PARTNER_DEPOSIT_NOTE = "Deposit kept by partner (ticket office)";

/**
 * Deposit bookings sold by a ticket office: the guest paid the deposit to the
 * partner, so only total − deposit is left to collect (Joel/Ruth, 19 Dec: total
 * 49, deposit 15 → balance 34). Recorded once, on create, as an opening ledger
 * row so every balance (lists, door "paid cash", refunds, guest email) agrees.
 * Method 'other' is left out of the card/cash reports and the monies sheet.
 * Never blocks the booking: a failure is logged and the office can Add payment.
 */
async function recordPartnerDeposit(args: {
  businessId: string;
  bookingId: string;
  bookingRef: string;
  fields: { billing_mode?: unknown; deposit_amount?: unknown; total_cost?: unknown };
  reception: boolean;
  createdBy: string | null;
}): Promise<void> {
  if (args.reception || args.fields.billing_mode !== "deposit") return;
  const deposit = round2(Number(args.fields.deposit_amount) || 0);
  const total = round2(Number(args.fields.total_cost) || 0);
  if (!(deposit > 0) || deposit - total > 0.009) return;
  const admin = createSupabaseServiceRoleClient();
  const { error } = await admin.from("show_booking_payments").insert({
    business_id: args.businessId,
    booking_id: args.bookingId,
    amount: deposit,
    method: "other",
    note: PARTNER_DEPOSIT_NOTE,
    created_by: args.createdBy,
  });
  if (error) console.error("[deposit] partner deposit not recorded for", args.bookingRef, error.message);
}

export async function recordPaymentAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("office", "bookings");
  const bookingId = String(formData.get("booking_id") ?? "").trim();
  const amount = Number(formData.get("amount") ?? 0);
  const method = String(formData.get("method") ?? "cash");
  // A refund is typed as a positive amount and stored in the ledger as a minus
  // payment, which brings a minus balance (guest overpaid) back to zero.
  const refund = String(formData.get("kind") ?? "") === "refund";
  if (!bookingId || !Number.isFinite(amount) || round2(amount) <= 0) throw new Error("Booking and a positive amount required.");
  if (!["cash", "card", "transfer", "other"].includes(method)) throw new Error("Choose a manual payment method.");

  const { data: booking } = await ctx.supabase
    .from("show_bookings")
    .select("*")
    .eq("id", bookingId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!booking) throw new Error("Booking not found.");
  if (booking.cancelled_at) throw new Error("This booking is cancelled.");
  if (booking.billing_mode !== "deposit") throw new Error("Payments are for deposit bookings.");

  const paidSum = await paidOnBooking(ctx.supabase, booking);
  const { balance: outstanding } = paymentStatusAfter(Number(booking.total_cost), paidSum);
  if (refund) {
    if (outstanding >= 0) throw new Error("No refund is due on this booking.");
    if (round2(amount) + outstanding > 0.009) {
      throw new Error(`Refund is more than is due back (${(-outstanding).toFixed(2)}).`);
    }
  } else {
    if (outstanding <= 0) throw new Error("Nothing due on this booking.");
    if (round2(amount) - outstanding > 0.009) {
      throw new Error(`Amount is more than outstanding (${outstanding.toFixed(2)}).`);
    }
  }

  const { error: payErr } = await ctx.supabase.from("show_booking_payments").insert({
    business_id: ctx.business.id,
    booking_id: bookingId,
    amount: refund ? -round2(amount) : amount,
    method,
    ...(refund ? { note: "Refund" } : {}),
    created_by: ctx.user.id,
  });
  if (payErr) throw new Error(payErr.message);

  // The payment insert and booking summary are committed atomically by the database.

  revalidateShowOps();
  return;
}

/**
 * "Add payment" window on the bookings list and the booking page: an amount in
 * the booking's own currency, paid by cash or card. Each payment is its own row
 * in the payments ledger; the database takes it off the booking's outstanding.
 */
export async function addBookingPaymentAction(
  formData: FormData,
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const method = String(formData.get("method") ?? "");
  if (method !== "cash" && method !== "card" && method !== "direct") {
    return { ok: false, message: "Choose cash, card or direct." };
  }
  // "Direct" (paid straight to MHT, e.g. PayPal or Stripe) is stored in the ledger
  // as 'transfer', which the payments table already allows; the Hub shows it as Direct.
  if (method === "direct") formData.set("method", "transfer");
  try {
    await recordPaymentAction(formData);
  } catch (error) {
    unstable_rethrow(error);
    const raw = error instanceof Error ? error.message : "";
    const message = /EXCEEDS_OUTSTANDING/.test(raw)
      ? "That is more than the outstanding balance."
      : /REFUND_EXCEEDS|INVALID_PAYMENT_AMOUNT/.test(raw) && String(formData.get("kind") ?? "") === "refund"
        ? "Refunds need the database update first (ask Matty to run the refund SQL), or the amount is more than is due back."
      : /NOT_COLLECTIBLE/.test(raw)
        ? "Payments can only be added to live deposit bookings."
        : raw || "Could not add the payment.";
    return { ok: false, message };
  }

  // The guest's email showed the balance as it was when it went out. With the tick on
  // (default), send them the booking again so Paid / To pay on the night match the Hub.
  const done = String(formData.get("kind") ?? "") === "refund" ? "Refund added." : "Payment added.";
  if (String(formData.get("send_update") ?? "") !== "1") return { ok: true, message: done };
  const ctx = await requireShowOpsAction("office", "bookings");
  const bookingId = String(formData.get("booking_id") ?? "").trim();
  const { data: fresh } = await ctx.supabase
    .from("show_bookings")
    .select(TICKET_FIELDS)
    .eq("id", bookingId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (
    !fresh ||
    fresh.cancelled_at ||
    (!fresh.guest_email && !fresh.guest_mobile) ||
    String(fresh.show_date ?? "") < canaryToday()
  ) {
    return { ok: true, message: done };
  }
  after(async () => {
    try {
      await sendGuestTicket(guestTicketFromBooking(ctx, fresh as GuestTicketRow, { amended: true }));
    } catch (err) {
      console.error("[guest-ticket] payment resend failed for", fresh.booking_ref, err instanceof Error ? err.message : err);
    }
  });
  return { ok: true, message: `${done.slice(0, -1)} · updated booking sent to the guest.` };
}

export async function sendShowOpsPaymentLinkAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("office", "bookings");
  if (!ctx.config.guest_stripe_enabled) {
    throw new Error("Guest Stripe links are off in Settings.");
  }
  const connectId = ctx.business.stripe_connect_account_id?.trim();
  if (!connectId || !ctx.business.stripe_connect_charges_enabled) {
    throw new Error("Connect Stripe under Dashboard → Payments first.");
  }
  const bookingId = String(formData.get("booking_id") ?? "").trim();
  if (!bookingId) throw new Error("Booking required.");

  const { data: booking } = await ctx.supabase
    .from("show_bookings")
    .select(
      "id,legacy_id,island,booking_ref,guest_name,guest_email,show_name,show_date,deposit_amount,balance_remaining,total_cost,payment_status,billing_mode,cancelled_at",
    )
    .eq("id", bookingId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!booking) throw new Error("Booking not found.");
  if (booking.cancelled_at) throw new Error("This booking is cancelled.");
  if (booking.billing_mode !== "deposit") throw new Error("Payment links are for deposit bookings.");
  if (booking.payment_status === "paid") throw new Error("This booking is already paid.");

  const email = (booking.guest_email || "").trim();
  if (!email || !email.includes("@")) {
    throw new Error("Add a guest email on the booking before sending a link.");
  }

  const paidSum = await paidOnBooking(ctx.supabase, booking);
  const dueInfo = showOpsAmountDue({
    billingMode: "deposit",
    totalCost: Number(booking.total_cost),
    depositAmount: Number(booking.deposit_amount),
    paidSum,
  });
  if (dueInfo.amount <= 0) throw new Error("Nothing due on this booking.");

  const url = await createShowOpsDepositCheckoutSession({
    businessId: ctx.business.id,
    connectAccountId: connectId,
    bookingId: booking.id,
    bookingRef: booking.booking_ref,
    guestEmail: email,
    guestName: booking.guest_name,
    showName: booking.show_name,
    showDate: booking.show_date,
    amount: dueInfo.amount,
    dueKind: dueInfo.kind,
    currency: showOpsCurrencyFor(ctx.config, (booking as { island?: string | null }).island ?? null),
    merchantName: ctx.branding.displayName,
  });
  if (!url) throw new Error("Could not create a Stripe payment link.");

  const sent = await sendShowOpsPaymentLinkEmail({
    guestEmail: email,
    guestName: booking.guest_name,
    merchantName: ctx.branding.displayName,
    bookingRef: booking.booking_ref,
    showName: booking.show_name,
    showDate: booking.show_date,
    amount: dueInfo.amount,
    currency: showOpsCurrencyFor(ctx.config, (booking as { island?: string | null }).island ?? null),
    payUrl: url,
    log: { businessId: ctx.business.id, kind: "payment_link", bookingId },
  });
  if (!sent.ok) throw new Error(sent.message);

  revalidateShowOps();
  redirect("/dashboard/show-ops/payments?sent=1");
}

type ShowOpsFinanceCtx = Awaited<ReturnType<typeof requireShowOpsRole>>;

type InvoicePackOpts = {
  supplier_id: string;
  period_start: string;
  period_end: string;
  island: string;
  terms: number;
  invoice_date: string;
};

/**
 * Build one supplier's draft invoice pack for a period. Returns the new
 * invoice id, or null when the supplier has no uninvoiced reservations in
 * the window (so a batch run can skip quietly where the single-supplier
 * flow reports an error).
 */
async function generateInvoicePackCore(ctx: ShowOpsFinanceCtx, opts: InvoicePackOpts): Promise<string | null> {
  const { supplier_id, period_start, period_end, island, terms, invoice_date } = opts;

  let q = ctx.supabase
    .from("show_bookings")
    .select("*")
    .eq("business_id", ctx.business.id)
    .eq("supplier_id", supplier_id)
    .eq("billing_mode", "invoice")
    .is("invoice_id", null)
    .or("legacy_status.is.null,legacy_status.neq.Invoiced") // already invoiced in Lanzasoft
    .or("cancelled_at.is.null,cancel_charge.eq.charge") // approved late cancellations are still billed
    .gte("show_date", period_start)
    .lte("show_date", period_end);
  if (island) q = q.eq("island", island);

  const { data: bookings, error } = await q;
  if (error) throw new Error(error.message);
  if (!bookings?.length) return null;

  const { data: supplierRow } = await ctx.supabase
    .from("show_suppliers")
    .select("*")
    .eq("id", supplier_id)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  const productIds = [...new Set(bookings.map((b) => b.product_id).filter(Boolean))] as string[];
  const { data: productRows } = productIds.length
    ? await ctx.supabase.from("show_products").select("*").in("id", productIds)
    : { data: [] as never[] };
  const productById = new Map((productRows ?? []).map((p) => [p.id, p]));
  const saleRate = await loadRatePrices(ctx.supabase, ctx.business.id, supplierRow?.sale_rate_id ? String(supplierRow.sale_rate_id) : null);

  /*
   * Invoice at the rate the booking was SOLD at, never today's rate.
   *
   * A booking taken through the desk carries a pricing snapshot, so its stored
   * netts are authoritative — editing a partner's nett % afterwards must not move
   * money on work already sold. Only the legacy import rows, which came in with no
   * netts at all, still get priced from live master data.
   */
  const priced = bookings.map((b) => {
    if (hasPricingSnapshot(b.pricing_snapshot)) {
      return {
        ...b,
        adult_nett_total: Number(b.adult_nett_total),
        child_nett_total: Number(b.child_nett_total),
        nett_total: Number(b.nett_total),
      };
    }
    const product = b.product_id ? productById.get(b.product_id) : null;
    if (!product || !supplierRow) {
      return {
        ...b,
        adult_nett_total: Number(b.adult_nett_total),
        child_nett_total: Number(b.child_nett_total),
        nett_total: Number(b.nett_total),
      };
    }
    const money = computeBookingMoney({
      adults: Number(b.adults),
      children: Number(b.children),
      infants: Number(b.infants),
      product: product as never,
      supplier: supplierRow as never,
      transportRequired: Boolean(b.transport_required),
      transportSupplement: ctx.config.transport_supplement,
      rateCard: pickRatePrice(saleRate.rows, b.product_id ? String(b.product_id) : null, Boolean(b.transport_required), saleRate.card),
    });
    return {
      ...b,
      adult_nett_total: money.adult_nett_total,
      child_nett_total: money.child_nett_total,
      nett_total: money.nett_total,
    };
  });

  const supplier_name = priced[0].supplier_name || "Supplier";
  const packIslands = new Set(priced.map((b) => (b.island ? String(b.island) : "")).filter(Boolean));
  const packIsland = packIslands.size === 1 ? [...packIslands][0] : island || null;
  // The partner's agreed payment days win over the run's default (Joel's per-partner invoice days).
  // A partner with no days set (null) falls back to the run's default; Number(null) would be 0, which invoices reject.
  const rawPartnerTerms = (supplierRow as { payment_terms_days?: number | null } | null)?.payment_terms_days;
  const partnerTerms = rawPartnerTerms == null ? NaN : Number(rawPartnerTerms);
  const termsDays = Number.isInteger(partnerTerms) && partnerTerms > 0 ? partnerTerms : terms;
  const due_date = addDaysIso(invoice_date, termsDays);
  const invoiceCfg = ctx.config.invoice;
  const vatRate = invoiceCfg.defaultVatRate;
  const recipientName = String(supplierRow?.legal_name || supplier_name).trim();

  const { data: inv, error: invErr } = await ctx.supabase
    .from("show_invoices")
    .insert({
      business_id: ctx.business.id,
      supplier_id,
      supplier_name,
      island: packIsland,
      period_start,
      period_end,
      invoice_date,
      payment_terms_days: termsDays,
      due_date,
      total_amount: 0,
      created_by: ctx.user.id,
      status: "draft",
      series: invoiceCfg.series,
      currency: showOpsCurrencyFor(ctx.config, packIsland),
      issuer_name: invoiceCfg.issuerName || ctx.branding.displayName,
      issuer_tax_id: invoiceCfg.issuerTaxId || null,
      issuer_address: invoiceCfg.issuerAddress || null,
      recipient_name: recipientName,
      recipient_tax_id: String(supplierRow?.tax_id ?? "").trim() || null,
      recipient_address: supplierRow ? composeBillingAddress(supplierRow as unknown as PartnerBilling) : null,
      verifactu_status: "not_sent",
    })
    .select("id")
    .maybeSingle();
  if (invErr || !inv) throw new Error(invErr?.message || "Failed to create invoice.");

  const ids = priced.map((b) => b.id);
  const { data: claimed, error: claimErr } = await ctx.supabase
    .from("show_bookings")
    .update({ invoice_id: inv.id, updated_at: new Date().toISOString() })
    .in("id", ids)
    .eq("business_id", ctx.business.id)
    .is("invoice_id", null)
    .or("cancelled_at.is.null,cancel_charge.eq.charge")
    .select("id");
  if (claimErr) {
    await ctx.supabase.from("show_invoices").delete().eq("id", inv.id);
    throw new Error(claimErr.message);
  }
  const claimedIds = new Set((claimed ?? []).map((r) => r.id));
  const claimedRows = priced.filter((b) => claimedIds.has(b.id));
  if (!claimedRows.length) {
    await ctx.supabase.from("show_invoices").delete().eq("id", inv.id);
    return null;
  }

  const billedRows = claimedRows.map((b) => {
    const arrival = resolveArrivedPax({
      adults: Number(b.adults),
      children: Number(b.children),
      infants: Number(b.infants),
      arrivedPax: (b as { arrived_pax?: number | null }).arrived_pax,
      arrivedAt: (b as { arrived_at?: string | null }).arrived_at,
      noShow: (b as { no_show?: boolean | null }).no_show,
    });
    const billed = applyNoShowBilling({
      booked: arrival.booked,
      arrived: arrival.arrived,
      totalCost: Number(b.total_cost),
      nettTotal: Number(b.nett_total),
      adultNettTotal: Number(b.adult_nett_total),
      childNettTotal: Number(b.child_nett_total),
      charge: (b as { no_show_charge?: "charge" | "write_off" | null }).no_show_charge,
    });
    return { b, billed };
  });

  const lines = billedRows.map(({ b, billed }) => {
    const adults = Number(b.adults);
    const children = Number(b.children);
    const money = recalcInvoiceLine({
      adults,
      children,
      adultUnit: adults > 0 ? round2(billed.billedAdultNett / adults) : 0,
      childUnit: children > 0 ? round2(billed.billedChildNett / children) : 0,
      vatRate,
      pricesIncludeTax: invoiceCfg.pricesIncludeTax,
    });
    return {
      business_id: ctx.business.id,
      invoice_id: inv.id,
      booking_id: b.id,
      booking_ref: b.booking_ref,
      guest_name: b.guest_name,
      supplier_ticket_number: b.supplier_ticket_number,
      adults,
      children,
      adult_nett_total: money.adultNettTotal,
      child_nett_total: money.childNettTotal,
      line_total: money.lineTotal,
      notes: cancelledChargeNote(b as { show_date: string; cancelled_at?: string | null; cancel_charge?: string | null }) ?? billed.invoiceNote,
      description: `${b.guest_name}${b.booking_ref ? ` · ${b.booking_ref}` : ""}`,
      quantity: money.quantity,
      unit_price: money.unitPrice,
      adult_unit_price: money.adultUnit,
      child_unit_price: money.childUnit,
      vat_rate: money.vatRate,
      vat_amount: money.vatAmount,
      net_total: money.netTotal,
      line_kind: "booking",
    };
  });
  const supplementRows = billedRows.flatMap(({ b, billed }) => invoiceSupplements({
    extras: b.extras_snapshot, infantNett: Number(b.infant_nett_total || 0), infants: Number(b.infants),
    booked: paxTotal(Number(b.adults), Number(b.children), Number(b.infants)),
    missing: billed.missing, writeOff: billed.charge === "write_off", vatRate,
    pricesIncludeTax: invoiceCfg.pricesIncludeTax,
  }).map(({ description, money }) => ({
    business_id: ctx.business.id, invoice_id: inv.id, booking_id: null, source_booking_id: b.id,
    booking_ref: b.booking_ref, guest_name: b.guest_name, supplier_ticket_number: b.supplier_ticket_number,
    adults: 0, children: 0, adult_nett_total: 0, child_nett_total: 0,
    line_total: money.lineTotal, notes: billed.invoiceNote,
    description: `${b.booking_ref} · ${description}`, quantity: money.quantity, unit_price: money.unitPrice,
    adult_unit_price: 0, child_unit_price: 0, vat_rate: money.vatRate, vat_amount: money.vatAmount,
    net_total: money.netTotal, line_kind: "manual",
  })));
  const { error: lineErr } = await ctx.supabase.from("show_invoice_lines").insert([...lines, ...supplementRows]);
  if (lineErr) {
    await ctx.supabase.from("show_invoices").delete().eq("id", inv.id);
    throw new Error(lineErr.message);
  }

  const totals = sumInvoiceLines([...lines, ...supplementRows].map((line) => ({
    netTotal: line.net_total, vatAmount: line.vat_amount, lineTotal: line.line_total,
  })));
  await ctx.supabase
    .from("show_invoices")
    .update({
      total_amount: totals.grandTotal,
      net_total: totals.netTotal,
      vat_total: totals.vatTotal,
      updated_at: new Date().toISOString(),
    })
    .eq("id", inv.id);

  for (const b of claimedRows) {
    await ctx.supabase
      .from("show_bookings")
      .update({
        nett_total: b.nett_total,
        adult_nett_total: b.adult_nett_total,
        child_nett_total: b.child_nett_total,
      })
      .eq("id", b.id);
  }

  return inv.id;
}

export async function generateInvoicePackAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("finance", "invoices");
  const period_start = String(formData.get("period_start") ?? "").trim();
  const period_end = String(formData.get("period_end") ?? "").trim();
  const island = String(formData.get("island") ?? "").trim();
  const terms = Number(formData.get("payment_terms_days") ?? 30);
  const invoice_date = String(formData.get("invoice_date") ?? "").trim() || new Date().toISOString().slice(0, 10);
  const supplier_id = String(formData.get("supplier_id") ?? "").trim();

  if (!period_start || !period_end || !supplier_id) {
    throw new Error("Period and supplier required.");
  }

  const invoiceId = await generateInvoicePackCore(ctx, {
    supplier_id,
    period_start,
    period_end,
    island,
    terms,
    invoice_date,
  });
  if (!invoiceId) {
    throw new Error("No uninvoiced reservations for that filter — they may have just been invoiced elsewhere.");
  }

  if (formData.get("send_to_holded") === "1") {
    // Made in the Hub, made in Holded: issue straight away and create the Holded draft in the same press.
    await issueSavedInvoice(ctx, invoiceId, invoice_date);
    revalidateShowOps();
    const next = new FormData();
    next.set("invoice_id", invoiceId);
    return pushInvoiceToHoldedAction(next);
  }

  revalidateShowOps();
  redirect(`/dashboard/show-ops/invoices/${invoiceId}`);
}

/**
 * The month-end run: one click builds a draft pack for EVERY supplier with
 * uninvoiced invoice-mode reservations in the period — the batch Lanzasoft
 * did by hand, supplier by supplier.
 */
export async function generateAllInvoicePacksAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("finance", "invoices");
  const period_start = String(formData.get("period_start") ?? "").trim();
  const period_end = String(formData.get("period_end") ?? "").trim();
  const island = String(formData.get("island") ?? "").trim();
  const terms = Number(formData.get("payment_terms_days") ?? 30);
  const invoice_date = String(formData.get("invoice_date") ?? "").trim() || new Date().toISOString().slice(0, 10);

  if (!period_start || !period_end) throw new Error("Period required.");

  let q = ctx.supabase
    .from("show_bookings")
    .select("supplier_id")
    .eq("business_id", ctx.business.id)
    .eq("billing_mode", "invoice")
    .is("invoice_id", null)
    .or("legacy_status.is.null,legacy_status.neq.Invoiced") // already invoiced in Lanzasoft
    .or("cancelled_at.is.null,cancel_charge.eq.charge") // approved late cancellations are still billed
    .gte("show_date", period_start)
    .lte("show_date", period_end);
  if (island) q = q.eq("island", island);
  const { data, error } = await q;
  if (error) throw new Error(error.message);

  const supplierIds = [...new Set((data ?? []).map((r) => r.supplier_id).filter(Boolean))] as string[];
  if (!supplierIds.length) throw new Error("No uninvoiced reservations in that period.");

  let generated = 0;
  const created: string[] = [];
  for (const supplier_id of supplierIds) {
    const invoiceId = await generateInvoicePackCore(ctx, {
      supplier_id,
      period_start,
      period_end,
      island,
      terms,
      invoice_date,
    });
    if (invoiceId) {
      generated += 1;
      created.push(invoiceId);
    }
  }

  if (formData.get("send_to_holded") === "1" && created.length) {
    // Issue every new pack, then the sync creates each one in Holded (and pulls back the rest).
    for (const id of created) await issueSavedInvoice(ctx, id, invoice_date);
    revalidateShowOps();
    return syncHoldedInvoicesAction();
  }

  revalidateShowOps();
  redirect(`/dashboard/show-ops/invoices?view=list&generated=${generated}`);
}

export async function markInvoicePaidAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("finance", "invoices");
  const id = String(formData.get("invoice_id") ?? "").trim();
  const paid_at = String(formData.get("paid_at") ?? "").trim() || new Date().toISOString().slice(0, 10);
  const { error } = await ctx.supabase
    .from("show_invoices")
    .update({ paid: true, paid_at, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("business_id", ctx.business.id)
    .eq("voided", false);
  if (error) throw new Error(error.message);
  revalidateShowOps();
  return;
}

export async function voidInvoiceAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("finance", "invoices");
  const id = String(formData.get("invoice_id") ?? "").trim();
  if (!id) throw new Error("Invoice required.");

  const { data: inv } = await ctx.supabase
    .from("show_invoices")
    .select("id,voided,paid")
    .eq("id", id)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!inv) throw new Error("Invoice not found.");
  if (inv.voided) throw new Error("Already voided.");

  const now = new Date().toISOString();
  const { error } = await ctx.supabase
    .from("show_invoices")
    .update({
      voided: true,
      voided_at: now,
      voided_by: ctx.user.id,
      status: "voided",
      updated_at: now,
    })
    .eq("id", id)
    .eq("business_id", ctx.business.id);
  if (error) throw new Error(error.message);

  await ctx.supabase
    .from("show_bookings")
    .update({ invoice_id: null, updated_at: now })
    .eq("business_id", ctx.business.id)
    .eq("invoice_id", id);

  revalidateShowOps();
  return;
}

export async function updateInvoiceMetaAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("finance", "invoices");
  const id = String(formData.get("invoice_id") ?? "").trim();
  const { data: inv } = await ctx.supabase
    .from("show_invoices")
    .select("id,status,paid,voided,verifactu_status")
    .eq("id", id)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!inv) throw new Error("Invoice not found.");
  if (invoiceIsLocked({ status: inv.status, paid: inv.paid, voided: inv.voided, verifactuStatus: inv.verifactu_status })) {
    throw new Error("This invoice is issued and locked. Void it if you need a replacement.");
  }
  const terms = Number(formData.get("payment_terms_days") ?? 30);
  const invoice_date = String(formData.get("invoice_date") ?? "").trim();
  const due_date = invoice_date ? addDaysIso(invoice_date, terms) : null;
  const { error } = await ctx.supabase
    .from("show_invoices")
    .update({
      verifactu_number: String(formData.get("verifactu_number") ?? "").trim() || null,
      invoice_date: invoice_date || null,
      payment_terms_days: terms,
      due_date,
      notes: String(formData.get("notes") ?? "").trim() || null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("business_id", ctx.business.id);
  if (error) throw new Error(error.message);
  revalidateShowOps();
  return;
}

type ParsedInvoiceLine = {
  id: string;
  delete: boolean;
  isNew: boolean;
  booking_id: string | null;
  booking_ref: string;
  guest_name: string;
  supplier_ticket_number: string | null;
  description: string;
  notes: string | null;
  line_kind: "booking" | "manual";
  money: ReturnType<typeof recalcInvoiceLine>;
};

function parseInvoiceEditorForm(formData: FormData, pricesIncludeTax: boolean): {
  invoiceId: string;
  invoice_date: string;
  terms: number;
  notes: string | null;
  series: string;
  recipient_name: string;
  recipient_tax_id: string | null;
  recipient_address: string | null;
  lines: ParsedInvoiceLine[];
} {
  const invoiceId = String(formData.get("invoice_id") ?? "").trim();
  const invoice_date = String(formData.get("invoice_date") ?? "").trim() || new Date().toISOString().slice(0, 10);
  const terms = Number(formData.get("payment_terms_days") ?? 30);
  const ids = formData.getAll("line_id").map(String).filter(Boolean);
  const lines: ParsedInvoiceLine[] = ids.map((id) => {
    const kind = String(formData.get(`line_kind_${id}`) ?? "booking") === "manual" ? "manual" : "booking";
    const money =
      kind === "manual"
        ? recalcInvoiceLine({
            quantity: Number(formData.get(`quantity_${id}`) ?? 0),
            unitPrice: Number(formData.get(`unit_price_${id}`) ?? 0),
            vatRate: Number(formData.get(`vat_rate_${id}`) ?? 0),
            pricesIncludeTax,
          })
        : recalcInvoiceLine({
            adults: Number(formData.get(`adults_${id}`) ?? 0),
            children: Number(formData.get(`children_${id}`) ?? 0),
            adultUnit: Number(formData.get(`adult_unit_${id}`) ?? 0),
            childUnit: Number(formData.get(`child_unit_${id}`) ?? 0),
            vatRate: Number(formData.get(`vat_rate_${id}`) ?? 0),
            pricesIncludeTax,
          });
    const description = String(formData.get(`description_${id}`) ?? "").trim();
    const guest = String(formData.get(`guest_name_${id}`) ?? "").trim() || description || "Line";
    return {
      id,
      delete: String(formData.get(`delete_${id}`) ?? "") === "1",
      isNew: id.startsWith("new-"),
      booking_id: String(formData.get(`booking_id_${id}`) ?? "").trim() || null,
      booking_ref: String(formData.get(`booking_ref_${id}`) ?? "").trim(),
      guest_name: guest,
      supplier_ticket_number: String(formData.get(`ticket_${id}`) ?? "").trim() || null,
      description: description || guest,
      notes: String(formData.get(`notes_${id}`) ?? "").trim() || null,
      line_kind: kind,
      money,
    };
  });
  return {
    invoiceId,
    invoice_date,
    terms,
    notes: String(formData.get("notes") ?? "").trim() || null,
    series: String(formData.get("series") ?? "").trim().toUpperCase(),
    recipient_name: String(formData.get("recipient_name") ?? "").trim(),
    recipient_tax_id: String(formData.get("recipient_tax_id") ?? "").trim() || null,
    recipient_address: String(formData.get("recipient_address") ?? "").trim() || null,
    lines,
  };
}

async function persistInvoiceDraft(
  ctx: Awaited<ReturnType<typeof requireShowOpsRole>>,
  formData: FormData,
) {
  const parsed = parseInvoiceEditorForm(formData, ctx.config.invoice.pricesIncludeTax);
  if (!parsed.invoiceId) throw new Error("Invoice required.");
  const { data: inv } = await ctx.supabase
    .from("show_invoices")
    .select("*")
    .eq("id", parsed.invoiceId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!inv) throw new Error("Invoice not found.");
  if (
    invoiceIsLocked({
      status: inv.status,
      paid: inv.paid,
      voided: inv.voided,
      verifactuStatus: inv.verifactu_status,
    })
  ) {
    throw new Error("This invoice is issued and locked.");
  }

  const keep = parsed.lines.filter((l) => !l.delete);
  const drop = parsed.lines.filter((l) => l.delete && !l.isNew);
  if (drop.length) {
    const dropIds = drop.map((l) => l.id);
    const bookingIds = drop.map((l) => l.booking_id).filter(Boolean) as string[];
    await ctx.supabase
      .from("show_invoice_lines")
      .delete()
      .in("id", dropIds)
      .eq("invoice_id", inv.id)
      .eq("business_id", ctx.business.id);
    if (bookingIds.length) {
      await ctx.supabase
        .from("show_bookings")
        .update({ invoice_id: null, updated_at: new Date().toISOString() })
        .in("id", bookingIds)
        .eq("business_id", ctx.business.id)
        .eq("invoice_id", inv.id);
    }
  }

  for (const line of keep) {
    const row = {
      business_id: ctx.business.id,
      invoice_id: inv.id,
      booking_id: line.line_kind === "booking" ? line.booking_id : null,
      booking_ref: line.booking_ref,
      guest_name: line.guest_name,
      supplier_ticket_number: line.supplier_ticket_number,
      adults: line.money.adults,
      children: line.money.children,
      adult_nett_total: line.money.adultNettTotal,
      child_nett_total: line.money.childNettTotal,
      line_total: line.money.lineTotal,
      notes: line.notes,
      description: line.description,
      quantity: line.money.quantity,
      unit_price: line.money.unitPrice,
      adult_unit_price: line.money.adultUnit,
      child_unit_price: line.money.childUnit,
      vat_rate: line.money.vatRate,
      vat_amount: line.money.vatAmount,
      net_total: line.money.netTotal,
      line_kind: line.line_kind,
    };
    if (line.isNew) {
      const { error } = await ctx.supabase.from("show_invoice_lines").insert(row);
      if (error) throw new Error(error.message);
    } else {
      const { error } = await ctx.supabase
        .from("show_invoice_lines")
        .update(row)
        .eq("id", line.id)
        .eq("invoice_id", inv.id)
        .eq("business_id", ctx.business.id);
      if (error) throw new Error(error.message);
    }
  }

  const totals = sumInvoiceLines(keep.map((l) => l.money));
  const due_date = addDaysIso(parsed.invoice_date, parsed.terms);
  const series =
    parsed.series.replace(/[^A-Z0-9]/g, "").slice(0, 12) || String(inv.series || ctx.config.invoice.series);
  const { error } = await ctx.supabase
    .from("show_invoices")
    .update({
      invoice_date: parsed.invoice_date,
      payment_terms_days: parsed.terms,
      due_date,
      notes: parsed.notes,
      series,
      recipient_name: parsed.recipient_name || inv.supplier_name,
      recipient_tax_id: parsed.recipient_tax_id,
      recipient_address: parsed.recipient_address,
      total_amount: totals.grandTotal,
      net_total: totals.netTotal,
      vat_total: totals.vatTotal,
      updated_at: new Date().toISOString(),
    })
    .eq("id", inv.id)
    .eq("business_id", ctx.business.id);
  if (error) throw new Error(error.message);
  return { inv, totals, series, invoice_date: parsed.invoice_date, recipient_name: parsed.recipient_name };
}

export async function saveInvoiceDraftAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("finance", "invoices");
  const saved = await persistInvoiceDraft(ctx, formData);
  revalidateShowOps();
  redirect(`/dashboard/show-ops/invoices/${saved.inv.id}?saved=1`);
}

export async function issueInvoiceAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("finance", "invoices");
  const invoiceId = await issueInvoiceDraft(ctx, formData);
  revalidateShowOps();
  redirect(`/dashboard/show-ops/invoices/${invoiceId}?issued=1`);
}

/** One press, like Holded's Approve: number the draft in the Hub, then send it straight to Holded. */
export async function issueInvoiceAndSendToHoldedAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("finance", "invoices");
  const invoiceId = await issueInvoiceDraft(ctx, formData);
  revalidateShowOps();
  const next = new FormData();
  next.set("invoice_id", invoiceId);
  return pushInvoiceToHoldedAction(next);
}

async function issueInvoiceDraft(ctx: Awaited<ReturnType<typeof requireShowOpsAction>>, formData: FormData): Promise<string> {
  const saved = await persistInvoiceDraft(ctx, formData);
  return issueSavedInvoice(ctx, saved.inv.id, saved.invoice_date);
}

/** Numbers and locks a saved draft (lines already stored), e.g. one just generated from bookings. */
async function issueSavedInvoice(ctx: Awaited<ReturnType<typeof requireShowOpsAction>>, invoiceId: string, fallbackDate: string): Promise<string> {
  const saved = { invoice_date: fallbackDate };
  const { data: inv } = await ctx.supabase
    .from("show_invoices")
    .select("*")
    .eq("id", invoiceId)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!inv) throw new Error("Invoice not found.");
  if (inv.status !== "draft") return inv.id;

  const { data: lineRows } = await ctx.supabase
    .from("show_invoice_lines")
    .select("*")
    .eq("invoice_id", inv.id)
    .eq("business_id", ctx.business.id);
  if (!lineRows?.length) throw new Error("Add at least one line before issuing.");

  const year = Number(String(inv.invoice_date || saved.invoice_date).slice(0, 4));
  const series = String(inv.series || ctx.config.invoice.series);
  const { data: numbered } = await ctx.supabase
    .from("show_invoices")
    .select("invoice_number")
    .eq("business_id", ctx.business.id)
    .not("invoice_number", "is", null);
  const sequence = nextInvoiceSequence(
    (numbered ?? []).map((r) => String(r.invoice_number || "")),
    series,
    year,
  );
  const invoiceNumber = formatInvoiceNumber(series, year, sequence);
  const issuerName = String(ctx.config.invoice.issuerName || ctx.branding.displayName).trim();
  const issuerTaxId = String(ctx.config.invoice.issuerTaxId || "").trim();
  const issuerAddress = String(ctx.config.invoice.issuerAddress || "").trim();
  const recipientName = String(inv.recipient_name || inv.supplier_name).trim();
  const recipientTaxId = String(inv.recipient_tax_id || "").trim();
  const recipientAddress = String(inv.recipient_address || "").trim();
  const totals = sumInvoiceLines(
    (lineRows ?? []).map((l) => ({
      netTotal: Number(l.net_total || 0),
      vatAmount: Number(l.vat_amount || 0),
      lineTotal: Number(l.line_total || 0),
    })),
  );
  const payload = buildVerifactuPayload({
    series,
    invoiceNumber,
    invoiceDate: inv.invoice_date || saved.invoice_date,
    issuerName,
    issuerTaxId,
    issuerAddress,
    recipientName,
    recipientTaxId,
    recipientAddress,
    currency: String(inv.currency || ctx.config.currency || "eur"),
    lines: (lineRows ?? []).map((l) => ({
      description: String(l.description || l.guest_name || "Line"),
      quantity: Number(l.quantity || 0),
      unitPrice: Number(l.unit_price || 0),
      vatRate: Number(l.vat_rate || 0),
      netTotal: Number(l.net_total || 0),
      vatAmount: Number(l.vat_amount || 0),
      lineTotal: Number(l.line_total || 0),
    })),
    netTotal: totals.netTotal,
    vatTotal: totals.vatTotal,
    grandTotal: totals.grandTotal,
  });

  const submitted = await submitVerifactuInvoice(payload);
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = {
    status: "issued",
    invoice_number: invoiceNumber,
    verifactu_number: String(inv.verifactu_number || "").trim() || invoiceNumber,
    issuer_name: issuerName,
    issuer_tax_id: issuerTaxId || null,
    issuer_address: issuerAddress || null,
    recipient_name: recipientName,
    recipient_tax_id: recipientTaxId || null,
    recipient_address: recipientAddress || null,
    verifactu_payload: payload,
    verifactu_status: submitted.ok ? submitted.status : "error",
    verifactu_error: submitted.ok ? null : submitted.error,
    verifactu_recorded_at: submitted.ok && submitted.status === "recorded" ? now : null,
    total_amount: totals.grandTotal,
    net_total: totals.netTotal,
    vat_total: totals.vatTotal,
    updated_at: now,
  };
  const { error } = await ctx.supabase
    .from("show_invoices")
    .update(patch)
    .eq("id", inv.id)
    .eq("business_id", ctx.business.id);
  if (error) throw new Error(error.message);
  return inv.id;
}

export async function retryVerifactuAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("finance", "invoices");
  const id = String(formData.get("invoice_id") ?? "").trim();
  const { data: inv } = await ctx.supabase
    .from("show_invoices")
    .select("*")
    .eq("id", id)
    .eq("business_id", ctx.business.id)
    .maybeSingle();
  if (!inv) throw new Error("Invoice not found.");
  if (inv.status !== "issued" || inv.voided) throw new Error("Only issued invoices can be sent to Verifactu.");
  const payload = inv.verifactu_payload as Parameters<typeof submitVerifactuInvoice>[0] | null;
  if (!payload) throw new Error("This invoice has no Verifactu payload — void and re-issue.");
  const submitted = await submitVerifactuInvoice(payload);
  const now = new Date().toISOString();
  const { error } = await ctx.supabase
    .from("show_invoices")
    .update({
      verifactu_status: submitted.ok ? submitted.status : "error",
      verifactu_error: submitted.ok ? null : submitted.error,
      verifactu_recorded_at: submitted.ok && submitted.status === "recorded" ? now : null,
      updated_at: now,
    })
    .eq("id", id)
    .eq("business_id", ctx.business.id);
  if (error) throw new Error(error.message);
  revalidateShowOps();
  redirect(`/dashboard/show-ops/invoices/${id}?verifactu=${submitted.ok ? submitted.status : "error"}`);
}

export async function sendShowOpsInvoiceEmailAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("finance", "invoices");
  const { canSeeShowOpsPage } = await import("@/lib/show-ops/nav");
  if (!canSeeShowOpsPage(ctx.role, ctx.allowedPages, "invoices")) throw new Error("Invoice page access is required.");
  const id = String(formData.get("invoice_id") ?? "").trim();
  const overrideTo = String(formData.get("to") ?? "").trim().toLowerCase();
  if (!id) throw new Error("Invoice required.");

  const { loadInvoiceDelivery } = await import("@/lib/show-ops/invoice-delivery");
  const { invoice: inv, lines, bytes, filename, evidence, evidenceFingerprint } = await loadInvoiceDelivery(ctx.supabase, ctx.business.id, id);
  const { assertInvoiceDeliveryReviewed } = await import("@/lib/show-ops/invoice-delivery-fingerprint");
  assertInvoiceDeliveryReviewed({
    expected: String(formData.get("evidence_fingerprint") || ""), actual: evidenceFingerprint,
    reviewed: formData.get("attachments_reviewed") === "1", missingCount: evidence.missing.length,
    missingAcknowledged: formData.get("missing_photos_acknowledged") === "1",
  });
  const invoiceNumber = String(inv.invoice_number || inv.verifactu_number);
  let to = overrideTo;
  if (!to && inv.supplier_id) {
    const { data: supplier, error } = await ctx.supabase
      .from("show_suppliers")
      .select("email")
      .eq("id", inv.supplier_id)
      .eq("business_id", ctx.business.id)
      .maybeSingle();
    if (error) throw new Error("Could not load the supplier email. Nothing was sent.");
    to = String(supplier?.email ?? "").trim().toLowerCase();
  }
  if (!to || !to.includes("@")) {
    throw new Error("Add a supplier email on Master data, or type one on this form.");
  }
  const currency = inv.currency;
  if (currency !== "eur" && currency !== "gbp" && currency !== "usd") throw new Error("Invoice currency is missing or unsupported.");
  const sent = await sendShowOpsInvoiceEmail({
    log: { businessId: ctx.business.id, kind: "invoice" },
    to,
    cc: ctx.user.email,
    replyTo: ctx.user.email,
    merchantName: inv.issuer_name || ctx.branding.displayName,
    supplierName: inv.recipient_name || inv.supplier_name,
    verifactuNumber: invoiceNumber,
    invoiceDate: inv.invoice_date,
    periodStart: inv.period_start,
    periodEnd: inv.period_end,
    dueDate: inv.due_date,
    totalAmount: Number(inv.total_amount),
    currency,
    paid: Boolean(inv.paid),
    invoiceAttachment: { filename, content: Buffer.from(bytes).toString("base64") },
    ticketAttachments: evidence.photos.map(({ filename, content }) => ({ filename, content })),
    lines: lines.map((l) => ({
      showDate: l.show_date || inv.invoice_date,
      guestName: l.description || l.guest_name || "Line",
      bookingRef: l.booking_ref || "",
      ticketNumber: l.supplier_ticket_number,
      adultNett: Number(l.adult_nett_total || 0),
      childNett: Number(l.child_nett_total || 0),
      lineTotal: Number(l.line_total),
    })),
  });
  if (!sent.ok) throw new Error(sent.message);

  const { error: logError } = await ctx.supabase
    .from("show_invoices")
    .update({ emailed_at: new Date().toISOString(), emailed_to: to, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("business_id", ctx.business.id);
  if (logError) throw new Error("Invoice email was sent, but its sent status could not be saved. Check delivery before sending again.");
  revalidateShowOps();
  redirect(`/dashboard/show-ops/invoices/${id}?emailed=1`);
}

export async function importCsvAction(formData: FormData): Promise<void> {
  const ctx = await requireGlobalShowOpsAdmin();
  const kind = String(formData.get("kind") ?? "").trim();
  const csv = String(formData.get("csv") ?? "");
  const lines = csv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) throw new Error("Paste CSV with a header row.");
  const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const rows = lines.slice(1).map((line) => {
    const cols = line.split(",").map((c) => c.trim());
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => {
      obj[h] = cols[i] ?? "";
    });
    return obj;
  });

  if (kind === "suppliers") {
    const payload = rows.map((r) => ({
      business_id: ctx.business.id,
      name: r.name || r.supplier,
      partner_type: r.partner_type || "agency",
      island: r.island || r.location || null,
      billing_mode: r.billing_mode === "invoice" ? "invoice" : "deposit",
      deposit_percent: Number(r.deposit_percent || 30),
      invoice_nett_percent: Number(r.invoice_nett_percent || 100),
    })).filter((r) => r.name);
    const { error } = await ctx.supabase.from("show_suppliers").insert(payload);
    if (error) throw new Error(error.message);
  } else if (kind === "hotels") {
    const payload = rows.map((r) => ({
      business_id: ctx.business.id,
      name: r.name || r.hotel,
      island: r.island,
    })).filter((r) => r.name && r.island);
    const { error } = await ctx.supabase.from("show_hotels").insert(payload);
    if (error) throw new Error(error.message);
  } else if (kind === "stops") {
    const payload = rows.map((r, i) => ({
      business_id: ctx.business.id,
      island: r.island,
      resort: r.resort,
      stop_name: r.stop_name || r.stop || r.name,
      pickup_time: r.pickup_time || null,
      sort_order: Number(r.sort_order || i),
    })).filter((r) => r.island && r.resort && r.stop_name);
    const { error } = await ctx.supabase.from("show_bus_stops").insert(payload);
    if (error) throw new Error(error.message);
  } else {
    throw new Error("Unknown import kind.");
  }

  revalidateShowOps();
}

export async function updateShowOpsDailyReportAction(formData: FormData): Promise<void> {
  const ctx = await requireGlobalShowOpsAdmin();
  const emails = String(formData.get("office_report_emails") ?? "")
    .split(/[\n,;]+/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes("@"));
  const { error } = await ctx.supabase
    .from("businesses")
    .update({
      show_ops_config: { ...ctx.config, office_report_emails: emails },
      updated_at: new Date().toISOString(),
    })
    .eq("id", ctx.business.id);
  if (error) throw new Error(error.message);
  revalidateShowOps();
  revalidatePath("/dashboard/show-ops/settings");
}

export async function closeSaleAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsRole("office");
  const show_date = String(formData.get("show_date") ?? "").trim();
  const island = String(formData.get("island") ?? "").trim();
  const product_id = String(formData.get("product_id") ?? "").trim() || null;
  const close_kind = String(formData.get("close_kind") ?? "") === "part" ? "part" : "full";
  const note = String(formData.get("note") ?? "").trim() || null;
  const next =
    safeShowOpsNext(String(formData.get("next") ?? "")) ||
    `/dashboard/show-ops/calendar?date=${encodeURIComponent(show_date)}&island=${encodeURIComponent(island)}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(show_date) || !island) {
    redirect(`${next}${next.includes("?") ? "&" : "?"}error=${encodeURIComponent("Pick a night and island.")}`);
  }

  const { data: product } = product_id
    ? await ctx.supabase
        .from("show_products")
        .select("id,name")
        .eq("id", product_id)
        .eq("business_id", ctx.business.id)
        .maybeSingle()
    : { data: null };

  let del = ctx.supabase
    .from("show_night_closes")
    .delete()
    .eq("business_id", ctx.business.id)
    .eq("show_date", show_date)
    .eq("island", island);
  del = product_id ? del.eq("product_id", product_id) : del.is("product_id", null);
  const { error: delErr } = await del;
  if (delErr) {
    redirect(`${next}${next.includes("?") ? "&" : "?"}error=${encodeURIComponent(delErr.message.slice(0, 180))}`);
  }
  const { error: insErr } = await ctx.supabase.from("show_night_closes").insert({
    business_id: ctx.business.id,
    show_date,
    island,
    product_id,
    close_kind,
    note,
    emailed_at: null,
    created_by: ctx.user.id,
  });
  if (insErr) {
    redirect(`${next}${next.includes("?") ? "&" : "?"}error=${encodeURIComponent(insErr.message.slice(0, 180))}`);
  }

  const { data: partners } = CLOSE_SALE_EMAILS_ON
    ? await ctx.supabase.from("show_suppliers").select("name,email,island,active").eq("business_id", ctx.business.id)
    : { data: [] };
  const rec = closeSaleRecipients(partners ?? [], island);
  const copy = closeSaleCopy({
    kind: close_kind,
    merchantName: ctx.branding.displayName,
    island,
    showDate: show_date,
    showName: product?.name ?? null,
    note,
  });
  const sent =
    rec.length > 0
      ? await sendShowOpsHtmlEmail({
          to: rec.map((r) => r.email),
          subject: copy.subject,
          html: copy.html,
          text: copy.text,
          log: { businessId: ctx.business.id, kind: "sale_closed" },
        })
      : { ok: false as const };
  const emailed = sent.ok ? rec.filter((r) => filterShowOpsOutboundTo(r.email).length).length : 0;
  if (emailed > 0) {
    await ctx.supabase
      .from("show_night_closes")
      .update({ emailed_at: new Date().toISOString() })
      .eq("business_id", ctx.business.id)
      .eq("show_date", show_date)
      .eq("island", island);
  }
  if (close_kind === "full") after(() => pushChannelAvailability(ctx.business.id, product_id ? { productId: product_id } : { island }, [show_date]));
  revalidateShowOps();
  redirect(`${next}${next.includes("?") ? "&" : "?"}closed=1&emailed=${emailed}`);
}

export async function reopenSaleAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsRole("office");
  const id = String(formData.get("id") ?? "").trim();
  const show_date = String(formData.get("show_date") ?? "").trim();
  const island = String(formData.get("island") ?? "").trim();
  const next =
    safeShowOpsNext(String(formData.get("next") ?? "")) ||
    `/dashboard/show-ops/calendar?date=${encodeURIComponent(show_date)}&island=${encodeURIComponent(island)}`;
  if (!id) redirect(next);
  const { error } = await ctx.supabase
    .from("show_night_closes")
    .delete()
    .eq("id", id)
    .eq("business_id", ctx.business.id);
  if (error) {
    redirect(`${next}${next.includes("?") ? "&" : "?"}error=${encodeURIComponent(error.message.slice(0, 180))}`);
  }
  after(() => pushChannelAvailability(ctx.business.id, { island }, [show_date]));
  revalidateShowOps();
  redirect(`${next}${next.includes("?") ? "&" : "?"}reopened=1`);
}

/**
 * Night sale status (Joel, 6 Nov 2026): flip one cross — Transport, Partial stop
 * sale or Full stop sale — for a show night on an island. Record only, so it
 * never blocks bookings or emails anyone; Part close / Full close does that.
 */
export async function toggleNightSaleStatusAction(formData: FormData): Promise<void> {
  const ctx = await requireShowOpsAction("booker", ["calendar", "outlook"]);
  const show_date = String(formData.get("show_date") ?? "").trim();
  const island = String(formData.get("island") ?? "").trim();
  const field = String(formData.get("field") ?? "").trim();
  const next =
    safeShowOpsNext(String(formData.get("next") ?? "")) ||
    `/dashboard/show-ops/calendar?date=${encodeURIComponent(show_date)}&island=${encodeURIComponent(island)}`;
  // Outlook passes a #section anchor so the page lands back on the same island.
  const fail = (msg: string) => {
    const [path, hash] = next.split("#", 2);
    redirect(`${path}${path.includes("?") ? "&" : "?"}error=${encodeURIComponent(msg.slice(0, 180))}${hash ? `#${hash}` : ""}`);
  };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(show_date) || !island || !isSaleStatusField(field)) {
    fail("Pick a night, island and status.");
    return;
  }
  if (!islandAllowed(ctx.allowedIslands, island)) {
    fail("You do not have access to that island.");
    return;
  }
  const { data: current, error: readErr } = await ctx.supabase
    .from("show_night_sale_status")
    .select("id,transport_closed,part_stop_sale,full_stop_sale")
    .eq("business_id", ctx.business.id)
    .eq("show_date", show_date)
    .eq("island", island)
    .maybeSingle();
  if (readErr) {
    fail(/show_night_sale_status/.test(readErr.message) ? "Sale status is not set up in the database yet." : readErr.message);
    return;
  }
  const row = (current ?? {}) as Partial<Record<SaleStatusField, boolean>>;
  // Shown as "Last changed by nicola · 5 Nov, 21:00" — the email name is enough to know who.
  const who = (ctx.user.email?.split("@")[0] || "").trim().slice(0, 80) || null;
  const { error } = await ctx.supabase.from("show_night_sale_status").upsert(
    {
      business_id: ctx.business.id,
      show_date,
      island,
      transport_closed: Boolean(row.transport_closed),
      part_stop_sale: Boolean(row.part_stop_sale),
      full_stop_sale: Boolean(row.full_stop_sale),
      [field]: !row[field],
      updated_by: ctx.user.id,
      updated_by_name: who,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "business_id,show_date,island" },
  );
  if (error) {
    fail(error.message);
    return;
  }
  revalidatePath("/dashboard/show-ops/calendar");
  revalidatePath("/dashboard/show-ops/outlook");
  redirect(next);
}

/** Used by commercial stats — no-op write, kept for future. */
export async function noopPax(adults: number, children: number, infants: number) {
  return paxTotal(adults, children, infants);
}

export async function setShowOpsMemberIslandsAction(formData: FormData): Promise<void> {
  const ctx = await requireGlobalShowOpsAdmin();
  const memberId = String(formData.get("member_id") ?? "").trim();
  if (!memberId) throw new Error("Member required.");
  const { data, error } = await ctx.supabase.from("show_ops_members")
    .update({ allowed_islands: parseMemberIslands(formData, ctx.config.islands) })
    .eq("id", memberId).eq("business_id", ctx.business.id).select("id");
  if (error || !data?.length) throw new Error("Could not change this member’s island access.");
  revalidateShowOps();
  revalidatePath("/partner");
}
