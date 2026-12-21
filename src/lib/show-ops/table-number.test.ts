import assert from "node:assert/strict";
import { test } from "node:test";

import { compareTableNumbers, normaliseTableNumber, parseRoomTables } from "./table-number";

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

test("room tables: even ranges, lists and names", () => {
  assert.deepEqual(parseRoomTables("2-10 even"), ["2", "4", "6", "8", "10"]);
  assert.deepEqual(parseRoomTables("1-5 odd"), ["1", "3", "5"]);
  assert.deepEqual(parseRoomTables("2,4, 6 ,4"), ["2", "4", "6"]);
  assert.deepEqual(parseRoomTables("1-3, VIP, Table 40"), ["1", "2", "3", "VIP", "40"]);
  assert.deepEqual(parseRoomTables("10-8"), ["8", "9", "10"]);
  assert.deepEqual(parseRoomTables(""), []);
  assert.equal(parseRoomTables("1-9999").length, 500);
});
