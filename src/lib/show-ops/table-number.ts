/**
 * Table numbers (Richard, 21 Dec 2026): after the night's table plan, reception
 * sets a table on the bookings that need one. Blank = unallocated, sit anywhere.
 */

/** Tidy what staff type: trim, drop a leading "table"/"T", collapse spaces. "" -> null. */
export function normaliseTableNumber(raw: unknown): string | null {
  const text = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(table|tbl|t)\s*[.:#-]?\s*(?=\d)/i, "")
    .trim();
  return text ? text : null;
}

/** Table 2 before table 10, then text tables ("Bar", "VIP 1"), blanks last. */
export function compareTableNumbers(a: string | null | undefined, b: string | null | undefined): number {
  const x = (a ?? "").trim();
  const y = (b ?? "").trim();
  if (!x || !y) return x ? -1 : y ? 1 : 0;
  return x.localeCompare(y, undefined, { numeric: true, sensitivity: "base" });
}
