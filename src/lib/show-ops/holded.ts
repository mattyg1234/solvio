/**
 * Holded connector — the operator's accounts package and legal invoice issuer
 * (Verifactu). Solvio pushes partner packs as draft sales invoices; Holded
 * assigns the legal number and reports to AEAT when the office approves.
 *
 * Pure mappers live here (unit-tested); network calls go through HoldedClient.
 *
 * Two Holded APIs: v1 API keys (32 hex, `key` header, /invoicing/v1, being retired)
 * and v2 API tokens (pat_…, Bearer, /v2, Oct 2026). HoldedClient picks the API from
 * the token and keeps one interface, so callers never care which one is in use.
 */

import { taxBaseFromGross } from "./invoice";

export const HOLDED_BASE = "https://api.holded.com/api";

export type HoldedTax = { id?: string; key: string; name: string; amount: number; scope?: string; legalTreatment?: string; category?: string };
export type HoldedIgicTaxApproval = { id: string; key: string; rate: number; legalTreatment: "igic"; category: "sales" };

export type HoldedContactInput = {
  name: string;
  code?: string | null;
  email?: string | null;
  /** Street line. */
  address?: string | null;
  postalCode?: string | null;
  city?: string | null;
  province?: string | null;
  /** ISO 3166-1 alpha-2. */
  countryCode?: string | null;
  isPerson?: boolean | null;
  /** Commercial name when it differs from the legal one. */
  tradeName?: string | null;
  tags?: string[];
  /** Holded contact type: partners we invoice are clients, people we pay are suppliers. */
  type?: "client" | "supplier";
};

export type HoldedItem = {
  name: string;
  desc?: string;
  units: number;
  subtotal: number;
  tax?: number;
  taxes?: string[];
};

export type HoldedInvoiceInput = {
  contactId: string;
  desc: string;
  date: number;
  dueDate?: number;
  items: HoldedItem[];
  notes?: string;
  tags?: string[];
  approveDoc: boolean;
  currency?: string;
};

export type HoldedDocumentSummary = {
  id: string;
  docNumber: string | null;
  draft: boolean;
  status: "draft" | "approved" | "paid";
  net: number;
  tax: number;
  total: number;
  paymentsPending: number;
  approvedAt: string | null;
};

export type HoldedDocumentTotals = Pick<HoldedDocumentSummary, "net" | "tax" | "total">;

export type HoldedTotalsComparison = {
  matches: boolean;
  expected: HoldedDocumentTotals;
  actual: HoldedDocumentTotals;
  difference: HoldedDocumentTotals;
};

export type HoldedCreditNoteInput = HoldedInvoiceInput;
export type HoldedDraftOperation = { reference: string; knownDocumentId?: string; ambiguous?: boolean };

export type HoldedStatus = "not_sent" | "creating" | "draft" | "approved" | "paid" | "corrected" | "error" | "failed" | "unknown";
export type HoldedReconciliationStatus = "not_required" | "required" | "reconciling" | "resolved" | "failed";

/**
 * Holded's tax catalogue has no legal-treatment field; the treatment is in the
 * key/name (s_igic_7, "IGIC 7%"). Normalise once so approvals can be checked.
 */
export function normaliseHoldedTax(raw: unknown): HoldedTax | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const t = raw as Record<string, unknown>;
  const key = typeof t.key === "string" ? t.key.trim() : "";
  const name = typeof t.name === "string" ? t.name.trim() : "";
  const amount = Number(t.amount);
  if (!key || !Number.isFinite(amount)) return null;
  const scope = typeof t.scope === "string" && t.scope ? t.scope : "sales";
  const legalTreatment = /igic/i.test(`${key} ${name}`) ? "igic" : /iva|vat/i.test(`${key} ${name}`) ? "iva" : "other";
  return { id: typeof t.id === "string" ? t.id : undefined, key, name, amount, scope, legalTreatment, category: scope };
}

/** Approved IGIC sales taxes live in the integration meta, keyed by rate ("7" → approval). */
export function parseIgicApprovals(meta: unknown): Record<string, HoldedIgicTaxApproval> {
  const out: Record<string, HoldedIgicTaxApproval> = {};
  const src = meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>).igic_taxes : null;
  if (!src || typeof src !== "object" || Array.isArray(src)) return out;
  for (const [rateKey, v] of Object.entries(src as Record<string, unknown>)) {
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const a = v as Record<string, unknown>;
    const rate = Number(a.rate);
    if (typeof a.id !== "string" || typeof a.key !== "string" || !Number.isFinite(rate)) continue;
    if (a.legalTreatment !== "igic" || a.category !== "sales") continue;
    out[String(rateKey)] = { id: a.id, key: a.key, rate, legalTreatment: "igic", category: "sales" };
  }
  return out;
}

export function rateKey(rate: number): string {
  return String(Math.round(Number(rate) * 100) / 100);
}

export function approvalForRate(approvals: Record<string, HoldedIgicTaxApproval>, rate: number): HoldedIgicTaxApproval | null {
  return approvals[rateKey(rate)] ?? null;
}

/** Whether a stored approval is this Holded tax: same id, or same key after Holded re-issued the id. */
export function approvalMatches(approval: HoldedIgicTaxApproval | null | undefined, tax: Pick<HoldedTax, "id" | "key">): boolean {
  return Boolean(approval) && (approval!.id === tax.id || approval!.key === tax.key);
}

/** Turn an approved Holded tax into the stored approval shape; refuses anything that is not IGIC on sales. */
export function approvalFromTax(tax: HoldedTax): HoldedIgicTaxApproval | null {
  if (!tax.id || tax.legalTreatment !== "igic" || (tax.scope ?? "sales") !== "sales") return null;
  return { id: tax.id, key: tax.key, rate: Math.round(Number(tax.amount) * 100) / 100, legalTreatment: "igic", category: "sales" };
}

export type HoldedInvoiceView = {
  label: string;
  tone: "neutral" | "ok" | "warn" | "bad";
  canSend: boolean;
  canRefresh: boolean;
  canReconcile: boolean;
};

/** What the finance screen should say and offer for a pack, from its lifecycle columns. */
export function holdedInvoiceView(inv: {
  holded_status?: string | null;
  holded_doc_number?: string | null;
  holded_document_id?: string | null;
  holded_error?: string | null;
  holded_reconciliation_status?: string | null;
  holded_verification_status?: string | null;
  holded_claimed_at?: string | null;
}, connected: boolean): HoldedInvoiceView {
  const status = String(inv.holded_status ?? "not_sent");
  const recon = String(inv.holded_reconciliation_status ?? "not_required");
  const hasDoc = Boolean(inv.holded_document_id);
  const num = inv.holded_doc_number || null;
  if (!connected && !hasDoc) return { label: "Holded not connected", tone: "neutral", canSend: false, canRefresh: false, canReconcile: false };
  if (recon === "required" || recon === "reconciling" || status === "unknown") {
    return {
      label: hasDoc && inv.holded_verification_status === "mismatch"
        ? `Totals in Holded differ from Solvio — check ${num || "the draft"} in Holded`
        : "Holded did not confirm the last write — reconcile before retrying",
      tone: "bad", canSend: false, canRefresh: hasDoc, canReconcile: true,
    };
  }
  switch (status) {
    case "creating": {
      const stale = inv.holded_claimed_at ? Date.now() - new Date(inv.holded_claimed_at).getTime() > 15 * 60 * 1000 : false;
      return { label: stale ? "A send to Holded stalled — reconcile to recover" : "Sending to Holded…", tone: "warn", canSend: false, canRefresh: false, canReconcile: stale };
    }
    case "draft": return { label: "Draft in Holded — waiting for the office to approve it there", tone: "warn", canSend: false, canRefresh: true, canReconcile: false };
    case "approved": return { label: `Issued by Holded as ${num || "—"} (Verifactu)`, tone: "ok", canSend: false, canRefresh: true, canReconcile: false };
    case "paid": return { label: `Paid in Holded · ${num || "numbered"}`, tone: "ok", canSend: false, canRefresh: true, canReconcile: false };
    case "corrected": return { label: `Corrected in Holded · ${num || ""}`.trim(), tone: "neutral", canSend: false, canRefresh: true, canReconcile: false };
    case "failed":
    case "error": return { label: `Holded error: ${inv.holded_error || "failed"}`, tone: "bad", canSend: !hasDoc, canRefresh: hasDoc, canReconcile: false };
    default: return { label: "Not sent to Holded yet", tone: "neutral", canSend: true, canRefresh: false, canReconcile: false };
  }
}

type PackLine = {
  description?: string | null;
  guest_name?: string | null;
  booking_ref?: string | null;
  supplier_ticket_number?: string | null;
  adults?: number | null;
  children?: number | null;
  adult_unit_price?: number | null;
  child_unit_price?: number | null;
  quantity?: number | null;
  unit_price?: number | null;
  vat_rate?: number | null;
  /** The net the Hub saved for the line; checked against the tax-included maths before sending. */
  net_total?: number | string | null;
  notes?: string | null;
  /** The island of the booking behind the line, for packs that cover several islands (one Viator invoice for all of them). */
  island?: string | null;
};

type Pack = {
  id: string;
  supplier_name: string;
  invoice_number?: string | null;
  period_start: string;
  period_end: string;
  invoice_date?: string | null;
  due_date?: string | null;
  notes?: string | null;
  island?: string | null;
  currency?: string | null;
};

const n = (v: unknown, fallback = 0) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : fallback;
};

/** Holded strips punctuation from tags; keep them lower-case alphanumerics so they round-trip. */
export function holdedTag(raw: string): string {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 40);
}

/**
 * MHT's offices. Each one is billed separately, so every Holded invoice and contact carries exactly one of these
 * tags: ACE, TFS or LPA, plus UK for the UK tour (Joel's partner sheet tags "UK TOUR GBP/EURO" as UK).
 */
export type HoldedOfficeTag = "ACE" | "TFS" | "LPA" | "UK";
const ISLAND_OFFICE_TAG: Record<string, HoldedOfficeTag> = { lanzarote: "ACE", tenerife: "TFS", grancanaria: "LPA", uktour: "UK" };
const OFFICE_PREFIX: Record<string, HoldedOfficeTag> = { ace: "ACE", tfs: "TFS", lpa: "LPA", uk: "UK" };

/**
 * The office (airport code) a document or partner belongs to: the island when it names one, otherwise the
 * partner's name prefix ("LPA Get Your Guide"). Gran Canaria partners are stored with island "ALL", so the
 * prefix is what places them. Null when neither says.
 */
export function holdedOfficeTag(where: { island?: string | null; name?: string | null }, prefer: "island" | "name" = "island"): HoldedOfficeTag | null {
  const fromIsland = ISLAND_OFFICE_TAG[holdedTag(where.island ?? "")] ?? null;
  const first = String(where.name ?? "").trim().toLowerCase().split(/[^a-z0-9]+/)[0] ?? "";
  const fromName = OFFICE_PREFIX[first] ?? null;
  return prefer === "name" ? fromName ?? fromIsland : fromIsland ?? fromName;
}

/**
 * Every office a partner or pack belongs to. One company partner (Viator, Get Your Guide, Tiqets) sells on
 * several islands and sends MHT one invoice for all of them, so its contact and invoices carry each island's tag.
 * A name prefix (TFS/ACE/LPA) still wins, so island partners keep exactly one tag.
 */
export function holdedOfficeTags(islands: Array<string | null | undefined>, name?: string | null): HoldedOfficeTag[] {
  const fromName = holdedOfficeTag({ name }, "name");
  if (fromName) return [fromName];
  const out: HoldedOfficeTag[] = [];
  for (const raw of islands) {
    for (const island of String(raw ?? "").split(",")) {
      const tag = ISLAND_OFFICE_TAG[holdedTag(island)];
      if (tag && !out.includes(tag)) out.push(tag);
    }
  }
  const order: HoldedOfficeTag[] = ["ACE", "TFS", "LPA", "UK"];
  return out.sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

/** Tags the Hub used to add before MHT settled on ACE/TFS/LPA only; dropped when a contact is updated. */
function isLegacyHubTag(tag: string): boolean {
  const t = holdedTag(tag);
  return t === "solvio" || /^island[a-z]+$/.test(t);
}

/**
 * Pick the Holded tax key for a rate. Prefers a Canary IGIC sales key when the
 * company is on the Canary regime; falls back to any sales-scope key with the
 * same rate; null means "send the bare percentage" and let Holded map it.
 */
export function pickHoldedTaxKey(taxes: HoldedTax[], rate: number, opts: { preferIgic?: boolean } = {}): string | null {
  const wanted = Math.round(n(rate) * 100) / 100;
  const sales = taxes.filter((t) => (t.scope ?? "sales") === "sales" && Math.round(n(t.amount) * 100) / 100 === wanted);
  if (!sales.length) return null;
  if (opts.preferIgic !== false) {
    const igic = sales.find((t) => /igic/i.test(`${t.key} ${t.name}`));
    if (igic) return igic.key;
  }
  const generic = sales.find((t) => /^s_/.test(t.key) && !/bu_|exento|rec/i.test(t.key));
  return (generic ?? sales[0]).key;
}

/** Resolve a deliberately configured Canary sales-tax key and verify it against Holded's tax catalogue. */
export function requireHoldedIgicTaxKey(taxes: HoldedTax[], rate: number, approval: HoldedIgicTaxApproval | null | undefined): string {
  if (!approval) throw new Error(`No approved Canary/IGIC sales tax is configured for ${strictMoney(rate, "tax rate")}%`);
  const id = requiredString(approval.id, "approved Holded tax id");
  const key = requiredString(approval.key, "approved Holded tax key");
  const wanted = moneyCents(rate, "tax rate");
  // Holded can give an account's tax a new id (MHT's IGIC 7% went from "s_igic_7" to an ObjectId on 27 Oct 2026);
  // the key is stable, so an approval still holds for the same key. Rate and treatment are checked below either way.
  const match = taxes.find((tax) => tax.id === id && tax.key === key) ?? taxes.find((tax) => tax.key === key);
  if (approval.legalTreatment !== "igic" || approval.category !== "sales" || !match || match.legalTreatment !== "igic" || match.category !== "sales" || match.scope !== "sales" || moneyCents(match.amount, "Holded tax rate") !== wanted || moneyCents(approval.rate, "approved tax rate") !== wanted) {
    throw new Error(`Approved Holded tax ${key} does not match the required IGIC sales treatment at ${strictMoney(rate, "tax rate")}%`);
  }
  return key;
}

export function holdedContactFromSupplier(s: {
  name: string;
  legal_name?: string | null;
  tax_id?: string | null;
  email?: string | null;
  invoice_address?: string | null;
  invoice_postal_code?: string | null;
  invoice_city?: string | null;
  invoice_province?: string | null;
  invoice_country_code?: string | null;
  is_person?: boolean | null;
  island?: string | null;
}): HoldedContactInput {
  // A partner's office comes from its name prefix first (TFS/ACE/LPA is how Joel files them), then its island(s):
  // a company partner listed on several islands gets each island's tag.
  const tags: string[] = holdedOfficeTags([s.island], s.name);
  const legal = String(s.legal_name || s.name).trim();
  const trade = String(s.name || "").trim();
  const clean = (v: unknown) => String(v ?? "").trim() || null;
  return {
    name: legal,
    tradeName: trade && trade.toLowerCase() !== legal.toLowerCase() ? trade : null,
    code: clean(s.tax_id),
    email: clean(s.email),
    address: clean(s.invoice_address),
    postalCode: clean(s.invoice_postal_code),
    city: clean(s.invoice_city),
    province: clean(s.invoice_province),
    countryCode: clean(s.invoice_country_code)?.toUpperCase() ?? null,
    isPerson: s.is_person ?? null,
    type: "client",
    tags,
  };
}

export function holdedContactBody(c: HoldedContactInput): Record<string, unknown> {
  const body: Record<string, unknown> = { name: c.name, type: c.type ?? "client", tags: c.tags ?? [] };
  if (c.code) body.code = c.code;
  if (c.email) body.email = c.email;
  if (c.tradeName) body.tradeName = c.tradeName;
  if (c.isPerson != null) body.isperson = c.isPerson;
  const bill: Record<string, unknown> = {};
  if (c.address) bill.address = c.address;
  if (c.postalCode) bill.postalCode = c.postalCode;
  if (c.city) bill.city = c.city;
  if (c.province) bill.province = c.province;
  if (c.countryCode) bill.countryCode = c.countryCode;
  if (Object.keys(bill).length) body.billAddress = bill;
  return body;
}

export function unixDay(iso: string | null | undefined, fallback = new Date()): number {
  const d = iso ? new Date(`${iso}T12:00:00Z`) : fallback;
  const t = d.getTime();
  return Math.floor((Number.isFinite(t) ? t : fallback.getTime()) / 1000);
}

/**
 * Holded always adds the tax on top of the price it is sent, so a tax-included
 * line goes over as its net. A line the Hub saved before prices included the tax
 * still holds the old net; sending it would put the tax on top again, so it stops here.
 */
function includedNet(l: PackLine, gross: number, rate: number): number {
  const net = taxBaseFromGross(gross, rate);
  if (l.net_total != null && moneyCents(l.net_total, "line net") !== Math.round(net * 100)) {
    throw new Error("This invoice was worked out with the tax added on top of the prices. Recalculate it before sending it to Holded.");
  }
  return net;
}

/**
 * One Solvio pack → one Holded invoice. Booking lines become up to two items
 * (adults, children) so Holded's maths matches Solvio's to the cent; manual
 * lines pass through as quantity × unit price. When prices include the tax,
 * every line goes over as one item at its net.
 */
export function holdedItemsFromLines(
  lines: PackLine[],
  taxForRate: (rate: number) => HoldedIgicTaxApproval | null,
  taxes: HoldedTax[] = [],
  /** Item name for booking lines, as MHT names them in Holded ("MHT Tenerife"). Defaults to the line description. */
  bookingItemName?: string,
  pricesIncludeTax = false,
): HoldedItem[] {
  const out: HoldedItem[] = [];
  for (const l of lines) {
    // A booking with nobody left to bill (0 pax, 0 units) charges nothing, and Holded refuses a line with no units.
    if (Math.trunc(n(l.adults)) <= 0 && Math.trunc(n(l.children)) <= 0 && l.quantity != null && n(l.quantity) === 0) continue;
    const rate = strictMoney(l.vat_rate ?? 0, "line tax rate");
    if (rate < 0) throw new Error("Line tax rate cannot be negative.");
    const key = requireHoldedIgicTaxKey(taxes, rate, taxForRate(rate));
    const tax = { taxes: [key] };
    const base = String(l.description || l.guest_name || "Line").trim();
    const ref = String(l.booking_ref || "").trim();
    const ticket = String(l.supplier_ticket_number || "").trim();
    const desc = [ref, ticket ? `Ticket ${ticket}` : "", String(l.notes || "").trim()].filter(Boolean).join(" · ") || undefined;
    const adults = Math.max(0, Math.trunc(n(l.adults)));
    const children = Math.max(0, Math.trunc(n(l.children)));
    const adultUnit = strictMoney(l.adult_unit_price ?? 0, "adult unit price");
    const childUnit = strictMoney(l.child_unit_price ?? 0, "child unit price");
    const hasSplit = (adults > 0 && adultUnit > 0) || (children > 0 && childUnit > 0);
    if (hasSplit) {
      // One item per booking, like MHT's own Holded invoices: "MHT Tenerife" / "Smith A MHT-319378 GYGWZAL8Y858".
      // A single item also rounds tax per booking, the way the Hub's invoice lines do.
      const pax = [adults > 0 ? `${adults} adult${adults === 1 ? "" : "s"}` : "", children > 0 ? `${children} child${children === 1 ? "" : "ren"}` : ""]
        .filter(Boolean)
        .join(", ");
      const who = [String(l.guest_name || "").trim(), ref, ticket].filter(Boolean).join(" ");
      const gross = Math.round((adults * adultUnit + children * childUnit) * 100) / 100;
      out.push({
        name: bookingItemName || (l.island ? `MHT ${l.island}` : base),
        desc: [who, pax, String(l.notes || "").trim()].filter(Boolean).join(" · "),
        units: 1,
        subtotal: pricesIncludeTax ? includedNet(l, gross, rate) : gross,
        ...tax,
      });
      continue;
    }
    const units = strictMoney(l.quantity ?? 1, "line quantity");
    if (units <= 0) throw new Error("Line quantity must be greater than zero.");
    const unit = strictMoney(l.unit_price, "unit price");
    if (pricesIncludeTax) {
      const gross = Math.round(units * unit * 100) / 100;
      out.push({ name: base, desc: [units !== 1 ? `${units} × ${unit.toFixed(2)}` : "", desc].filter(Boolean).join(" · ") || undefined, units: 1, subtotal: includedNet(l, gross, rate), ...tax });
      continue;
    }
    out.push({ name: base, desc, units, subtotal: unit, ...tax });
  }
  if (lines.length && !out.length) throw new Error("This invoice charges nothing, so there is nothing to send to Holded.");
  return out;
}

export function holdedInvoiceFromPack(
  pack: Pack,
  lines: PackLine[],
  contactId: string,
  taxForRate: (rate: number) => HoldedIgicTaxApproval | null,
  taxes: HoldedTax[] = [],
  opts: { pricesIncludeTax?: boolean } = {},
): HoldedInvoiceInput {
  const ref = pack.invoice_number ? ` · Solvio ${pack.invoice_number}` : "";
  // The only tag MHT uses on invoices is the office it bills from: ACE, TFS or LPA. A company invoice
  // covering several islands (Viator, Get Your Guide, Tiqets) carries the tag of each island on it.
  const office = holdedOfficeTag({ island: pack.island, name: pack.supplier_name });
  const tags: string[] = office ? [office] : holdedOfficeTags(lines.map((l) => l.island));
  const notes = [pack.notes?.trim(), `Solvio pack ${pack.id}`].filter(Boolean).join("\n");
  const input: HoldedInvoiceInput = {
    contactId,
    desc: `${pack.island ? `MHT ${pack.island} · ` : ""}${pack.supplier_name} · ${pack.period_start} → ${pack.period_end}${ref}`,
    date: unixDay(pack.invoice_date),
    items: holdedItemsFromLines(lines, taxForRate, taxes, pack.island ? `MHT ${pack.island}` : undefined, opts.pricesIncludeTax),
    notes,
    tags,
    approveDoc: false,
  };
  if (pack.due_date) input.dueDate = unixDay(pack.due_date);
  const cur = String(pack.currency || "").toLowerCase();
  if (cur && cur !== "eur") input.currency = cur;
  return input;
}

export function summariseHoldedDocument(raw: unknown): HoldedDocumentSummary {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Holded returned a malformed document.");
  const d = raw as Record<string, unknown>;
  const id = requiredString(d.id, "document id");
  if (typeof d.draft !== "boolean") throw new Error("Holded returned a malformed draft flag.");
  const draft = d.draft;
  const docNumber = optionalDocumentNumber(d.docNumber);
  const approvedAt = optionalApprovedAt(d.approvedAt);
  if (draft && approvedAt !== null) throw new Error("Holded returned an approved timestamp for a draft document.");
  if (!draft && docNumber === null) throw new Error("Holded returned an approved document without a document number.");
  if (!draft && approvedAt === null) throw new Error("Holded returned an approved document without an approval timestamp.");
  const net = strictMoney(d.subtotal ?? d.net, "document net");
  const tax = strictMoney(d.tax ?? d.taxTotal ?? d.taxesTotal, "document tax");
  const total = strictMoney(d.total, "document total");
  const pending = d.paymentsPending == null ? total : strictMoney(d.paymentsPending, "document pending total");
  const status: HoldedDocumentSummary["status"] = draft ? "draft" : moneyCents(pending, "document pending total") === 0 ? "paid" : "approved";
  // Real Holded documents carry a numeric payment status (0 unpaid, 1 paid, 2 partially paid)
  // alongside the `draft` flag; some fixtures use the string form. Either must agree with the above.
  if (d.status != null) {
    if (typeof d.status === "number") {
      if (![0, 1, 2].includes(d.status)) throw new Error("Holded returned a malformed document status.");
      if (d.status === 1 && status !== "paid") throw new Error("Holded returned an inconsistent document status.");
      if (d.status !== 1 && status === "paid" && total > 0) throw new Error("Holded returned an inconsistent document status.");
    } else if (d.status !== "draft" && d.status !== "approved" && d.status !== "paid") {
      throw new Error("Holded returned a malformed document status.");
    } else if (d.status !== status) {
      throw new Error("Holded returned an inconsistent document status.");
    }
  }
  return {
    id,
    docNumber,
    draft,
    status,
    net,
    tax,
    total,
    paymentsPending: pending,
    approvedAt,
  };
}

function optionalDocumentNumber(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string" || !value.trim()) throw new Error("Holded returned a malformed document number.");
  return value.trim();
}

function optionalApprovedAt(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error("Holded returned a malformed approval timestamp.");
  }
  const date = new Date(value * 1000);
  if (!Number.isFinite(date.getTime())) throw new Error("Holded returned a malformed approval timestamp.");
  return date.toISOString();
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Holded returned a malformed ${label}.`);
  return value.trim();
}

function strictMoney(value: unknown, label: string): number {
  if (typeof value !== "number" && typeof value !== "string") throw new Error(`Holded returned malformed ${label}.`);
  if (typeof value === "string" && !/^-?\d+(?:\.\d+)?$/.test(value.trim())) throw new Error(`Holded returned malformed ${label}.`);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`Holded returned non-finite ${label}.`);
  return parsed;
}

/** A value's type and, for short strings, the value itself: enough to see a format change, never a name. */
function shapeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "string") return `string "${value.slice(0, 24)}"`;
  if (typeof value === "object") return `object {${Object.keys(value as object).slice(0, 6).join(",")}}`;
  return typeof value;
}

/**
 * v2 amounts are documented as decimal strings ("100.00"). Also take a number, a
 * decimal comma ("3938,96"), grouped thousands ("3,938.96" / "3.938,96") and an
 * { amount } / { value } wrapper, so a formatting change never blocks the read-back.
 */
function v2Money(value: unknown, label: string): number {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const o = value as Record<string, unknown>;
    if (o.amount != null) return v2Money(o.amount, label);
    if (o.value != null) return v2Money(o.value, label);
  }
  if (typeof value === "string") {
    let s = value.trim().replace(/[\s€]/g, "");
    const comma = s.lastIndexOf(",");
    const dot = s.lastIndexOf(".");
    if (comma > dot) s = s.replace(/\./g, "").replace(",", ".");
    else if (comma !== -1) s = s.replace(/,/g, "");
    if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
  } else if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  throw new Error(`Holded returned malformed ${label} (${shapeOf(value)}).`);
}

function v2MoneyOrNull(value: unknown): number | null {
  try {
    return value == null ? null : v2Money(value, "amount");
  } catch {
    return null;
  }
}

function moneyCents(value: unknown, label: string): number {
  const raw = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!/^-?\d+(?:\.\d+)?$/.test(raw)) { strictMoney(value, label); throw new Error(`Holded returned malformed ${label}.`); }
  const negative = raw.startsWith("-");
  const [whole, fraction = ""] = (negative ? raw.slice(1) : raw).split(".");
  let cents = BigInt(whole) * BigInt(100) + BigInt((fraction + "00").slice(0, 2));
  if (fraction.slice(2)[0] >= "5") cents += BigInt(1);
  if (negative) cents = -cents;
  const result = Number(cents);
  if (!Number.isSafeInteger(result)) throw new Error(`Holded returned out-of-range ${label}.`);
  return result;
}

export function compareHoldedDocumentTotals(expected: HoldedDocumentTotals, actual: HoldedDocumentTotals): HoldedTotalsComparison {
  const expectedCents = {
    net: moneyCents(expected.net, "expected net"),
    tax: moneyCents(expected.tax, "expected tax"),
    total: moneyCents(expected.total, "expected total"),
  };
  const actualCents = {
    net: moneyCents(actual.net, "actual net"),
    tax: moneyCents(actual.tax, "actual tax"),
    total: moneyCents(actual.total, "actual total"),
  };
  const difference = {
    net: (actualCents.net - expectedCents.net) / 100,
    tax: (actualCents.tax - expectedCents.tax) / 100,
    total: (actualCents.total - expectedCents.total) / 100,
  };
  return {
    matches: difference.net === 0 && difference.tax === 0 && difference.total === 0,
    expected: { net: expectedCents.net / 100, tax: expectedCents.tax / 100, total: expectedCents.total / 100 },
    actual: { net: actualCents.net / 100, tax: actualCents.tax / 100, total: actualCents.total / 100 },
    difference,
  };
}

/* ------------------------------------------------------------------ *
 * Holded API v2 (pat_ tokens): request and response shapes
 * ------------------------------------------------------------------ */

export function isHoldedV2Token(token: string): boolean {
  return /^(pat_|sk_live_)/.test(String(token || "").trim());
}

/** Unix seconds (noon UTC, as unixDay makes them) → the ISO date v2 wants. */
export function isoDayFromUnix(unix: number): string {
  const t = Number(unix) * 1000;
  if (!Number.isFinite(t)) throw new Error("Invalid document date.");
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * v2 tax rows carry an `id` that line items must reference; v1 used the key
 * (s_igic7). Scope is not always filled in, so a p_ key means purchases.
 */
export function normaliseHoldedV2Tax(raw: unknown): HoldedTax | null {
  const base = normaliseHoldedTax(raw);
  if (!base) return null;
  const t = raw as Record<string, unknown>;
  if (t.status === false) return null;
  const rawScope = typeof t.scope === "string" ? t.scope.toLowerCase() : "";
  const scope = /purchase|compra/.test(rawScope) || (!rawScope && /^p_/i.test(base.key)) ? "purchase" : "sales";
  return { ...base, scope, category: scope };
}

/** One Hub document (v1 field names) → the v2 create body. Tax keys become v2 tax ids. */
export function holdedV2DocumentBody(
  input: { contactId: string; desc: string; date: number; dueDate?: number; items: HoldedItem[]; notes?: string; tags?: string[]; currency?: string },
  taxRef: (key: string) => string,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    contact_id: requiredString(input.contactId, "contact id"),
    description: input.desc,
    date: isoDayFromUnix(input.date),
    items: input.items.map((i) => {
      const line: Record<string, unknown> = {
        name: i.name,
        units: strictMoney(i.units, "line units"),
        price: strictMoney(i.subtotal, "line price"),
      };
      if (i.desc) line.description = i.desc;
      if (i.taxes?.length) line.taxes = i.taxes.map(taxRef);
      else if (i.tax != null && Number(i.tax) !== 0) throw new Error("Holded v2 needs a tax id on every taxed line.");
      return line;
    }),
  };
  if (input.dueDate) body.due_date = isoDayFromUnix(input.dueDate);
  if (input.notes) body.notes = input.notes;
  if (input.tags?.length) body.tags = input.tags;
  if (input.currency) body.currency = input.currency.toUpperCase();
  return body;
}

export function holdedV2ContactBody(c: HoldedContactInput): Record<string, unknown> {
  const body: Record<string, unknown> = { name: c.name, type: c.type ?? "client", tags: c.tags ?? [] };
  if (c.code) {
    body.vat_number = c.code;
    body.code = c.code;
  }
  if (c.email) body.email = c.email;
  if (c.tradeName) body.trade_name = c.tradeName;
  if (c.isPerson != null) body.is_person = c.isPerson;
  const bill = holdedV2BillAddress(c);
  if (bill) body.bill_address = bill;
  return body;
}

function holdedV2BillAddress(c: HoldedContactInput): Record<string, unknown> | null {
  const bill: Record<string, unknown> = {};
  if (c.address) bill.address = c.address;
  if (c.postalCode) bill.postal_code = c.postalCode;
  if (c.city) bill.city = c.city;
  if (c.province) bill.province = c.province;
  if (c.countryCode) bill.country_code = c.countryCode;
  return Object.keys(bill).length ? bill : null;
}

/**
 * v2 PUT replaces the whole contact, so start from what Holded has and only
 * overwrite the fields the Hub owns (name, NIF, email, billing address, type).
 * Whatever the office added in Holded (IBAN, phones, notes, accounts) stays.
 */
export type HoldedContactCandidate = { id: string; name: string; tradeName: string | null; tags: string[]; nif?: string | null; city?: string | null };

function contactCandidate(raw: unknown): HoldedContactCandidate | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.id !== "string" || !c.id) return null;
  const trade = c.trade_name ?? c.tradeName ?? c.tradename;
  const nif = c.vat_number ?? c.vatnumber ?? c.code;
  const bill = (c.bill_address ?? c.billAddress) as Record<string, unknown> | undefined;
  const city = bill && typeof bill === "object" ? bill.city : c.city;
  return {
    id: c.id,
    name: String(c.name ?? ""),
    tradeName: trade ? String(trade) : null,
    tags: Array.isArray(c.tags) ? c.tags.map((t) => String(t ?? "")).filter(Boolean) : [],
    nif: nif ? String(nif) : null,
    city: city ? String(city) : null,
  };
}

/** A NIF compared by letters and digits only; Spanish ids may carry an "ES" prefix. Placeholders like "Online" count as none. */
export function taxIdKey(value: unknown): string {
  let v = String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/\d/.test(v)) return "";
  if (/^ES[0-9A-Z]{9}$/.test(v)) v = v.slice(2);
  return v;
}

/** MHT's offices, as Joel tags Holded contacts and prefixes Hub partners. */
const OFFICE_TAGS: Record<string, string[]> = {
  ace: ["ace", "islandlanzarote", "lanzarote"],
  tfs: ["tfs", "islandtenerife", "tenerife"],
  lpa: ["lpa", "islandgrancanaria", "grancanaria"],
};
const ISLAND_OFFICE: Record<string, string> = { lanzarote: "ace", tenerife: "tfs", grancanaria: "lpa" };

function words(value: string): string[] {
  return value.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/).filter(Boolean);
}

function partnerOffice(p: { name?: string | null; island?: string | null }): string | null {
  const island = ISLAND_OFFICE[words(p.island ?? "").join("")];
  if (island) return island;
  const first = words(p.name ?? "")[0];
  return first && OFFICE_TAGS[first] ? first : null;
}

/** "TFS First Excursions -FB - INVOICE" and "First Excursions - FB" → "firstexcursionsfb". */
function tradeCore(value: string): string {
  const w = words(value);
  if (w.length && OFFICE_TAGS[w[0]]) w.shift();
  while (w.length && /^(invoice|deposit|dep|\d+)$/.test(w[w.length - 1])) w.pop();
  return w.join("");
}

/**
 * Several Holded contacts can share one NIF or name (Joel keeps one per island, and one per agent for First Excursions).
 * Keep the one tagged for the partner's office, then the one whose trade name is the partner's; never guess between the rest.
 */
export function pickHoldedContact(candidates: HoldedContactCandidate[], partner: { name?: string | null; island?: string | null }): HoldedContactCandidate | null {
  let pool = [...new Map(candidates.map((c) => [c.id, c])).values()];
  if (pool.length <= 1) return pool[0] ?? null;
  const office = partnerOffice(partner);
  if (office) {
    const tagged = pool.filter((c) => c.tags.some((t) => OFFICE_TAGS[office].includes(words(t).join(""))));
    if (tagged.length) pool = tagged;
  }
  if (pool.length > 1 && partner.name) {
    const want = tradeCore(partner.name);
    const named = pool.filter((c) => c.tradeName && tradeCore(c.tradeName) === want);
    if (named.length) pool = named;
  }
  if (pool.length === 1) return pool[0];
  const who = partner.name || "this partner";
  throw new Error(`Holded has ${pool.length} contacts that could be ${who} (${pool.map((c) => [c.tradeName || c.name, ...c.tags.map((t) => `#${t}`)].join(" ")).join("; ")}). Solvio will not guess: open ${who} in Partners and pick its Holded contact.`);
}

export type RankedHoldedContact = HoldedContactCandidate & { suggested: boolean; nifMatches: boolean };

const SEARCH_NOISE = new Set(["invoice", "deposit", "dep", "sl", "slu", "sa", "ltd", "limited", "the", "y", "and", "de"]);

/**
 * Holded contacts that could be this partner, for a person to pick from. `suggested` is the one a send would
 * use today (same NIF-then-exact-name rule as the send), so the office sees what will happen before it happens.
 * A typed query must match every word (name, trade name, tag, NIF or city); with no query, the partner's own
 * NIF and name words are used and any hit counts.
 */
export function rankHoldedContacts(
  raw: unknown[],
  opts: { query?: string | null; partner: { name?: string | null; island?: string | null; taxId?: string | null } },
  limit = 8,
): RankedHoldedContact[] {
  const all = raw.map(contactCandidate).filter((c): c is HoldedContactCandidate => c !== null);
  const partnerNif = taxIdKey(opts.partner.taxId);
  const typed = String(opts.query ?? "").trim();
  const queryNif = taxIdKey(typed).length >= 8 ? taxIdKey(typed) : "";
  let want = words(typed);
  if (!typed) {
    want = words(opts.partner.name ?? "");
    if (want.length && OFFICE_TAGS[want[0]]) want.shift();
    want = want.filter((w) => !SEARCH_NOISE.has(w) && !/^\d+$/.test(w) && w.length > 1);
  }
  const office = partnerOffice(opts.partner);

  let suggestedId: string | null = null;
  const byNif = partnerNif ? all.filter((c) => taxIdKey(c.nif) === partnerNif) : [];
  const exactName = String(opts.partner.name ?? "").trim().toLowerCase();
  const byName = all.filter((c) => exactName && c.name.trim().toLowerCase() === exactName);
  try {
    suggestedId = pickHoldedContact(byNif.length ? byNif : byName, opts.partner)?.id ?? null;
  } catch {
    suggestedId = null;
  }

  const scored = all.map((c) => {
    const hay = words([c.name, c.tradeName ?? "", c.nif ?? "", c.city ?? "", ...c.tags].join(" "));
    const hits = want.filter((w) => hay.some((h) => h.startsWith(w))).length;
    const nifMatches = Boolean((partnerNif && taxIdKey(c.nif) === partnerNif) || (queryNif && taxIdKey(c.nif) === queryNif));
    const onOffice = Boolean(office && c.tags.some((t) => OFFICE_TAGS[office].includes(words(t).join(""))));
    const matched = typed ? nifMatches || (want.length > 0 && hits === want.length) : nifMatches || hits > 0;
    const score = (c.id === suggestedId ? 1000 : 0) + (nifMatches ? 100 : 0) + hits * 10 + (onOffice ? 3 : 0);
    return { c, matched: matched || c.id === suggestedId, score, nifMatches };
  });
  return scored
    .filter((x) => x.matched)
    .sort((a, b) => b.score - a.score || a.c.name.localeCompare(b.c.name))
    .slice(0, limit)
    .map((x) => ({ ...x.c, suggested: x.c.id === suggestedId, nifMatches: x.nifMatches }));
}

/** Keep the office's own tags, drop the Hub's old ones, add ours; one copy per tag whatever its case. */
export function mergeContactTags(current: string[], ours: string[]): string[] {
  const out = new Map<string, string>();
  for (const t of current) if (t.trim() && !isLegacyHubTag(t)) out.set(t.trim().toLowerCase(), t.trim());
  for (const t of ours) if (t.trim() && !out.has(t.trim().toLowerCase())) out.set(t.trim().toLowerCase(), t.trim());
  return [...out.values()];
}

export function mergeHoldedV2Contact(current: Record<string, unknown>, c: HoldedContactInput): Record<string, unknown> {
  const editable = [
    "name", "code", "vat_number", "trade_name", "is_person", "email", "phone", "mobile", "website", "type",
    "client_record", "supplier_record", "iban", "swift", "sepa_ref", "sepa_date", "bill_address", "tags", "custom_fields", "defaults",
  ];
  const out: Record<string, unknown> = {};
  // Holded returns blanks as "" but refuses some of them back (an update whose email has no valid address is a 400).
  for (const k of editable) if (current[k] !== undefined && current[k] !== null && current[k] !== "") out[k] = current[k];
  // Accounting records come back as objects; the update takes the account number only.
  for (const k of ["client_record", "supplier_record"]) {
    const v = out[k];
    if (v && typeof v === "object") {
      const num = Number((v as Record<string, unknown>).num ?? (v as Record<string, unknown>).number);
      if (Number.isInteger(num)) out[k] = num;
      else delete out[k];
    }
  }
  out.name = c.name;
  if (c.code) {
    out.vat_number = c.code;
    out.code = c.code;
  }
  if (c.email) out.email = c.email;
  // A trade name the office set in Holded stays; the Hub's partner name only fills a blank one.
  if (c.tradeName && !out.trade_name) out.trade_name = c.tradeName;
  if (c.isPerson != null) out.is_person = c.isPerson;
  if (!out.type) out.type = c.type ?? "client";
  const bill = holdedV2BillAddress(c);
  if (bill) out.bill_address = { ...((out.bill_address as Record<string, unknown>) ?? {}), ...bill };
  out.tags = mergeContactTags(Array.isArray(out.tags) ? (out.tags as unknown[]).map((t) => String(t ?? "")) : [], c.tags ?? []);
  return out;
}

/**
 * A v2 invoice / credit note read back. Same checks as v1: a draft has no
 * approval; an issued document must carry Holded's legal number.
 */
export function summariseHoldedV2Document(raw: unknown): HoldedDocumentSummary {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Holded returned a malformed document.");
  const d = raw as Record<string, unknown>;
  const id = requiredString(d.id, "document id");
  if (typeof d.draft !== "boolean") throw new Error("Holded returned a malformed draft flag.");
  const draft = d.draft;
  const docNumber = optionalDocumentNumber(d.document_number);
  let approvedAt: string | null = null;
  if (d.approved_at != null) {
    if (typeof d.approved_at !== "string" || !Number.isFinite(Date.parse(d.approved_at))) throw new Error("Holded returned a malformed approval timestamp.");
    approvedAt = new Date(Date.parse(d.approved_at.endsWith("Z") || /[+-]\d\d:?\d\d$/.test(d.approved_at) ? d.approved_at : `${d.approved_at}Z`)).toISOString();
  }
  if (draft && approvedAt !== null) throw new Error("Holded returned an approved timestamp for a draft document.");
  if (!draft && docNumber === null) throw new Error("Holded returned an approved document without a document number.");
  let net: number, tax: number, total: number, pending: number;
  try {
    tax = v2Money(d.tax, "document tax");
    total = v2Money(d.total, "document total");
    // subtotal is "before tax and discounts"; the Hub never sends discounts, so a missing one is total minus tax.
    net = d.subtotal == null && !Number(v2MoneyOrNull(d.discount)) ? Math.round((total - tax) * 100) / 100 : v2Money(d.subtotal, "document net");
    pending = d.payments_pending == null ? total : v2Money(d.payments_pending, "document pending total");
  } catch (err) {
    // The only window on what Holded actually sent: field names and value types, no names or contact data.
    console.error("[holded] unexpected v2 document amounts", JSON.stringify({ keys: Object.keys(d), subtotal: shapeOf(d.subtotal), tax: shapeOf(d.tax), total: shapeOf(d.total), discount: shapeOf(d.discount), payments_pending: shapeOf(d.payments_pending) }));
    throw err;
  }
  if (d.status != null && !["failed", "completed", "pending", "partial", "cancelled", "overdue", "outstanding"].includes(String(d.status))) {
    throw new Error("Holded returned a malformed document status.");
  }
  const status: HoldedDocumentSummary["status"] = draft ? "draft" : moneyCents(pending, "document pending total") === 0 ? "paid" : "approved";
  if (draft && Array.isArray(d.lines)) {
    // Which tax Holded actually put on the lines (rates and tax ids only), so a dropped IGIC shows up in the logs.
    const seen = new Set(d.lines.map((l) => (l && typeof l === "object" ? `${String((l as Record<string, unknown>).tax ?? "")}%[${String((l as Record<string, unknown>).taxes ?? "")}]` : "?")));
    console.info(`[holded] draft ${id} tax ${tax} on ${d.lines.length} lines: ${[...seen].slice(0, 5).join(" ")}`);
  }
  return { id, docNumber, draft, status, net, tax, total, paymentsPending: pending, approvedAt };
}

/** v2 lists are `{ items, cursor, has_more }`. */
export function holdedV2Page(raw: unknown): { items: Record<string, unknown>[]; cursor: string | null } {
  if (!raw || typeof raw !== "object") throw new Error("Holded returned a malformed list.");
  const r = raw as Record<string, unknown>;
  const items = Array.isArray(raw) ? raw : r.items;
  if (!Array.isArray(items)) throw new Error("Holded returned a malformed list.");
  const more = r.has_more === true && typeof r.cursor === "string" && r.cursor ? r.cursor : null;
  return { items: items.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object" && !Array.isArray(x)), cursor: more };
}

/** Where a sales invoice opens in Holded's web app. */
export function holdedInvoiceUrl(id: string): string {
  return `https://app.holded.com/sales/revenue#open:invoice-${encodeURIComponent(id)}`;
}

export function holdedContactUrl(id: string): string {
  return `https://app.holded.com/contacts/${encodeURIComponent(id)}`;
}

/** One sales invoice as Holded's invoice list shows it. Read-only, for the Hub's Holded-style list. */
export type HoldedInvoiceListRow = {
  id: string;
  docNumber: string | null;
  /** Issue date, YYYY-MM-DD. */
  date: string | null;
  dueDate: string | null;
  contactName: string | null;
  description: string | null;
  tags: string[];
  total: number | null;
  status: "draft" | "approved" | "paid";
};

function listDay(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return isoDayFromUnix(v);
  if (typeof v === "string" && /^\d+$/.test(v.trim())) return isoDayFromUnix(Number(v));
  if (typeof v === "string" && Number.isFinite(Date.parse(v))) return v.slice(0, 10);
  return null;
}

function listMoney(v: unknown): number | null {
  const x = typeof v === "string" ? Number(v) : v;
  return typeof x === "number" && Number.isFinite(x) ? x : null;
}

/**
 * A Holded invoice list entry (v2 snake_case or v1 camelCase). Lenient: a list is only
 * displayed, never acted on, so a missing field shows as blank instead of failing the page.
 */
export function holdedInvoiceListRow(raw: unknown): HoldedInvoiceListRow | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const id = typeof d.id === "string" || typeof d.id === "number" ? String(d.id) : "";
  if (!id) return null;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const contact = d.contact && typeof d.contact === "object" ? (d.contact as Record<string, unknown>) : {};
  const total = listMoney(d.total);
  const pending = listMoney(d.payments_pending ?? d.paymentsPending);
  const draft = d.draft === true || (d.draft == null && !str(d.document_number ?? d.docNumber));
  const paid = !draft && (d.status === 1 || d.status === "paid" || (pending !== null && total !== null && Math.round(pending * 100) === 0 && total > 0));
  return {
    id,
    docNumber: str(d.document_number ?? d.docNumber),
    date: listDay(d.date),
    dueDate: listDay(d.due_date ?? d.dueDate),
    contactName: str(d.contact_name ?? d.contactName ?? contact.name),
    description: str(d.description ?? d.desc),
    tags: Array.isArray(d.tags) ? d.tags.map((t) => String(t ?? "").trim()).filter(Boolean) : [],
    total,
    status: draft ? "draft" : paid ? "paid" : "approved",
  };
}

export class HoldedApiError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string, path: string) {
    super(`Holded ${status} on ${path}: ${body.slice(0, 200)}`);
    this.status = status;
    this.body = body;
  }
}

export class HoldedWriteAmbiguousError extends Error {
  constructor(public readonly documentKind: "invoice" | "creditnote", public readonly operationReference: string) {
    super(`Holded ${documentKind} write outcome is ambiguous. Reconcile operation ${operationReference} before retrying.`);
  }
}
export class HoldedReconciliationRequiredError extends Error {
  constructor(public readonly documentKind: "invoice" | "creditnote", public readonly operationReference: string, public readonly documentId: string) {
    super(`Holded created ${documentKind} ${documentId}, but status retrieval failed. Reconcile it before retrying.`);
  }
}

export class HoldedClient {
  private token: string;
  private knownOperations = new Map<string, { kind: "invoice" | "creditnote"; id: string }>();
  private ambiguousOperations = new Set<string>();
  /** v2 API token (pat_…): Bearer auth and /v2 endpoints. Otherwise a v1 API key. */
  readonly v2: boolean;
  private taxCache: HoldedTax[] | null = null;
  /** Waits between read-backs of a just-created document. Tests pass zeros. */
  private readBackDelaysMs: number[];

  constructor(token: string, options: { readBackDelaysMs?: number[] } = {}) {
    this.readBackDelaysMs = options.readBackDelaysMs ?? [0, 1000, 2000, 3000];
    this.token = token.trim();
    if (!this.token) throw new Error("Holded token is empty.");
    this.v2 = isHoldedV2Token(this.token);
  }

  private headers(): Record<string, string> {
    // v2 tokens authenticate with `Authorization: Bearer` only; sending the legacy
    // `key` header alongside makes Holded answer "Invalid key". v1 API keys still use `key`.
    const base = { accept: "application/json", "content-type": "application/json" };
    return this.v2 ? { ...base, authorization: `Bearer ${this.token}` } : { ...base, key: this.token };
  }

  /** Every page of a v2 list (cursor paging), up to a safety cap. */
  private async listV2(path: string, params: Record<string, string | number | undefined> = {}, maxPages = 20): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < maxPages; page++) {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
      q.set("limit", "100");
      if (cursor) q.set("cursor", cursor);
      const res = holdedV2Page(await this.request<unknown>("GET", `${path}?${q.toString()}`));
      out.push(...res.items);
      if (!res.cursor) return out;
      cursor = res.cursor;
    }
    throw new Error(`Holded list ${path} has more than ${maxPages * 100} entries; narrow it before retrying.`);
  }

  /**
   * v2 line taxes: the docs say "id", but Holded's documents store and price taxes by key ("s_igic_7").
   * Once MHT's IGIC 7% got its own id (27 Oct 2026), lines sent with that id kept it yet showed "No taxes" and 0%.
   * Looking the tax up still proves it exists in this Holded company.
   */
  private async v2TaxRef(): Promise<(key: string) => string> {
    const taxes = this.taxCache ?? (await this.listTaxes());
    return (key: string) => {
      const hit = taxes.find((t) => t.key === key) ?? taxes.find((t) => t.id === key);
      if (!hit) throw new Error(`Holded has no tax ${key}. Check the taxes in Holded and the approvals in Settings.`);
      return hit.key || (hit.id as string);
    };
  }

  private v2DocPath(kind: "invoice" | "creditnote"): string {
    return kind === "invoice" ? "/v2/invoices" : "/v2/credit-notes";
  }

  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${HOLDED_BASE}${path}`, {
      method,
      headers: this.headers(),
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok) {
      // Holded's refusal reason, so a rejected write is never silent. The token is in the headers, never in the path or body.
      console.error(`[holded] ${method} ${path.split("?")[0]} → ${res.status}: ${text.slice(0, 500)}`);
      throw new HoldedApiError(res.status, text, path);
    }
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as unknown as T;
    }
  }

  /** Cheapest authenticated call — proves the token works. */
  async ping(): Promise<{ ok: true; contacts: number }> {
    if (this.v2) {
      const page = holdedV2Page(await this.request<unknown>("GET", "/v2/contacts?limit=1"));
      return { ok: true, contacts: page.items.length };
    }
    const list = await this.request<unknown>("GET", "/invoicing/v1/contacts");
    return { ok: true, contacts: Array.isArray(list) ? list.length : 0 };
  }

  async listTaxes(): Promise<HoldedTax[]> {
    if (this.v2) {
      const page = holdedV2Page(await this.request<unknown>("GET", "/v2/taxes"));
      this.taxCache = page.items.map(normaliseHoldedV2Tax).filter((x): x is HoldedTax => x !== null);
      return this.taxCache;
    }
    const t = await this.request<unknown>("GET", "/invoicing/v1/taxes");
    return Array.isArray(t) ? t.map(normaliseHoldedTax).filter((x): x is HoldedTax => x !== null) : [];
  }

  async findContactByCode(code: string): Promise<{ id: string } | null> {
    const hit = (await this.contactsByCode(code))[0];
    return hit ? { id: hit.id } : null;
  }

  /** Every contact carrying this NIF ("B-07844764" and "B07844764" are the same). One business can have several, e.g. one per island. */
  async contactsByCode(code: string): Promise<HoldedContactCandidate[]> {
    const wanted = taxIdKey(code);
    if (!wanted) return [];
    const list = this.v2 ? await this.listV2("/v2/contacts") : await this.request<unknown>("GET", "/invoicing/v1/contacts");
    if (!Array.isArray(list)) return [];
    return list
      .filter((c) => c && typeof c === "object" && (taxIdKey(c.code) === wanted || taxIdKey(c.vat_number ?? c.vatnumber) === wanted))
      .map(contactCandidate)
      .filter((c): c is HoldedContactCandidate => c !== null);
  }

  /** Every contact in the company (read-only), raw, for the partner details import. */
  async listContacts(): Promise<Record<string, unknown>[]> {
    if (this.v2) return this.listV2("/v2/contacts", {}, 50);
    const list = await this.request<unknown>("GET", "/invoicing/v1/contacts");
    return Array.isArray(list) ? list.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object") : [];
  }

  /** One contact, raw (read-only). Null when Holded no longer has it. */
  async getContact(id: string): Promise<Record<string, unknown> | null> {
    if (!/^[A-Za-z0-9]{6,64}$/.test(id)) return null;
    try {
      const raw = await this.request<unknown>("GET", this.v2 ? `/v2/contacts/${encodeURIComponent(id)}` : `/invoicing/v1/contacts/${encodeURIComponent(id)}`);
      return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    } catch (e) {
      if (e instanceof HoldedApiError && (e.status === 404 || e.status === 400)) return null;
      throw e;
    }
  }

  /** One contact as a pickable summary, or null when this Holded company has no such contact. */
  async getContactCandidate(id: string): Promise<HoldedContactCandidate | null> {
    if (!/^[A-Za-z0-9]{6,64}$/.test(id)) return null;
    try {
      const raw = await this.request<unknown>("GET", this.v2 ? `/v2/contacts/${encodeURIComponent(id)}` : `/invoicing/v1/contacts/${encodeURIComponent(id)}`);
      return contactCandidate(raw);
    } catch (e) {
      if (e instanceof HoldedApiError && e.status === 404) return null;
      throw e;
    }
  }

  /** Exact, case-insensitive name match — used for suppliers we pay, who rarely have a tax id on the receipt. */
  async findContactByName(name: string): Promise<{ id: string } | null> {
    const hit = (await this.contactsByName(name))[0];
    return hit ? { id: hit.id } : null;
  }

  /** Every contact whose name is exactly this (case-insensitive). */
  async contactsByName(name: string): Promise<HoldedContactCandidate[]> {
    const wanted = String(name || "").trim().toLowerCase();
    if (!wanted) return [];
    // v2: prefix search on name; keep only exact matches.
    const list = this.v2
      ? await this.listV2("/v2/contacts/search", { name: String(name).trim().slice(0, 100) }, 5)
      : await this.request<unknown>("GET", "/invoicing/v1/contacts");
    if (!Array.isArray(list)) return [];
    return list
      .filter((c) => c && typeof c === "object" && String(c.name ?? "").trim().toLowerCase() === wanted)
      .map(contactCandidate)
      .filter((c): c is HoldedContactCandidate => c !== null);
  }

  /** Draft purchase (a cost we owe/paid). Drafts only — approval stays with the accountant in Holded. */
  async createPurchaseDraft(input: { contactId: string; desc: string; date: number; items: HoldedItem[]; notes?: string; tags?: string[]; approveDoc: false; currency?: string }): Promise<{ id: string }> {
    if (input.approveDoc !== false) throw new Error("Solvio may only create Holded purchase drafts.");
    // v2: creating never approves (approval is its own endpoint, which Solvio never calls).
    const res = this.v2
      ? await this.request<unknown>("POST", "/v2/purchases", holdedV2DocumentBody(input, await this.v2TaxRef()))
      : await this.request<unknown>("POST", "/invoicing/v1/documents/purchase", input);
    if (!res || typeof res !== "object" || Array.isArray(res)) throw new Error("Holded returned a malformed purchase response.");
    return { id: requiredString((res as Record<string, unknown>).id, "purchase id") };
  }

  /**
   * Purchase documents dated within [startUnixDay, endUnixDay] via Holded's list-documents endpoint.
   * Reconcile uses it to find a draft whose notes carry the Solvio expense marker; only id, notes and date are kept.
   */
  async listPurchases(startUnixDay: number, endUnixDay: number): Promise<Array<{ id: string; notes: string | null; date: number | null }>> {
    const start = Math.floor(Number(startUnixDay));
    const end = Math.floor(Number(endUnixDay));
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) throw new Error("Invalid purchase list window.");
    if (this.v2) {
      const items = await this.listV2("/v2/purchases", { start_date: `${isoDayFromUnix(start)}T00:00:00Z`, end_date: `${isoDayFromUnix(end)}T23:59:59Z` });
      const out: Array<{ id: string; notes: string | null; date: number | null }> = [];
      for (const rec of items) {
        if (typeof rec.id !== "string") continue;
        // The notes carry Solvio's marker; read the document when the list leaves them out.
        const full = "notes" in rec ? rec : await this.request<Record<string, unknown>>("GET", `/v2/purchases/${encodeURIComponent(rec.id)}`);
        const date = typeof rec.date === "string" && Number.isFinite(Date.parse(rec.date)) ? Math.floor(Date.parse(`${rec.date.slice(0, 10)}T12:00:00Z`) / 1000) : null;
        out.push({ id: rec.id, notes: typeof full?.notes === "string" ? full.notes : null, date });
      }
      return out;
    }
    const raw = await this.request<unknown>("GET", `/invoicing/v1/documents/purchase?starttmp=${start}&endtmp=${end}`);
    if (!Array.isArray(raw)) return [];
    const out: Array<{ id: string; notes: string | null; date: number | null }> = [];
    for (const d of raw) {
      if (!d || typeof d !== "object" || Array.isArray(d)) continue;
      const rec = d as Record<string, unknown>;
      if (typeof rec.id !== "string" && typeof rec.id !== "number") continue;
      const date = Number(rec.date);
      out.push({ id: String(rec.id), notes: typeof rec.notes === "string" ? rec.notes : null, date: rec.date != null && Number.isFinite(date) ? date : null });
    }
    return out;
  }

  /**
   * Bring an existing Holded contact in line with the Hub's partner details.
   * Returns false when the contact no longer exists (deleted, or another Holded company).
   */
  async syncContact(id: string, input: HoldedContactInput): Promise<boolean> {
    if (!/^[A-Za-z0-9]{6,64}$/.test(id)) return false;
    try {
      if (this.v2) {
        const current = await this.request<Record<string, unknown>>("GET", `/v2/contacts/${encodeURIComponent(id)}`);
        // The office keeps the NIF in Holded; a different one in the Hub is a typo on one side, and a send must not overwrite it.
        const held = taxIdKey(current?.vat_number) || taxIdKey(current?.code);
        const ours = taxIdKey(input.code);
        if (held && ours && held !== ours) {
          throw new Error(`Holded has NIF ${String(current?.vat_number || current?.code)} for ${input.name}, the Hub has ${input.code}. Fix whichever is wrong, then send again.`);
        }
        await this.request("PUT", `/v2/contacts/${encodeURIComponent(id)}`, mergeHoldedV2Contact(current ?? {}, input));
      } else {
        await this.request("PUT", `/invoicing/v1/contacts/${encodeURIComponent(id)}`, holdedContactBody(input));
      }
      return true;
    } catch (e) {
      if (e instanceof HoldedApiError && e.status === 404) return false;
      // A refused update used to read as "contact gone", so the invoice went out with Holded's stale address. Say why instead.
      if (e instanceof HoldedApiError && e.status === 400) throw new Error(`Holded refused the update to ${input.name}'s contact: ${e.body.slice(0, 300)}`);
      throw e;
    }
  }

  /**
   * Make sure a contact carries an office tag (ACE/TFS/LPA) without touching anything else on it.
   * Returns "tagged", "already" (nothing to change) or "missing" (contact gone from Holded).
   */
  async tagContact(id: string, tag: string): Promise<"tagged" | "already" | "missing"> {
    if (!/^[A-Za-z0-9]{6,64}$/.test(id)) return "missing";
    try {
      const path = this.v2 ? `/v2/contacts/${encodeURIComponent(id)}` : `/invoicing/v1/contacts/${encodeURIComponent(id)}`;
      const current = (await this.request<Record<string, unknown>>("GET", path)) ?? {};
      const had = Array.isArray(current.tags) ? (current.tags as unknown[]).map((t) => String(t ?? "")) : [];
      const tags = mergeContactTags(had, [tag]);
      if (tags.length === had.length && tags.every((t, i) => t === had[i])) return "already";
      if (this.v2) {
        const name = String(current.name ?? "").trim();
        await this.request("PUT", path, { ...mergeHoldedV2Contact(current, { name, type: "client" }), tags });
      } else {
        await this.request("PUT", path, { tags });
      }
      return "tagged";
    } catch (e) {
      if (e instanceof HoldedApiError && e.status === 404) return "missing";
      throw e;
    }
  }

  async createContact(input: HoldedContactInput): Promise<{ id: string }> {
    const res = this.v2
      ? await this.request<unknown>("POST", "/v2/contacts", holdedV2ContactBody(input))
      : await this.request<unknown>("POST", "/invoicing/v1/contacts", holdedContactBody(input));
    if (!res || typeof res !== "object" || Array.isArray(res)) throw new Error("Holded returned a malformed contact response.");
    return { id: requiredString((res as Record<string, unknown>).id, "contact id") };
  }

  async createInvoice(input: HoldedInvoiceInput): Promise<{ id: string }> {
    if (input.approveDoc !== false) throw new Error("Solvio may only create Holded invoice drafts.");
    const res = this.v2
      ? await this.request<unknown>("POST", "/v2/invoices", holdedV2DocumentBody(input, await this.v2TaxRef()))
      : await this.request<unknown>("POST", "/invoicing/v1/documents/invoice", input);
    if (!res || typeof res !== "object" || Array.isArray(res)) throw new Error("Holded returned a malformed invoice response.");
    return { id: requiredString((res as Record<string, unknown>).id, "invoice id") };
  }

  /** Sales invoices issued on or after `sinceIsoDay` (read-only), newest Holded can list. */
  async listInvoices(sinceIsoDay: string): Promise<HoldedInvoiceListRow[]> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sinceIsoDay)) throw new Error("Invalid invoice list start date.");
    const raw = this.v2
      ? await this.listV2("/v2/invoices", { start_date: `${sinceIsoDay}T00:00:00Z` })
      : await this.request<unknown>("GET", `/invoicing/v1/documents/invoice?starttmp=${Math.floor(Date.parse(`${sinceIsoDay}T00:00:00Z`) / 1000)}&endtmp=${Math.floor(Date.now() / 1000) + 366 * 86400}`);
    return (Array.isArray(raw) ? raw : []).map(holdedInvoiceListRow).filter((x): x is HoldedInvoiceListRow => x !== null);
  }

  async createInvoiceDraft(input: HoldedInvoiceInput, operation: HoldedDraftOperation): Promise<HoldedDocumentSummary> {
    return this.createDraft("invoice", input, operation);
  }

  /**
   * v2: overwrite a draft Solvio made for this pack with the pack's lines (PUT replaces the whole document).
   * Only an unapproved draft carrying this pack's operation marker is touched; after approval, use a credit note.
   */
  async replaceInvoiceDraft(id: string, input: HoldedInvoiceInput, operation: HoldedDraftOperation): Promise<HoldedDocumentSummary> {
    if (!this.v2) throw new Error("Replacing a Holded draft needs a Holded v2 token.");
    if (input.approveDoc !== false) throw new Error("Solvio may only write Holded invoice drafts.");
    const reference = validOperationReference(operation.reference);
    const path = `/v2/invoices/${encodeURIComponent(requiredString(id, "invoice id"))}`;
    const current = await this.request<unknown>("GET", path);
    if (!current || typeof current !== "object" || Array.isArray(current)) throw new Error("Holded returned a malformed document.");
    const doc = current as Record<string, unknown>;
    if (doc.draft !== true) throw new Error("Holded has already approved this invoice. Correct it with a credit note instead.");
    if (!String(doc.notes ?? "").includes(operationMarker(reference))) throw new Error("This Holded draft was not made by Solvio for this pack, so Solvio will not overwrite it.");
    await this.request("PUT", path, holdedV2DocumentBody(withOperationReference(input, reference), await this.v2TaxRef()));
    return this.getInvoice(id);
  }

  async getInvoice(id: string): Promise<HoldedDocumentSummary> {
    if (this.v2) return summariseHoldedV2Document(await this.request<unknown>("GET", `/v2/invoices/${encodeURIComponent(id)}`));
    const raw = await this.request<unknown>("GET", `/invoicing/v1/documents/invoice/${encodeURIComponent(id)}`);
    return summariseHoldedDocument(raw);
  }

  async createCreditNoteDraft(input: HoldedCreditNoteInput, operation: HoldedDraftOperation): Promise<HoldedDocumentSummary> {
    if (input.approveDoc !== false) throw new Error("Solvio may only create Holded credit-note drafts.");
    return this.createDraft("creditnote", input, operation);
  }

  async getCreditNote(id: string): Promise<HoldedDocumentSummary> {
    if (this.v2) return summariseHoldedV2Document(await this.request<unknown>("GET", `/v2/credit-notes/${encodeURIComponent(id)}`));
    const raw = await this.request<unknown>("GET", `/invoicing/v1/documents/creditnote/${encodeURIComponent(id)}`);
    return summariseHoldedDocument(raw);
  }

  reconcileInvoiceDraft(operation: HoldedDraftOperation) { return this.reconcileDraft("invoice", operation); }
  reconcileCreditNoteDraft(operation: HoldedDraftOperation) { return this.reconcileDraft("creditnote", operation); }

  private async createDraft(kind: "invoice" | "creditnote", input: HoldedInvoiceInput, operation: HoldedDraftOperation): Promise<HoldedDocumentSummary> {
    if (input.approveDoc !== false) throw new Error(`Solvio may only create Holded ${kind === "invoice" ? "invoice" : "credit-note"} drafts.`);
    const reference = validOperationReference(operation.reference);
    const known = operation.knownDocumentId ?? this.knownOperations.get(reference)?.id;
    if (known) return this.readDraft(kind, known);
    const reconciled = await this.reconcileDraft(kind, operation);
    if (reconciled) return reconciled;
    if (operation.ambiguous || this.ambiguousOperations.has(reference)) throw new HoldedWriteAmbiguousError(kind, reference);
    let raw: unknown;
    try {
      const body = withOperationReference(input, reference);
      raw = this.v2
        ? await this.request("POST", this.v2DocPath(kind), holdedV2DocumentBody(body, await this.v2TaxRef()))
        : await this.request("POST", `/invoicing/v1/documents/${kind}`, body);
    } catch {
      this.ambiguousOperations.add(reference);
      throw new HoldedWriteAmbiguousError(kind, reference);
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      this.ambiguousOperations.add(reference);
      throw new HoldedWriteAmbiguousError(kind, reference);
    }
    let id: string;
    try { id = requiredString((raw as Record<string, unknown>).id, `${kind} id`); }
    catch { this.ambiguousOperations.add(reference); throw new HoldedWriteAmbiguousError(kind, reference); }
    this.knownOperations.set(reference, { kind, id });
    // Holded can take a moment before a new document reads back (seen live: a 404, or totals still settling).
    for (const wait of this.readBackDelaysMs) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      try { return await this.readDraft(kind, id); }
      catch { /* try again */ }
    }
    throw new HoldedReconciliationRequiredError(kind, reference, id);
  }

  private async reconcileDraft(kind: "invoice" | "creditnote", operation: HoldedDraftOperation): Promise<HoldedDocumentSummary | null> {
    const reference = validOperationReference(operation.reference);
    const known = operation.knownDocumentId ?? this.knownOperations.get(reference)?.id;
    if (known) return this.readDraft(kind, known);
    const marker = operationMarker(reference);
    if (this.v2) return this.reconcileDraftV2(kind, reference, marker);
    const raw = await this.request("GET", `/invoicing/v1/documents/${kind}`);
    if (!Array.isArray(raw)) throw new Error(`Holded returned a malformed ${kind} list.`);
    const hits = raw.filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry) && String((entry as Record<string, unknown>).notes ?? "").includes(marker));
    if (hits.length > 1) throw new Error(`Holded returned duplicate documents for operation ${reference}.`);
    if (!hits.length) return null;
    const id = requiredString((hits[0] as Record<string, unknown>).id, `${kind} id`);
    this.knownOperations.set(reference, { kind, id });
    return this.readDraft(kind, id);
  }

  /**
   * v2: look for Solvio's operation marker in the notes of recent documents
   * (drafts first, then everything from the last 200 days). A list entry
   * without notes is read in full so a missing marker is never assumed.
   */
  private async reconcileDraftV2(kind: "invoice" | "creditnote", reference: string, marker: string): Promise<HoldedDocumentSummary | null> {
    const path = this.v2DocPath(kind);
    const since = new Date(Date.now() - 200 * 86400_000).toISOString().slice(0, 10);
    const notesOf = async (rec: Record<string, unknown>) =>
      "notes" in rec ? String(rec.notes ?? "") : String((await this.request<Record<string, unknown>>("GET", `${path}/${encodeURIComponent(String(rec.id))}`))?.notes ?? "");
    const scan = async (params: Record<string, string>, readMissing: boolean) => {
      const hits: string[] = [];
      for (const rec of await this.listV2(path, params)) {
        if (typeof rec.id !== "string") continue;
        if (!("notes" in rec) && !readMissing) continue;
        if ((await notesOf(rec)).includes(marker)) hits.push(rec.id);
      }
      return hits;
    };
    let hits = await scan({ approval_status: "draft" }, true);
    if (!hits.length) hits = await scan({ start_date: `${since}T00:00:00Z` }, false);
    if (hits.length > 1) throw new Error(`Holded returned duplicate documents for operation ${reference}.`);
    if (!hits.length) return null;
    this.knownOperations.set(reference, { kind, id: hits[0] });
    return this.readDraft(kind, hits[0]);
  }

  private readDraft(kind: "invoice" | "creditnote", id: string) {
    return kind === "invoice" ? this.getInvoice(id) : this.getCreditNote(id);
  }

  async getInvoicePdf(id: string): Promise<Buffer | null> {
    if (this.v2) {
      const path = `/v2/invoices/${encodeURIComponent(id)}/pdf`;
      const res = await fetch(`${HOLDED_BASE}${path}`, { headers: { ...this.headers(), accept: "application/pdf" }, cache: "no-store" });
      if (!res.ok) throw new HoldedApiError(res.status, await res.text().catch(() => ""), path);
      const buf = Buffer.from(await res.arrayBuffer());
      return buf.length ? buf : null;
    }
    const res = await this.request<{ status?: number; data?: string }>("GET", `/invoicing/v1/documents/invoice/${encodeURIComponent(id)}/pdf`);
    return res?.data ? Buffer.from(res.data, "base64") : null;
  }
}

function validOperationReference(value: unknown): string {
  const reference = requiredString(value, "operation reference");
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(reference)) throw new Error("Holded operation reference is malformed.");
  return reference;
}
function operationMarker(reference: string) { return `[solvio-operation:${reference}]`; }
function withOperationReference(input: HoldedInvoiceInput, reference: string): HoldedInvoiceInput {
  const marker = operationMarker(reference);
  const existing = input.notes?.match(/\[solvio-operation:[^\]]+\]/)?.[0];
  if (existing && existing !== marker) throw new Error("Holded draft already contains a different operation reference.");
  return { ...input, approveDoc: false, notes: [input.notes?.trim(), existing ? null : marker].filter(Boolean).join("\n") };
}

export function holdedErrorMessage(err: unknown): string {
  if (err instanceof HoldedApiError) {
    if (err.status === 401 || err.status === 403) return "Holded rejected the token. Check it in Holded → Configuración → Desarrolladores.";
    return err.message;
  }
  return err instanceof Error ? err.message : "Holded request failed.";
}
