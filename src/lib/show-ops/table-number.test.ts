import assert from "node:assert/strict";
import { test } from "node:test";

import { compareTableNumbers, normaliseTableNumber } from "./table-number";

test("table numbers are tidied, blank means unallocated", () => {
  assert.equal(normaliseTableNumber(" 22 "), "22");
  assert.equal(normaliseTableNumber("Table 16"), "16");
  assert.equal(normaliseTableNumber("t42"), "42");
  assert.equal(normaliseTableNumber("VIP  1"), "VIP 1");
  assert.equal(normaliseTableNumber("Bar"), "Bar");
  assert.equal(normaliseTableNumber("   "), null);
  assert.equal(normaliseTableNumber(null), null);
  assert.equal(normaliseTableNumber("Table"), "Table");
  assert.equal(normaliseTableNumber("Terrace"), "Terrace");
  assert.equal(normaliseTableNumber("Table #7"), "7");
});

test("tables sort as numbers, blanks last", () => {
  const sorted = ["10", "", "2", "Bar", null, "38"].sort(compareTableNumbers);
  assert.deepEqual(sorted, ["2", "10", "38", "Bar", "", null]);
});
