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

/**
 * The room's table numbers from what staff type, e.g. "2-60 even", "1-30", "2,4,6,8",
 * "1-20, 30-40 even, VIP" (Joel/Matty, 21 Dec: MHT's tables are even numbers only).
 * Keeps typed order, drops repeats, caps at 500 tables.
 */
export function parseRoomTables(spec: string | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (t: string) => {
    const key = t.toLowerCase();
    if (seen.has(key) || out.length >= 500) return;
    seen.add(key);
    out.push(t);
  };
  for (const part of String(spec ?? "").split(/[,;\n]+/)) {
    const seg = part.trim();
    if (!seg) continue;
    const range = seg.match(/^(\d{1,4})\s*(?:-|–|to)\s*(\d{1,4})\s*(even|odd|evens|odds)?$/i);
    if (range) {
      let [a, b] = [Number(range[1]), Number(range[2])];
      if (a > b) [a, b] = [b, a];
      const parity = range[3]?.toLowerCase().startsWith("even") ? 0 : range[3] ? 1 : null;
      for (let n = a; n <= b && out.length < 500; n++) {
        if (parity === null || n % 2 === parity) add(String(n));
      }
      continue;
    }
    const t = normaliseTableNumber(seg);
    if (t && t.length <= 20) add(t);
  }
  return out;
}
