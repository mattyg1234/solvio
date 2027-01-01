import { bookingExtrasSummary } from "@/lib/show-ops/invoice-supplements";
import { sendShowOpsMail } from "@/lib/notifications/show-ops-mail-from";
import { Resend } from "resend";

import { addBookingGuestToMailerLite } from "@/lib/show-ops/mailerlite";

import type { NotificationSendResult } from "@/lib/notifications/booking-emails";
import { sendBookingSms } from "@/lib/notifications/booking-sms";
import { isTwilioWhatsAppConfigured, sendBookingWhatsApp } from "@/lib/notifications/booking-whatsapp";
import { formatShowOpsMoney, showOpsDayName } from "@/lib/show-ops/calc";
import { buildGuestConfirmationPdf, confirmationAvailableFor, guestPaidAndBalance, loadConfirmationTemplate } from "@/lib/show-ops/confirmation-pdf";
import { renderMhtConfirmationEmail } from "@/lib/notifications/mht-confirmation-email";
import { firstName, normalisePhone } from "@/lib/show-ops/inbox/logic";
import { templateVariables } from "@/lib/show-ops/inbox/templates";
import type { TwilioVenue } from "@/lib/show-ops/inbox/types";
import { filterShowOpsOutboundTo, showOpsMessagesLive, showOpsOutboundHeldResult } from "@/lib/show-ops/outbound";
import { type SentEmailLog, withSentEmailLog } from "@/lib/show-ops/sent-email-log";
import { parsePrivatePickupLabel, pickupKindFromBooking, privateTransferLine } from "@/lib/show-ops/private-pickup";
import type { ShowOpsCurrency } from "@/lib/show-ops/types";

export type GuestTicketInput = {
  merchantName: string;
  bookingRef: string;
  guestName: string;
  guestEmail?: string | null;
  guestMobile?: string | null;
  showName: string;
  extrasSummary?: string;
  showDate: string;
  adults: number;
  children: number;
  infants: number;
  hotelName?: string | null;
  transportRequired: boolean;
  pickupStopName?: string | null;
  pickupTime?: string | null;
  billingMode: string;
  totalCost?: number | null;
  depositAmount?: number | null;
  balanceRemaining?: number | null;
  currency: ShowOpsCurrency;
  dietaryNotes?: string | null;
  /** Public ticket page — QR at the door. */
  ticketUrl?: string | null;
  /** AM / PM show when stored. */
  showTime?: string | null;
  /** Re-send after a pick-up time/stop change — leads with what changed. */
  updated?: boolean;
  /** Re-send after the office edited the booking — full updated confirmation (WhatsApp booking template). */
  amended?: boolean;
  /** bus / private / own_way. Older rows without it are read from the pick-up label. */
  pickupKind?: string | null;
  /** Resort zone code (PDC, CT…) for a private transfer. */
  privateZone?: string | null;
  /** Booking island — Tenerife / Lanzarote emails carry Ruth's confirmation PDF. */
  island?: string | null;
  /** Operator logo for the top of the confirmation email. */
  logoUrl?: string | null;
  /**
   * The workspace and booking. With them, texts go through the workspace's own
   * Twilio (Settings → WhatsApp & SMS) and are logged in its customer inbox.
   */
  businessId?: string | null;
  bookingId?: string | null;
};

/** Total / Paid / To pay — the same three lines as the printed confirmation. */
function moneyRows(input: GuestTicketInput): Array<[string, string]> {
  if (input.billingMode !== "deposit" || input.totalCost == null) return [];
  const money = (n: number) => formatShowOpsMoney(n, input.currency);
  const total = Number(input.totalCost);
  const { paid, balance } = guestPaidAndBalance(total, input.balanceRemaining, input.depositAmount);
  return [
    ["Total", money(total)],
    ["Paid", money(paid)],
    ["To pay on the night", balance > 0 ? money(balance) : "Nothing — paid in full"],
  ];
}

/** Ruth's PDF confirmation, for the islands her template covers. Null elsewhere or on failure. */
async function confirmationAttachment(input: GuestTicketInput): Promise<{ filename: string; content: Buffer } | null> {
  if (!confirmationAvailableFor(input.island)) return null;
  try {
    const bytes = await buildGuestConfirmationPdf(await loadConfirmationTemplate(), {
      bookingRef: input.bookingRef,
      guestName: input.guestName,
      showName: input.showName,
      showDate: input.showDate,
      adults: input.adults,
      children: input.children,
      infants: input.infants,
      hotelName: input.hotelName,
      transportRequired: input.transportRequired,
      pickupKind: input.pickupKind,
      pickupStopName: input.pickupStopName,
      pickupTime: input.pickupTime,
      privateZone: input.privateZone,
      dietaryNotes: input.dietaryNotes,
      billingMode: input.billingMode,
      totalCost: input.totalCost,
      balanceRemaining: input.balanceRemaining,
      depositAmount: input.depositAmount,
      currency: input.currency,
      ticketUrl: input.ticketUrl,
    });
    return { filename: `booking-confirmation-${input.bookingRef}.pdf`, content: Buffer.from(bytes) };
  } catch (e) {
    console.error("[guest-ticket-email] confirmation PDF not attached:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** Private transfer? From the kind when stored, else from the "Private PDC · Villa" label. */
function isPrivateTransfer(input: GuestTicketInput): boolean {
  return (
    pickupKindFromBooking({
      pickup_kind: input.pickupKind,
      transport_required: input.transportRequired,
      pickup_stop_name: input.pickupStopName,
    }) === "private"
  );
}

function privateLine(input: GuestTicketInput): string {
  const zone = input.privateZone || parsePrivatePickupLabel(input.pickupStopName)?.zone || null;
  return privateTransferLine(zone);
}

function resendClient(): Resend | null {
  const apiKey =
    process.env.SOLVIO_RESEND_API_KEY?.trim() || process.env.RESEND_API_KEY?.trim() || process.env.RESEND_API_TOKEN?.trim();
  if (!apiKey) return null;
  return new Resend(apiKey);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** "Wednesday 3 March 2027" — how guests read the date. */
function dateLine(input: GuestTicketInput): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(input.showDate)) return `${templateDate(input.showDate)} ${input.showDate.slice(0, 4)}`;
  const day = showOpsDayName(input.showDate);
  return day ? `${day} ${input.showDate}` : input.showDate;
}

function pickupLine(input: GuestTicketInput): string {
  if (!input.transportRequired && isPrivateTransfer(input)) return `${privateLine(input)}.`;
  if (!input.transportRequired) return "Making your own way to the venue.";
  const time = input.pickupTime ? String(input.pickupTime).slice(0, 5) : null;
  if (input.pickupStopName && time) return `Bus pick-up: ${input.pickupStopName} at ${time}.`;
  if (input.pickupStopName) return `Bus pick-up: ${input.pickupStopName} — time to be confirmed.`;
  return "Bus pick-up details to be confirmed.";
}

function moneyLine(input: GuestTicketInput): string | null {
  if (input.billingMode !== "deposit" || input.totalCost == null) return null;
  const money = (n: number) => formatShowOpsMoney(n, input.currency);
  const { balance } = guestPaidAndBalance(Number(input.totalCost), input.balanceRemaining, input.depositAmount);
  if (balance > 0) return `Total ${money(Number(input.totalCost))} · balance to pay ${money(balance)}.`;
  return `Total ${money(Number(input.totalCost))} · paid in full.`;
}

function showTimeLine(input: GuestTicketInput): string | null {
  const raw = (input.showTime || "").trim().toUpperCase();
  if (raw === "AM") return "Morning show";
  if (raw === "PM") return "Evening show";
  return input.showTime?.trim() || null;
}

/** "2 adults, 1 child" for guests (the desk uses the short "2 ad 1 ch"). */
export function guestsLine(adults: number, children: number, infants: number): string {
  const part = (n: number, one: string, many: string) => (n > 0 ? `${n} ${n === 1 ? one : many}` : null);
  return [part(adults, "adult", "adults"), part(children, "child", "children"), part(infants, "infant", "infants")].filter(Boolean).join(", ") || "0";
}

/** Compact plain-text ticket — shared by SMS and the email text part. */
export function buildGuestTicketText(input: GuestTicketInput): string {
  const showTime = showTimeLine(input);
  const hi = firstName(input.guestName) || "there";
  const lines = [
    input.updated
      ? `Hi ${hi}, your pick-up details for ${input.merchantName} have changed (booking ${input.bookingRef}).`
      : input.amended
        ? `Hi ${hi}, your booking with ${input.merchantName} has been updated (booking ${input.bookingRef}).`
        : `Hi ${hi}, thanks for booking with ${input.merchantName} (booking ${input.bookingRef}).`,
    "",
    `Show: ${input.showName}`,
    `Date: ${dateLine(input)}${showTime ? ` · ${showTime}` : ""}`,
    `Guests: ${guestsLine(input.adults, input.children, input.infants)}`,
  ];
  if (input.extrasSummary) lines.push(`Extras: ${input.extrasSummary}`);
  if (input.hotelName) lines.push(`Hotel: ${input.hotelName}`);
  lines.push(pickupLine(input));
  const money = moneyLine(input);
  if (money) lines.push(money);
  if (input.ticketUrl) lines.push("", `Your ticket with QR code: ${input.ticketUrl}`);
  else lines.push(`Show this message on arrival. Ref ${input.bookingRef}.`);
  return lines.join("\n");
}

/** "Friday 6 November", as the WhatsApp templates read. */
function templateDate(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).replace(",", "");
}

/**
 * Which WhatsApp template a ticket or pick-up text uses, with its blanks in the order
 * inbox/templates.ts gives them. Bus or private pick-up → with transport; own way →
 * no transport, which needs the island's venue (Settings → WhatsApp & SMS). A pick-up
 * change for a guest making their own way has no template. Null = send free text or SMS.
 */
export function guestTicketTemplate(
  input: GuestTicketInput,
  venues: Record<string, TwilioVenue> = {},
): { kind: "booking" | "booking_transport" | "pickup"; variables: Record<string, string> } | null {
  const transport = input.transportRequired || isPrivateTransfer(input);
  const island = input.island?.trim() || "";
  const guests = String((input.adults || 0) + (input.children || 0) + (input.infants || 0));
  const time = input.pickupTime ? String(input.pickupTime).slice(0, 5) : "To be confirmed";
  const point = input.transportRequired
    ? input.pickupStopName?.trim() || "To be confirmed"
    : input.pickupStopName?.trim() || privateLine(input);
  const name = firstName(input.guestName);
  // The ticket token fills a "View my ticket" link button (…/ticket/{{1}}) when the template has one.
  const token = input.ticketUrl ? input.ticketUrl.replace(/\/$/, "").split("/").pop() ?? "" : "";
  // …and its QR code picture fills an IMAGE header when the template has one.
  const qr = token && input.ticketUrl ? `${input.ticketUrl.replace(/\/$/, "")}/qr` : "";
  const withTicket = (v: Record<string, string>) => (token ? { ...v, ticket: token, ...(qr ? { ticket_qr: qr } : {}) } : v);
  if (input.updated) {
    if (!transport) return null;
    return { kind: "pickup", variables: withTicket(templateVariables([name, island, time, point])) };
  }
  if (transport) {
    return {
      kind: "booking_transport",
      variables: withTicket(templateVariables([name, island, templateDate(input.showDate), guests, time, point])),
    };
  }
  const venue = venues[island];
  if (!venue?.address || !venue.maps_url) return null;
  return {
    kind: "booking",
    variables: withTicket(templateVariables([name, island, templateDate(input.showDate), guests, venue.address, venue.maps_url])),
  };
}

/** Subject + HTML of the confirmation email, shared by the sender and previews/tests. */
export function buildGuestTicketEmail(input: GuestTicketInput, hasAttachment: boolean): { subject: string; html: string; rows: Array<[string, string]> } {
  const attachment = hasAttachment;
  const rows: Array<[string, string]> = [
    ["Show", input.showName],
    ["Date", dateLine(input)],
  ];
  const showTime = showTimeLine(input);
  if (showTime) rows.push(["Show time", showTime]);
  rows.push(["Guests", guestsLine(input.adults, input.children, input.infants)]);
  if (input.extrasSummary) rows.push(["Extras", input.extrasSummary]);
  if (input.hotelName) rows.push(["Hotel", input.hotelName]);
  rows.push([
    "Transport",
    input.transportRequired
      ? `${input.pickupStopName ?? "Pick-up to be confirmed"}${input.pickupTime ? ` · ${String(input.pickupTime).slice(0, 5)}` : ""}`
      : isPrivateTransfer(input)
        ? privateLine(input)
        : "Own way",
  ]);
  rows.push(...moneyRows(input));
  if (input.dietaryNotes) rows.push(["Dietary", input.dietaryNotes]);
  const qrSrc = input.ticketUrl ? `${input.ticketUrl.replace(/\/$/, "")}/qr` : "";

  const subject = input.updated
    ? `Updated pick-up · ${input.showName} · ${input.bookingRef}`
    : input.amended
      ? `Updated booking confirmation · ${input.showName} · ${input.bookingRef}`
      : `Booking confirmation · ${input.showName} · ${input.bookingRef}`;
  // Tenerife / Lanzarote: the email IS Ruth's confirmation, section for section.
  if (confirmationAvailableFor(input.island)) {
    const html = renderMhtConfirmationEmail(
      {
        bookingRef: input.bookingRef,
        guestName: input.guestName,
        showName: input.showName,
        showDate: input.showDate,
        adults: input.adults,
        children: input.children,
        infants: input.infants,
        hotelName: input.hotelName,
        transportRequired: input.transportRequired,
        pickupKind: input.pickupKind,
        pickupStopName: input.pickupStopName,
        pickupTime: input.pickupTime,
        privateZone: input.privateZone,
        dietaryNotes: input.dietaryNotes,
        billingMode: input.billingMode,
        totalCost: input.totalCost,
        balanceRemaining: input.balanceRemaining,
      depositAmount: input.depositAmount,
        currency: input.currency,
        ticketUrl: input.ticketUrl,
      },
      { logoUrl: input.logoUrl, merchantName: input.merchantName, updated: input.updated, amended: input.amended, extrasSummary: input.extrasSummary, showTime: showTimeLine(input), attachmentNote: attachment },
    );
    return { subject, html, rows };
  }
  const html = `
      <div style="font-family:ui-sans-serif,system-ui,sans-serif;max-width:560px;margin:0 auto;color:#0f172a">
        <p style="font-size:16px">Hi ${escapeHtml(input.guestName.split(" ")[0] || input.guestName)},</p>
        <p style="font-size:15px;line-height:1.5">${
          input.updated
            ? `Your pick-up details for <strong>${escapeHtml(input.merchantName)}</strong> have changed — here is your updated ticket:`
            : input.amended
              ? `Your booking with <strong>${escapeHtml(input.merchantName)}</strong> has been updated. Here are your latest details:`
              : `You're booked with <strong>${escapeHtml(input.merchantName)}</strong>. Here's your booking confirmation${attachment ? " — the full confirmation is attached as a PDF" : ""}:`
        }</p>
        <p style="font-size:20px;font-weight:700;margin:14px 0 4px">${escapeHtml(input.showName)}</p>
        <p style="font-size:15px;margin:0 0 14px;color:#334155">${escapeHtml(dateLine(input))} · ref <strong>${escapeHtml(input.bookingRef)}</strong></p>
        ${
          qrSrc
            ? `<p style="text-align:center;margin:18px 0"><img src="${escapeHtml(qrSrc)}" width="200" height="200" alt="Ticket QR" style="width:200px;height:200px" /></p>`
            : ""
        }
        ${
          input.ticketUrl
            ? `<p style="text-align:center;margin:0 0 18px"><a href="${escapeHtml(input.ticketUrl)}" style="display:inline-block;background:#0f766e;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:600">View your ticket</a></p>`
            : ""
        }
        <table style="border-collapse:collapse;width:100%;font-size:14px">
          ${rows
            .map(
              ([k, v]) => `
            <tr>
              <td style="padding:7px 10px 7px 0;color:#64748b;white-space:nowrap;vertical-align:top">${escapeHtml(k)}</td>
              <td style="padding:7px 0;font-weight:600">${escapeHtml(v)}</td>
            </tr>`,
            )
            .join("")}
        </table>
        <p style="color:#64748b;font-size:13px;margin-top:24px">Show the QR at the door${input.transportRequired ? " and on the bus" : ""}.${attachment ? " Your attached confirmation has the timings, menu and venue address." : ""} See you there!</p>
      </div>
    `;
  return { subject, html, rows };
}

/** Emails the ticket and records it in the workspace's Sent log. */
export async function sendGuestTicketEmail(input: GuestTicketInput): Promise<NotificationSendResult> {
  const log: SentEmailLog | null = input.businessId
    ? { businessId: input.businessId, bookingId: input.bookingId ?? null, kind: input.updated || input.amended ? "ticket_update" : "ticket" }
    : null;
  return withSentEmailLog(log, { to: input.guestEmail, subject: buildGuestTicketEmail(input, false).subject }, () =>
    sendGuestTicketEmailInner(input),
  );
}

async function sendGuestTicketEmailInner(input: GuestTicketInput): Promise<NotificationSendResult> {
  const client = resendClient();
  const to = filterShowOpsOutboundTo(input.guestEmail?.trim() ?? "")[0] ?? "";
  if (!to) return showOpsOutboundHeldResult();
  if (!client) return { ok: false, reason: "not_configured", message: "Email is not configured." };
  if (!to.includes("@")) return { ok: false, reason: "invalid_recipient", message: "Guest email is missing." };

  const attachment = await confirmationAttachment(input);
  const mail = buildGuestTicketEmail(input, Boolean(attachment));

  const { data, error } = await sendShowOpsMail(client, {
    to,
    subject: mail.subject,
    attachments: attachment ? [attachment] : undefined,
    html: mail.html,
    text: buildGuestTicketText(input),
  });
  if (error) {
    console.error("[guest-ticket-email] Resend error:", error.message);
    return { ok: false, reason: "provider_error", message: error.message };
  }
  // Booking email sent → guest goes into MHT's MailerLite groups (MHT Hub guests + island).
  await addBookingGuestToMailerLite({ businessId: input.businessId, email: to, guestName: input.guestName, mobile: input.guestMobile ?? null, island: input.island });
  return { ok: true, id: data?.id };
}

/**
 * Phone delivery: WhatsApp first (about a third the cost of SMS and far better read
 * rates in Spain/UK), falling back to SMS when WhatsApp is not configured or fails.
 */
export async function sendGuestTicketSms(input: GuestTicketInput): Promise<NotificationSendResult> {
  const live = showOpsMessagesLive();
  const phone = input.guestMobile?.trim() ?? "";
  if (!live) {
    // Test mode: only SHOW_OPS_PHONE_ALLOWLIST numbers, and only through the workspace's own Twilio.
    const { phoneOutboundAllowed } = await import("@/lib/show-ops/inbox/connection");
    if (!input.businessId || !phoneOutboundAllowed(normalisePhone(phone) ?? "")) return showOpsOutboundHeldResult();
  }
  if (!phone) return { ok: false, reason: "invalid_recipient", message: "Guest mobile is missing." };
  const body = buildGuestTicketText(input);

  // The operator's own WhatsApp/SMS, logged in its inbox so the guest's reply lands next to it.
  if (input.businessId) {
    const { sendBusinessTextToGuest } = await import("@/lib/show-ops/inbox/server");
    const own = await sendBusinessTextToGuest(input.businessId, {
      phone,
      body,
      bookingId: input.bookingId ?? null,
      guestName: input.guestName,
      template: (meta) => guestTicketTemplate(input, meta.venues),
    });
    if (own.ok) return { ok: true };
    if (own.reason !== "not_configured" || !live) return own;
  }

  if (isTwilioWhatsAppConfigured()) {
    const wa = await sendBookingWhatsApp({ phoneE164: phone, body });
    if (wa.ok) return wa;
    console.warn("[guest-ticket] WhatsApp failed, falling back to SMS:", wa.message);
  }
  return sendBookingSms({ phoneE164: phone, body });
}

/** Send the ticket to whichever contact details exist. Never throws. */
export async function sendGuestTicket(
  input: GuestTicketInput,
): Promise<{ email: NotificationSendResult | null; sms: NotificationSendResult | null }> {
  const out: { email: NotificationSendResult | null; sms: NotificationSendResult | null } = { email: null, sms: null };
  try {
    if (input.guestEmail?.trim()) out.email = await sendGuestTicketEmail(input);
  } catch (e) {
    console.error("[guest-ticket] email failed:", e);
    out.email = { ok: false, reason: "provider_error", message: "Email send failed." };
  }
  try {
    if (input.guestMobile?.trim()) out.sms = await sendGuestTicketSms(input);
  } catch (e) {
    console.error("[guest-ticket] sms failed:", e);
    out.sms = { ok: false, reason: "provider_error", message: "SMS send failed." };
  }
  return out;
}

/**
 * Stripe webhook / background: load booking + send ticket with QR link. Never throws.
 * The bus list re-sends pick-up details with `updated` and can limit the channel.
 */
export async function sendGuestTicketByBookingId(
  bookingId: string,
  options: { updated?: boolean; channels?: { email: boolean; sms: boolean } } = {},
): Promise<{ email: NotificationSendResult | null; sms: NotificationSendResult | null } | null> {
  const { createSupabaseServiceRoleClient } = await import("@/lib/supabase/server");
  const { brandingFromBusiness, parseShowOpsConfig } = await import("@/lib/show-ops/config");
  const { showOpsTicketUrl } = await import("@/lib/show-ops/ticket-token");
  const { getDeploymentSiteUrl } = await import("@/lib/deployment-site-url");

  const admin = createSupabaseServiceRoleClient();
  const { data: booking } = await admin
    .from("show_bookings")
    .select(
      "business_id,booking_ref,guest_name,guest_email,guest_mobile,extras_snapshot,show_name,show_date,island,ampm,adults,children,infants,hotel_name,transport_required,pickup_kind,private_zone,pickup_stop_name,pickup_time,billing_mode,total_cost,deposit_amount,balance_remaining,dietary_notes,cancelled_at,ticket_token",
    )
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking || booking.cancelled_at) return null;
  const channels = options.channels ?? { email: true, sms: true };
  const guestEmail = channels.email ? booking.guest_email : null;
  const guestMobile = channels.sms ? booking.guest_mobile : null;
  if (!guestEmail && !guestMobile) return null;

  const { data: biz } = await admin
    .from("businesses")
    .select("name,show_ops_display_name,show_ops_logo_url,logo_url,show_ops_config")
    .eq("id", booking.business_id)
    .maybeSingle();
  const branding = brandingFromBusiness(biz ?? {});
  const currency = parseShowOpsConfig(biz?.show_ops_config).currency;
  const token = booking.ticket_token ? String(booking.ticket_token) : "";
  return sendGuestTicket({
    updated: Boolean(options.updated),
    merchantName: branding.displayName,
    bookingRef: booking.booking_ref,
    guestName: booking.guest_name,
    guestEmail,
    guestMobile,
    showName: booking.show_name,
    extrasSummary: bookingExtrasSummary(booking.extras_snapshot),
    showDate: booking.show_date,
    adults: Number(booking.adults) || 0,
    children: Number(booking.children) || 0,
    infants: Number(booking.infants) || 0,
    hotelName: booking.hotel_name,
    transportRequired: Boolean(booking.transport_required),
    pickupStopName: booking.pickup_stop_name,
    pickupTime: booking.pickup_time,
    billingMode: String(booking.billing_mode ?? "deposit"),
    totalCost: booking.total_cost == null ? null : Number(booking.total_cost),
    depositAmount: booking.deposit_amount == null ? null : Number(booking.deposit_amount),
    balanceRemaining: booking.balance_remaining == null ? null : Number(booking.balance_remaining),
    currency,
    dietaryNotes: booking.dietary_notes,
    ticketUrl: token ? showOpsTicketUrl(getDeploymentSiteUrl(), token) : null,
    showTime: booking.ampm,
    pickupKind: booking.pickup_kind,
    privateZone: booking.private_zone,
    island: booking.island,
    logoUrl: branding.logoUrl,
    businessId: String(booking.business_id),
    bookingId,
  });
}
