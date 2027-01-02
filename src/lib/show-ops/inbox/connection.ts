/**
 * The workspace's Twilio connection (show_ops_integrations, provider 'twilio').
 * Read with the service role, because the webhook has no signed-in user and
 * staff below Superadmin cannot read credential rows.
 */

import { decryptSecret } from "@/lib/show-ops/secrets";
import { showOpsMessagesLive } from "@/lib/show-ops/outbound";
import { normalisePhone } from "@/lib/show-ops/inbox/logic";
import { approvedMetaTemplate, TEMPLATE_PICKER, templateSpec, type TemplateKind } from "@/lib/show-ops/inbox/templates";
import type { InboxConnectionSummary, TwilioIntegrationMeta, TwilioVenue } from "@/lib/show-ops/inbox/types";
import type { MetaCreds } from "@/lib/show-ops/inbox/meta";
import type { TwilioCreds } from "@/lib/show-ops/inbox/twilio";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

export type TwilioConnection = {
  businessId: string;
  creds: TwilioCreds;
  meta: TwilioIntegrationMeta;
  status: string;
  /** Meta Cloud API credentials, when saved and readable. */
  metaCreds: MetaCreds | null;
};

/** WhatsApp is sent through Meta when chosen in Settings and its credentials are saved. */
export function usesMetaWhatsApp(c: Pick<TwilioConnection, "meta" | "metaCreds">): boolean {
  return c.meta.whatsapp_provider === "meta" && Boolean(c.metaCreds);
}

function parseVenues(raw: unknown): Record<string, TwilioVenue> {
  const out: Record<string, TwilioVenue> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [island, v] of Object.entries(raw as Record<string, unknown>)) {
    const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
    const address = typeof o.address === "string" ? o.address.trim() : "";
    const maps = typeof o.maps_url === "string" ? o.maps_url.trim() : "";
    if (address || maps) out[island] = { address, maps_url: /^https:\/\//.test(maps) ? maps : "" };
  }
  return out;
}

function parseTemplateLanguages(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [name, lang] of Object.entries(raw as Record<string, unknown>)) {
    if (/^[a-z0-9_]{1,512}$/.test(name) && typeof lang === "string" && /^[A-Za-z_]{2,10}$/.test(lang)) out[name] = lang;
  }
  return out;
}

/** Meta token + app secret, decrypted. Null when not saved or unreadable. */
function metaCredsFrom(raw: unknown, meta: TwilioIntegrationMeta): MetaCreds | null {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (!meta.meta_phone_number_id || typeof o.meta_token_ct !== "string" || typeof o.meta_app_secret_ct !== "string") return null;
  try {
    return {
      accessToken: decryptSecret(o.meta_token_ct),
      appSecret: decryptSecret(o.meta_app_secret_ct),
      phoneNumberId: meta.meta_phone_number_id,
      wabaId: meta.meta_waba_id,
    };
  } catch {
    console.error("[show-ops inbox] could not decrypt the Meta token (SHOW_OPS_SECRETS_KEY changed?)");
    return null;
  }
}

export function parseTwilioMeta(raw: unknown): TwilioIntegrationMeta {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const s = (k: string) => (typeof o[k] === "string" ? (o[k] as string).trim() : "");
  const hx = (k: string) => (/^HX[0-9a-f]{32}$/i.test(s(k)) ? s(k) : "");
  return {
    account_sid: s("account_sid"),
    whatsapp_from: normalisePhone(s("whatsapp_from")) ?? "",
    sms_from: normalisePhone(s("sms_from")) ?? "",
    webhook_token: /^[0-9a-f]{40}$/.test(s("webhook_token")) ? s("webhook_token") : "",
    reopen_content_sid: hx("reopen_content_sid"),
    reopen_uses_name: o.reopen_uses_name === true,
    booking_content_sid: hx("booking_content_sid"),
    booking_transport_content_sid: hx("booking_transport_content_sid"),
    pickup_content_sid: hx("pickup_content_sid"),
    feedback_content_sid: hx("feedback_content_sid"),
    marketing_content_sid: hx("marketing_content_sid"),
    venues: parseVenues(o.venues),
    whatsapp_provider: o.whatsapp_provider === "meta" ? "meta" : "twilio",
    meta_phone_number_id: /^\d{6,25}$/.test(s("meta_phone_number_id")) ? s("meta_phone_number_id") : "",
    meta_waba_id: /^\d{6,25}$/.test(s("meta_waba_id")) ? s("meta_waba_id") : "",
    meta_token_hint: s("meta_token_hint"),
    meta_templates: parseTemplateLanguages(o.meta_templates),
    meta_url_buttons: parseUrlButtons(o.meta_template_bodies),
    meta_header_images: parseHeaderImages(o.meta_template_bodies),
    hint: s("hint"),
  };
}

/** name → URL-button index, from the template bodies saved at the last Re-check. */
export function parseUrlButtons(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [name, v] of Object.entries(raw as Record<string, unknown>)) {
    const i = v && typeof v === "object" ? (v as { urlButton?: unknown }).urlButton : undefined;
    if (typeof i === "number" && Number.isInteger(i) && i >= 0 && i < 10) out[name] = i;
  }
  return out;
}

/** Names of templates whose approved version has an IMAGE header, from the last Re-check. */
export function parseHeaderImages(raw: unknown): Record<string, true> {
  const out: Record<string, true> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [name, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v && typeof v === "object" && (v as { headerImage?: unknown }).headerImage === true) out[name] = true;
  }
  return out;
}

function toConnection(row: { business_id: string; secret_ciphertext: string; status: string; meta: unknown } | null): TwilioConnection | null {
  if (!row || row.status === "disabled") return null;
  const meta = parseTwilioMeta(row.meta);
  if (!meta.account_sid) return null;
  let authToken: string;
  try {
    authToken = decryptSecret(row.secret_ciphertext);
  } catch {
    console.error("[show-ops inbox] could not decrypt the Twilio token (SHOW_OPS_SECRETS_KEY changed?)");
    return null;
  }
  return {
    businessId: row.business_id,
    creds: { accountSid: meta.account_sid, authToken },
    meta,
    status: row.status,
    metaCreds: metaCredsFrom(row.meta, meta),
  };
}

export async function loadTwilioConnection(businessId: string): Promise<TwilioConnection | null> {
  const admin = createSupabaseServiceRoleClient();
  const { data } = await admin
    .from("show_ops_integrations")
    .select("business_id,secret_ciphertext,status,meta")
    .eq("business_id", businessId)
    .eq("provider", "twilio")
    .maybeSingle();
  return toConnection(data);
}

/** The webhook URL carries a random token that names the workspace. */
export async function loadTwilioConnectionByWebhookToken(token: string): Promise<TwilioConnection | null> {
  if (!/^[0-9a-f]{40}$/.test(token)) return null;
  const admin = createSupabaseServiceRoleClient();
  const { data } = await admin
    .from("show_ops_integrations")
    .select("business_id,secret_ciphertext,status,meta")
    .eq("provider", "twilio")
    .eq("meta->>webhook_token", token)
    .maybeSingle();
  return toConnection(data);
}

/** Numbers that may be messaged while Show Ops is still in test mode (SHOW_OPS_PHONE_ALLOWLIST). */
export function phoneOutboundAllowed(phone: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (showOpsMessagesLive(env)) return true;
  const allow = String(env.SHOW_OPS_PHONE_ALLOWLIST ?? "")
    .split(/[,;\s]+/)
    .map((p) => normalisePhone(p))
    .filter((p): p is string => Boolean(p));
  return allow.includes(phone);
}

export function connectionSummary(c: TwilioConnection | null): InboxConnectionSummary {
  return {
    connected: Boolean(c),
    whatsapp: Boolean(c?.meta.whatsapp_from),
    sms: Boolean(c?.meta.sms_from),
    reopenTemplate: Boolean(c?.meta.whatsapp_from && templateRef(c, "reopen")),
    templates: c?.meta.whatsapp_from
      ? (["booking", "booking_transport", "pickup", "feedback", "marketing", "reopen"] as const)
          .filter((k) => templateRef(c, k))
          .map((kind) => ({ kind, ...TEMPLATE_PICKER[kind] }))
      : [],
    live: showOpsMessagesLive(),
  };
}

/** Base URL Twilio calls back on: this deployment's own host. */
export function inboxWebhookBase(): string {
  const explicit = process.env.SHOW_OPS_INBOX_WEBHOOK_BASE?.trim().replace(/\/$/, "");
  if (explicit) return explicit;
  const site = process.env.NEXT_PUBLIC_SHOW_OPS_URL?.trim().replace(/\/$/, "");
  if (site) return site;
  return "https://mht.solviosystems.com";
}

/** Where Meta sends guest messages and delivery ticks (Meta app → WhatsApp → Configuration). */
export function metaWebhookUrl(token: string): string {
  return `${inboxWebhookBase()}/api/show-ops/inbox/meta/${token}`;
}

export function inboundWebhookUrl(token: string): string {
  return `${inboxWebhookBase()}/api/show-ops/inbox/twilio/${token}`;
}

export function statusWebhookUrl(token: string): string {
  return `${inboxWebhookBase()}/api/show-ops/inbox/twilio/${token}/status`;
}

/**
 * How to send one kind of WhatsApp template on this connection: the Twilio Content
 * SID, or Meta's approved template by name and language. Null = not set up or not approved.
 */
export function templateRef(
  c: Pick<TwilioConnection, "meta" | "metaCreds">,
  kind: TemplateKind,
): { sid: string } | { name: string; language: string } | null {
  const spec = templateSpec(kind);
  if (usesMetaWhatsApp(c)) {
    return approvedMetaTemplate(spec, c.meta.meta_templates);
  }
  const sid = c.meta[spec.metaKey];
  return sid ? { sid } : null;
}
