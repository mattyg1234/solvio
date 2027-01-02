/**
 * WhatsApp templates the Hub sends on its own, one per kind of message.
 * WhatsApp only allows free text within 24 hours of the guest's last message;
 * after that, a Meta-approved template (a Twilio Content SID, HX…) is the only
 * way to reach them. Each kind has fixed numbered blanks, so the template in
 * Twilio must use {{1}}, {{2}}… in exactly this order. The booking and transport
 * wording is MHT's own (Joel's handover, 27 Oct). Nothing here touches the database.
 */

import type { TwilioIntegrationMeta } from "@/lib/show-ops/inbox/types";

export type TemplateKind = "booking" | "booking_transport" | "pickup" | "reopen" | "feedback" | "marketing";

export type TemplateSpec = {
  kind: TemplateKind;
  /** Where the HX… SID lives in show_ops_integrations.meta. */
  metaKey:
    | "booking_content_sid"
    | "booking_transport_content_sid"
    | "pickup_content_sid"
    | "reopen_content_sid"
    | "feedback_content_sid"
    | "marketing_content_sid";
  title: string;
  /** When the Hub sends it. */
  when: string;
  /** Name in Twilio / Meta. Meta sends approved templates by this name. */
  name: string;
  /** Other names the same wording was approved under in Meta (Vince's, 1 Nov). */
  aliases?: string[];
  /** What each numbered blank holds, with the sample Meta asks for. */
  blanks: Array<{ label: string; sample: string }>;
  /** The wording as approved. */
  wording: string;
};

const SIGN_OFF = "Queen Bee of MHT, Miss Shona & The MHT Guest Support Team xx";

export const TEMPLATE_SPECS: readonly TemplateSpec[] = [
  {
    kind: "booking",
    metaKey: "booking_content_sid",
    title: "Booking confirmed, making own way",
    when: "Sent when a booking without transport is made. Needs the venue address and Maps link for the island (below).",
    name: "mht_booking_no_transport",
    aliases: ["template_1__booking_without_transport"],
    blanks: [
      { label: "First name", sample: "Sarah" },
      { label: "Island", sample: "Tenerife" },
      { label: "Show date", sample: "Friday 6 November" },
      { label: "Number of guests", sample: "4" },
      { label: "Venue address", sample: "Calle Ejemplo 1, 38660 Costa Adeje" },
      { label: "Google Maps link", sample: "https://maps.app.goo.gl/example" },
    ],
    wording: [
      "Hi {{1}},",
      "",
      "Thank you for booking MHT in {{2}} on {{3}} for {{4}} guests!",
      "",
      "Our venue is located at:",
      "{{5}}",
      "",
      "Google Maps: {{6}}",
      "",
      "Please arrive at 7.00pm for check-in. All guests should be seated by 7.30pm.",
      "",
      "If you need any assistance before your visit, simply reply to this message and our team will be happy to help.",
      "",
      "We look forward to welcoming you for a fabulous evening!",
      "",
      SIGN_OFF,
    ].join("\n"),
  },
  {
    kind: "booking_transport",
    metaKey: "booking_transport_content_sid",
    title: "Booking confirmed, with transport",
    when: "Sent when a booking with a bus or private pick-up is made.",
    name: "mht_booking_with_transport",
    aliases: ["template_2__booking_with_transport"],
    blanks: [
      { label: "First name", sample: "Sarah" },
      { label: "Island", sample: "Tenerife" },
      { label: "Show date", sample: "Friday 6 November" },
      { label: "Number of guests", sample: "4" },
      { label: "Pick-up time", sample: "18:30" },
      { label: "Pick-up point", sample: "Hotel Bahia del Duque, main entrance" },
    ],
    wording: [
      "Hi {{1}},",
      "",
      "Thank you for booking MHT in {{2}} on {{3}} for {{4}} guests, including transport!",
      "",
      "Your transport details are:",
      "",
      "Pick-up time: {{5}}",
      "Pick-up point: {{6}}",
      "",
      "Please arrive at your pick-up point 10 minutes early and look out for a coach or minibus displaying the MHT sign.",
      "",
      "If there are any significant delays, our team will contact you on the night.",
      "",
      "Need any assistance? Simply reply to this message.",
      "",
      "We look forward to seeing you!",
      "",
      SIGN_OFF,
    ].join("\n"),
  },
  {
    kind: "pickup",
    metaKey: "pickup_content_sid",
    title: "Transport confirmed / changed",
    when: "Sent from the bus list when a guest's pick-up time or stop is confirmed or changes.",
    name: "mht_transport_confirmation",
    aliases: ["template_3__final_transport_confirmation__change"],
    blanks: [
      { label: "First name", sample: "Sarah" },
      { label: "Island", sample: "Tenerife" },
      { label: "Pick-up time", sample: "18:30" },
      { label: "Pick-up point", sample: "Hotel Bahia del Duque, main entrance" },
    ],
    wording: [
      "Hi {{1}},",
      "",
      "We're looking forward to welcoming you to tonight's MHT Show in {{2}}!",
      "",
      "Now that our transport arrangements are finalised, we're confirming your pick-up details:",
      "",
      "Pick-up time: {{3}}",
      "Pick-up point: {{4}}",
      "",
      "Please be at your pick-up point 10 minutes early and look out for a coach or minibus displaying the MHT sign.",
      "",
      "If there are any significant delays, our team will contact you.",
      "",
      "If you have any questions, simply reply to this message.",
      "",
      "See you tonight!",
      "",
      SIGN_OFF,
    ].join("\n"),
  },
  {
    kind: "reopen",
    metaKey: "reopen_content_sid",
    title: "Chat follow-up",
    when: "Sent from the inbox to message a guest after 24 hours.",
    name: "chat_follow_up",
    blanks: [{ label: "First name (optional)", sample: "Sarah" }],
    wording:
      "Hi {{1}}, this is MHT with an update about your booking. Please reply to this message so we can continue the chat.",
  },
  {
    kind: "feedback",
    metaKey: "feedback_content_sid",
    title: "After-show feedback",
    when: "Sent the morning after the show to guests who came (not no-shows or cancellations). Add a Visit website button with the feedback or review link in Meta.",
    name: "mht_after_show_feedback",
    aliases: ["template_4__aftershow_feedback__reviews"],
    blanks: [
      { label: "First name", sample: "Sarah" },
      { label: "Island", sample: "Tenerife" },
      { label: "Show date", sample: "Friday 6 November" },
    ],
    wording: [
      "Hi {{1}},",
      "",
      "We hope you had a fabulous time at the MHT Show in {{2}} on {{3}}.",
      "",
      "We'd love to hear what you thought of your evening. Your feedback means so much to our team and helps us continue spreading the MHT magic!",
      "",
      "You can complete our Guest Satisfaction Form or leave us a review on Tripadvisor or Google by tapping the button below.",
      "",
      "We hope to welcome you back again soon. Until then, keep laughing and being fabulous!",
      "",
      SIGN_OFF,
    ].join("\n"),
  },
  {
    kind: "marketing",
    metaKey: "marketing_content_sid",
    title: "Marketing permission",
    when: "Asks guests whether they'd like MHT news by WhatsApp and email. YES (typed or the Yes button) records consent and adds them to MailerLite; No thanks changes nothing; STOP opts out.",
    name: "mht_marketing_permission",
    aliases: ["template_5_marketing_permision"],
    blanks: [{ label: "First name", sample: "Sarah" }],
    wording: [
      "Hi {{1}},",
      "",
      "Would you like to hear from MHT now and again about new shows, special announcements and ticket releases?",
      "",
      "We promise to keep it occasional, and you can opt out at any time.",
      "",
      "If you'd like to receive MHT WhatsApp updates, please reply YES. If not, no problem at all - you don't need to do anything.",
      "",
      "Keep laughing and being fabulous!",
      "",
      SIGN_OFF,
    ].join("\n"),
  },
];

export function templateSpec(kind: TemplateKind): TemplateSpec {
  return TEMPLATE_SPECS.find((s) => s.kind === kind)!;
}

/** The approved Meta template for a spec, under its own name or an alias. */
export function approvedMetaTemplate(
  spec: TemplateSpec,
  approved: Record<string, string>,
): { name: string; language: string } | null {
  for (const name of [spec.name, ...(spec.aliases ?? [])]) {
    if (approved[name]) return { name, language: approved[name] };
  }
  return null;
}

/**
 * One blank's value as WhatsApp accepts it: no new lines, tabs or runs of
 * spaces, never empty, and short enough to stay readable.
 */
export function templateValue(raw: unknown, max = 200): string {
  const flat = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return (flat || "-").slice(0, max);
}

/** Values in blank order → Twilio's ContentVariables ({"1": …, "2": …}). */
export function templateVariables(values: readonly unknown[]): Record<string, string> {
  const out: Record<string, string> = {};
  values.forEach((v, i) => {
    out[String(i + 1)] = templateValue(v);
  });
  return out;
}

/** A template's wording with its numbered blanks filled, as the guest reads it. */
export function fillTemplateWording(spec: TemplateSpec, values: readonly unknown[]): string {
  return spec.wording.replace(/\{\{(\d+)\}\}/g, (_, n: string) => templateValue(values[Number(n) - 1]));
}

/** What staff read in the inbox template picker: when to use it and what the guest gets. */
export const TEMPLATE_PICKER: Record<TemplateKind, { title: string; description: string; needsBooking: boolean }> = {
  booking: {
    title: "Booking confirmation: making own way",
    description: "Guest gets their booking details with the venue address and map link. Use for a booking with no transport.",
    needsBooking: true,
  },
  booking_transport: {
    title: "Booking confirmation: with pick-up",
    description: "Guest gets their booking details with their pick-up point and time. Use for a booking with bus or private transport.",
    needsBooking: true,
  },
  pickup: {
    title: "Pick-up confirmed or changed",
    description: "Guest gets tonight's final pick-up point and time. Use when transport is finalised or a pick-up moves.",
    needsBooking: true,
  },
  feedback: {
    title: "After the show: leave a review",
    description: "Thanks the guest for coming and asks for a review. Sent automatically the day after the show; use this to send it by hand.",
    needsBooking: true,
  },
  marketing: {
    title: "Ask to receive offers",
    description: "Asks the guest if they'd like WhatsApp updates and offers. A YES or STOP reply is recorded on their booking.",
    needsBooking: false,
  },
  reopen: {
    title: "Start or re-open a chat",
    description: "A short hello so you can write freely once the guest replies.",
    needsBooking: false,
  },
};

/**
 * Until Meta approves a booking template with the QR picture or a "View my ticket" button,
 * the guest's ticket link goes at the end of the template's last blank, so a tap opens
 * their QR code. Twilio templates and QR-capable Meta templates are left as they are.
 */
export function withTicketLinkInText(
  conn: { meta: Pick<TwilioIntegrationMeta, "meta_header_images" | "meta_url_buttons"> },
  ref: { sid: string } | { name: string; language: string },
  vars: Record<string, string>,
): Record<string, string> {
  if (!("name" in ref)) return vars;
  if (conn.meta.meta_header_images?.[ref.name] || typeof conn.meta.meta_url_buttons?.[ref.name] === "number") return vars;
  const qr = vars.ticket_qr;
  if (!qr || !/^https:\/\//.test(qr)) return vars;
  const last = Object.keys(vars)
    .filter((k) => /^\d+$/.test(k))
    .sort((a, b) => Number(a) - Number(b))
    .at(-1);
  if (!last) return vars;
  return { ...vars, [last]: `${vars[last]} · Your QR ticket: ${qr.replace(/\/qr$/, "")}` };
}
