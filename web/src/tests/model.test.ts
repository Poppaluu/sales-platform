import { test } from "node:test";
import * as assert from "node:assert/strict";
import {
  parseData,
  fields,
  isEditableField,
  split,
  mergeRows,
  searchText,
  type Transaction,
} from "../lib/model";
test("18,046 data rows split into 6,015 / 6,015 / 6,016", () => {
  const p = split(Array.from({ length: 18046 }, (_, i) => i));
  assert.deepEqual(
    [p.sql.length, p.mongo.length, p.both.length],
    [6015, 6015, 6016],
  );
  assert.equal(new Set([...p.sql, ...p.mongo, ...p.both]).size, 18046);
});
test("header excluded gives equal groups", () => {
  const p = split(Array.from({ length: 18045 }, (_, i) => i));
  assert.equal(p.both.length, 6015);
});
test("typed fields and historical anomalies are preserved", () => {
  const d = parseData({
    Transaction_ID: "T1",
    Customer_Age: "-1",
    Sales_Amount: "12.3400",
    Order_Date: "2024-02-29",
    Order_Time: "14:37:21",
  });
  assert.equal(d.Customer_Age, -1);
  assert.equal(d.Sales_Amount, "12.3400");
  assert.equal(d.Return_Reason, null);
  assert.ok(searchText(d).includes("12.3400"));
});
test("malformed dates, numbers and missing IDs rejected", () => {
  assert.throws(() => parseData({}));
  assert.throws(() =>
    parseData({ Transaction_ID: "T1", Order_Date: "2025-02-29" }),
  );
  assert.throws(() => parseData({ Transaction_ID: "T1", Quantity: "2.5" }));
  assert.throws(() => parseData({ Transaction_ID: "T1", Profit: "NaN" }));
});
test("merged results prioritize primary version and deduplicate", () => {
  const a = {
    ...parseData({ Transaction_ID: "T1" }),
    placement: "both",
    version: 2,
  } as Transaction;
  const b = { ...a, version: 1 };
  const c = { ...a, Transaction_ID: "T2", placement: "mongo" } as Transaction;
  assert.deepEqual(mergeRows([a], [b, c]), [a, c]);
});

test("identifiers, customer-wide name and unknown fields are excluded from transaction editing", () => {
  assert.equal(isEditableField("Transaction_ID"), false);
  assert.equal(isEditableField("Order_ID"), false);
  assert.equal(isEditableField("placement"), false);
  assert.equal(isEditableField("version"), false);
  assert.equal(isEditableField("unknown"), false);
  assert.equal(isEditableField("Customer_ID"), false);
  assert.equal(isEditableField("Customer_Name"), false);
  assert.equal(isEditableField("Quantity"), true);
  assert.equal(fields.filter(isEditableField).length, 32);
});
test("repeated order IDs remain valid for distinct transactions", () => {
  const a = parseData({ Transaction_ID: "T1", Order_ID: "O1" });
  const b = parseData({ Transaction_ID: "T2", Order_ID: "O1" });
  assert.equal(a.Order_ID, b.Order_ID);
  assert.notEqual(a.Transaction_ID, b.Transaction_ID);
});
