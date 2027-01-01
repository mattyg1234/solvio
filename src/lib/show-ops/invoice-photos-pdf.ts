import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

export type InvoicePhotosPdfPhoto = {
  bookingRef: string;
  guestName: string;
  showDate?: string | null;
  mimeType: string;
  /** Base64 of the original upload, as loadInvoicePhotos returns it. */
  content: string;
};

export type InvoicePhotosPdfInput = {
  invoiceNumber: string;
  partnerName: string;
  photos: InvoicePhotosPdfPhoto[];
  missing: Array<{ booking_ref: string; guest_name: string }>;
  /** Optional invoice PDF to put in front of the photo pages (one file for the partner or accountant). */
  invoicePdf?: Uint8Array | null;
};

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 40;
const CONTENT_W = PAGE_W - MARGIN * 2;
const INK = rgb(0.06, 0.09, 0.16);
const MUTED = rgb(0.39, 0.45, 0.55);
const RULE = rgb(0.89, 0.91, 0.94);

/** Standard fonts only speak WinAnsi, so swap anything else (emoji, CJK) for "?" instead of crashing. */
function safe(text: string, font: PDFFont): string {
  let out = "";
  for (const ch of String(text ?? "")) {
    try { font.encodeText(ch); out += ch; } catch { out += "?"; }
  }
  return out;
}

function dmy(iso?: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

function fit(text: string, font: PDFFont, size: number, width: number): string {
  let t = safe(text, font);
  while (t.length > 1 && font.widthOfTextAtSize(t, size) > width) t = t.slice(0, -2) + "...";
  return t;
}

/**
 * Ticket photos for one invoice as a single A4 PDF: a summary page, then two photos per page,
 * each captioned with booking ref, guest and show date. JPEG and PNG are embedded as-is;
 * WebP and HEIC/HEIF can't be drawn by pdf-lib, so they are listed on the summary page instead.
 */
export async function buildInvoicePhotosPdf(input: InvoicePhotosPdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Ticket photos ${input.invoiceNumber}`);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  if (input.invoicePdf?.length) {
    const invoice = await PDFDocument.load(input.invoicePdf);
    const pages = await doc.copyPages(invoice, invoice.getPageIndices());
    for (const p of pages) doc.addPage(p);
  }

  const drawable = input.photos.filter((p) => p.mimeType === "image/jpeg" || p.mimeType === "image/png");
  const notDrawable = input.photos.filter((p) => !drawable.includes(p));

  // Summary page
  let page = doc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN - 10;
  page.drawText(safe(`Ticket photos · ${input.invoiceNumber}`, bold), { x: MARGIN, y, size: 18, font: bold, color: INK });
  y -= 22;
  page.drawText(safe(fit(input.partnerName, font, 12, CONTENT_W), font), { x: MARGIN, y, size: 12, font, color: MUTED });
  y -= 26;
  const summary = [
    `${drawable.length} ticket photo(s) in this PDF`,
    ...(notDrawable.length ? [`${notDrawable.length} photo(s) in a format that can't go in a PDF (open them in the Hub)`] : []),
    `${input.missing.length} booking(s) on the invoice without a ticket photo`,
  ];
  for (const line of summary) { page.drawText(safe(line, font), { x: MARGIN, y, size: 11, font, color: INK }); y -= 16; }

  const listSection = (title: string, rows: string[]) => {
    if (!rows.length) return;
    y -= 14;
    if (y < MARGIN + 40) { page = doc.addPage([PAGE_W, PAGE_H]); y = PAGE_H - MARGIN - 10; }
    page.drawText(safe(title, bold), { x: MARGIN, y, size: 11, font: bold, color: INK });
    y -= 16;
    for (const row of rows) {
      if (y < MARGIN) { page = doc.addPage([PAGE_W, PAGE_H]); y = PAGE_H - MARGIN - 10; }
      page.drawText(safe(fit(row, font, 10, CONTENT_W), font), { x: MARGIN + 8, y, size: 10, font, color: MUTED });
      y -= 14;
    }
  };
  listSection("Photos not in this PDF (WebP / HEIC)", notDrawable.map((p) => `${p.bookingRef} · ${p.guestName}${p.showDate ? ` · ${dmy(p.showDate)}` : ""}`));
  listSection("Bookings without a ticket photo", input.missing.map((b) => `${b.booking_ref} · ${b.guest_name}`));

  // Photo pages, two per A4 page.
  const slotH = (PAGE_H - MARGIN * 2 - 20) / 2;
  const captionH = 30;
  let slot = 2;
  let photoPage: PDFPage | null = null;
  for (const photo of drawable) {
    if (slot === 2) { photoPage = doc.addPage([PAGE_W, PAGE_H]); slot = 0; }
    const bytes = Buffer.from(photo.content, "base64");
    const image = photo.mimeType === "image/png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    const top = PAGE_H - MARGIN - slot * (slotH + 20);
    const caption = [photo.bookingRef, photo.guestName, dmy(photo.showDate)].filter(Boolean).join(" · ");
    photoPage!.drawText(safe(fit(caption, bold, 12, CONTENT_W), bold), { x: MARGIN, y: top - 14, size: 12, font: bold, color: INK });
    const boxH = slotH - captionH;
    const scale = Math.min(CONTENT_W / image.width, boxH / image.height, 1.5);
    const w = image.width * scale;
    const h = image.height * scale;
    photoPage!.drawImage(image, { x: MARGIN + (CONTENT_W - w) / 2, y: top - captionH - h, width: w, height: h });
    if (slot === 0) photoPage!.drawLine({ start: { x: MARGIN, y: top - slotH - 10 }, end: { x: PAGE_W - MARGIN, y: top - slotH - 10 }, thickness: 0.5, color: RULE });
    slot++;
  }

  return doc.save();
}

export function invoicePhotosPdfFilename(invoiceNumber: string | null | undefined, withInvoice: boolean): string {
  const safeNumber = String(invoiceNumber || "invoice").replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 60);
  return withInvoice ? `${safeNumber}-with-ticket-photos.pdf` : `${safeNumber}-ticket-photos.pdf`;
}
