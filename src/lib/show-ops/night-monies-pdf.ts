import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";

import { formatShowOpsMoney } from "@/lib/show-ops/calc";
import { pdfSafe } from "@/lib/show-ops/night-list-pdf";
import {
  nightMoniesDateLabel,
  nightMoniesTimeLabel,
  type NightMoniesDoor,
  type NightMoniesManual,
  type NightMoniesTotals,
} from "@/lib/show-ops/night-monies";
import type { ShowOpsCurrency } from "@/lib/show-ops/types";

/**
 * The printed End of Night Monies Sheet, laid out like Joel's mock-up
 * (18 Dec 2026): portrait A4, header with logo / island / date / who and when,
 * then 1 Door payments, 2 Reception sales, 3 Cash paid out, 4 Final
 * reconciliation, and an office-copy note. Long Door lists run onto more
 * pages; the totals row always follows the last line.
 */
export type NightMoniesPdfInput = {
  businessName: string;
  island: string;
  date: string;
  currency: ShowOpsCurrency;
  door: NightMoniesDoor;
  manual: NightMoniesManual;
  totals: NightMoniesTotals;
  completedBy: string | null;
  completedAt: string | null;
  /** Draft = not completed yet; printed across the header so nobody files it by mistake. */
  draft: boolean;
  logo?: { bytes: Uint8Array; type: "png" | "jpg" } | null;
};

const W = 595.28;
const H = 841.89;
const M = 36;
const CW = W - M * 2;
const NAVY = rgb(0.14, 0.2, 0.29);
const INK = rgb(0.1, 0.1, 0.12);
const MUTED = rgb(0.38, 0.42, 0.48);
const RED = rgb(0.63, 0.13, 0.2);
const GREEN = rgb(0.06, 0.45, 0.3);
const AMBER = rgb(0.6, 0.42, 0.05);
const STRIPE = rgb(0.93, 0.95, 0.97);
const PANEL = rgb(0.94, 0.95, 0.97);
const CREAM = rgb(1, 0.97, 0.89);
const MINT = rgb(0.89, 0.95, 0.92);
const ROSE = rgb(0.99, 0.91, 0.92);
const LINE = rgb(0.82, 0.85, 0.89);

export async function buildNightMoniesPdf(input: NightMoniesPdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`End of Night Monies Sheet ${input.island} ${input.date}`);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let logo: PDFImage | null = null;
  if (input.logo) {
    try {
      logo = input.logo.type === "png" ? await doc.embedPng(input.logo.bytes) : await doc.embedJpg(input.logo.bytes);
    } catch {
      logo = null;
    }
  }
  const money = (n: number | null) => (n === null ? "-" : formatShowOpsMoney(n, input.currency));
  const signed = (n: number | null) => (n === null ? "-" : n > 0 ? `+${money(n)}` : money(n));

  let page: PDFPage = doc.addPage([W, H]);
  let y = H - M;
  const pages: PDFPage[] = [page];

  const text = (s: string, x: number, yy: number, size: number, font: PDFFont, color = INK, align?: "right" | "center", w = 0) => {
    const safe = pdfSafe(s, font);
    const tw = font.widthOfTextAtSize(safe, size);
    const dx = align === "right" ? w - tw : align === "center" ? (w - tw) / 2 : 0;
    page.drawText(safe, { x: x + dx, y: yy, size, font, color });
  };
  const fit = (s: string, font: PDFFont, size: number, w: number) => {
    const safe = pdfSafe(s, font);
    if (font.widthOfTextAtSize(safe, size) <= w) return safe;
    let base = safe;
    while (base.length > 1 && font.widthOfTextAtSize(`${base}...`, size) > w) base = base.slice(0, -1);
    return `${base.trimEnd()}...`;
  };
  const box = (x: number, yy: number, w: number, h: number, fill: ReturnType<typeof rgb>, border?: ReturnType<typeof rgb>) =>
    page.drawRectangle({ x, y: yy, width: w, height: h, color: fill, borderColor: border, borderWidth: border ? 0.8 : 0 });
  const sectionTitle = (title: string, tag: string, tagColor: ReturnType<typeof rgb>) => {
    text(title, M, y - 14, 13, bold, NAVY);
    text(tag, M, y - 13, 8, bold, tagColor, "right", CW);
    y -= 24;
  };
  const note = (s: string) => {
    text(s, M, y - 10, 8, regular, MUTED);
    y -= 16;
  };
  const newPage = () => {
    page = doc.addPage([W, H]);
    pages.push(page);
    y = H - M;
  };

  // Top band and header
  page.drawRectangle({ x: 0, y: H - 6, width: W, height: 6, color: RED });
  y -= 8;
  box(M, y - 58, 96, 58, rgb(1, 1, 1), LINE);
  if (logo) {
    const scale = Math.min(84 / logo.width, 46 / logo.height);
    const lw = logo.width * scale;
    const lh = logo.height * scale;
    page.drawImage(logo, { x: M + (96 - lw) / 2, y: y - 58 + (58 - lh) / 2, width: lw, height: lh });
  } else {
    text(fit(input.businessName, bold, 16, 84), M + 6, y - 34, 16, bold, RED, "center", 84);
  }
  text("End of Night Monies Sheet", M + 112, y - 24, 20, bold, NAVY);
  if (input.draft) text("DRAFT  |  Not completed yet, do not file", M + 112, y - 44, 10, bold, RED);
  else text(`Office copy  |  ${input.businessName}`, M + 112, y - 44, 10, regular, MUTED);
  y -= 72;

  box(M, y - 50, CW, 50, PANEL, LINE);
  const third = CW / 3;
  const head: Array<[string, string]> = [
    ["ISLAND", input.island],
    ["SHOW DAY & DATE", nightMoniesDateLabel(input.date)],
    ["COMPLETED BY / TIME", input.draft ? "Not completed" : `${input.completedBy ?? ""} | ${nightMoniesTimeLabel(input.completedAt).slice(11)}`],
  ];
  head.forEach(([label, value], i) => {
    text(label, M + 12 + third * i, y - 17, 7.5, bold, MUTED);
    text(fit(value, bold, 11, third - 20), M + 12 + third * i, y - 34, 11, bold, INK);
  });
  y -= 66;

  // 1. Door payments
  sectionTitle("1. Door check-in payments", "AUTO", GREEN);
  const cols = [
    { label: "Guest name", w: 180, align: undefined },
    { label: "Booking ref", w: 95, align: undefined },
    { label: "Balance due", w: 82, align: "right" as const },
    { label: "Card paid", w: 82, align: "right" as const },
    { label: "Cash paid", w: CW - 180 - 95 - 82 - 82, align: "right" as const },
  ];
  const tableHead = () => {
    box(M, y - 22, CW, 22, NAVY);
    let x = M;
    for (const c of cols) {
      text(c.label, x + 8, y - 15, 9, bold, rgb(1, 1, 1), c.align, c.w - 16);
      x += c.w;
    }
    y -= 22;
  };
  tableHead();
  const rowH = 19;
  if (!input.door.lines.length) {
    text("No payments were taken at the Door for this night.", M + 8, y - 13, 9, regular, MUTED);
    y -= rowH;
  }
  input.door.lines.forEach((l, i) => {
    if (y - rowH < M + 40) {
      newPage();
      tableHead();
    }
    if (i % 2 === 0) box(M, y - rowH, CW, rowH, STRIPE);
    const cells = [
      l.not_collected ? `${l.guest_name} - not collected` : l.guest_name,
      l.booking_ref,
      money(l.balance_due),
      money(l.card),
      money(l.cash),
    ];
    let x = M;
    cells.forEach((c, ci) => {
      const col = cols[ci];
      const color = l.not_collected && (ci === 0 || ci === 2) ? RED : INK;
      text(fit(c, regular, 9, col.w - 16), x + 8, y - 13, 9, regular, color, col.align, col.w - 16);
      x += col.w;
    });
    y -= rowH;
  });
  if (y - 22 < M + 40) newPage();
  box(M, y - 22, CW, 22, rgb(0.89, 0.91, 0.93));
  {
    const cells = ["Door totals", "", money(input.door.balance_due), money(input.door.card), money(input.door.cash)];
    let x = M;
    cells.forEach((c, ci) => {
      text(c, x + 8, y - 15, 9.5, bold, INK, cols[ci].align, cols[ci].w - 16);
      x += cols[ci].w;
    });
  }
  y -= 26;
  note(
    input.door.not_collected > 0
      ? `Only money taken at the Door. ${money(input.door.not_collected)} was owed by guests marked in with no payment taken (in red).`
      : "Only money taken at the Door (Paid cash / Paid on card).",
  );

  // Sections 2-4 need about 330pt; start a fresh page rather than split them.
  if (y < M + 330) newPage();

  // 2. Reception sales
  sectionTitle("2. Reception sales to reception close", "MANUAL", AMBER);
  box(M, y - 40, CW, 40, CREAM, LINE);
  text("Cash sales", M + 14, y - 16, 9, bold, MUTED);
  text(money(input.manual.reception_cash), M + 14, y - 32, 14, bold, INK, "right", CW / 2 - 40);
  text("Card sales", M + CW / 2 + 10, y - 16, 9, bold, MUTED);
  text(money(input.manual.reception_card), M + CW / 2 + 10, y - 32, 14, bold, INK, "right", CW / 2 - 24);
  y -= 46;
  note("Daily totals only; payments taken after reception close carry forward to the next close.");

  // 3. Cash paid out
  sectionTitle("3. Cash payments out from till", "MANUAL", AMBER);
  box(M, y - 32, CW, 32, CREAM, LINE);
  text("Total cash paid out (excludes floats and Door refunds)", M + 14, y - 20, 10, regular, INK);
  text(money(input.manual.cash_paid_out), M, y - 21, 14, bold, INK, "right", CW - 14);
  y -= 44;

  // 4. Final reconciliation
  sectionTitle("4. Final reconciliation", "AUTO + MANUAL", AMBER);
  const rcols = [CW - 3 * 100, 100, 100, 100];
  const rrow = (cells: string[], fill: ReturnType<typeof rgb>, color: ReturnType<typeof rgb>[], size = 11, h = 24) => {
    box(M, y - h, CW, h, fill);
    let x = M;
    cells.forEach((c, i) => {
      text(c, x + 10, y - h / 2 - size / 3, i === 0 ? 10 : size, bold, color[i] ?? INK, i === 0 ? undefined : "right", rcols[i] - 20);
      x += rcols[i];
    });
    y -= h;
  };
  const white = rgb(1, 1, 1);
  rrow(["Monies summary", "Cash", "Card", "Combined"], NAVY, [white, white, white, white], 10, 24);
  const t = input.totals;
  rrow(["Expected (auto)", money(t.expected_cash), money(t.expected_card), money(t.expected_total)], MINT, []);
  rrow(["Actual received (manual)", money(t.actual_cash), money(t.actual_card), money(t.actual_total)], CREAM, []);
  const dc = (n: number | null) => (n !== null && n < 0 ? RED : n !== null && n > 0 ? GREEN : INK);
  rrow(
    ["Difference (auto)", signed(t.diff_cash), signed(t.diff_card), signed(t.diff_total)],
    ROSE,
    [INK, dc(t.diff_cash), dc(t.diff_card), dc(t.diff_total)],
  );
  y -= 6;
  note("Difference = actual minus expected. Negative = short; positive = over.");
  y += 6;
  note("Expected cash = Door cash + reception cash - cash paid out. Expected card = Door card + reception card.");
  y += 6;
  note("Actual cash excludes till/shopping floats; card totals exclude unrelated transactions.");

  y -= 6;
  box(M, y - 40, CW, 40, white, LINE);
  text("Office copy", M + 12, y - 16, 10, bold, INK);
  text("Print and attach to the supporting cash and card paperwork. Differences checked next day.", M + 12, y - 30, 8.5, regular, MUTED);

  // Footer on every page
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: M, y: M - 4 }, end: { x: W - M, y: M - 4 }, thickness: 0.5, color: LINE });
    const footer = pdfSafe(
      `${input.businessName} Hub  |  ${input.island} ${nightMoniesDateLabel(input.date)}  |  ${input.draft ? "DRAFT" : `Completed ${nightMoniesTimeLabel(input.completedAt)}`}`,
      regular,
    );
    p.drawText(footer, { x: M, y: M - 16, size: 7.5, font: regular, color: MUTED });
    const pn = `${i + 1} / ${pages.length}`;
    p.drawText(pn, { x: W - M - bold.widthOfTextAtSize(pn, 7.5), y: M - 16, size: 7.5, font: bold, color: MUTED });
  });

  return doc.save();
}
