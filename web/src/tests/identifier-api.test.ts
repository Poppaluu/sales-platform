import { test } from "node:test";
import * as assert from "node:assert/strict";
import { PATCH } from "../app/api/transactions/route";

// Invalid patches must be rejected before attempting either database connection.
for (const placement of ["sql", "mongo", "both"] as const) {
  test(`${placement}: PATCH rejects protected identifiers, customer name and unknown fields`, async () => {
    for (const patch of [
      { Transaction_ID: "T2" },
      { Order_ID: "O2" },
      { Order_ID: "O2", Quantity: 5 },
      { Customer_ID: "C2" },
      { Customer_Name: "New name" },
      { placement: "mongo" },
      { version: 3 },
    ]) {
      const response = await PATCH(
        new Request("http://localhost/api/transactions", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: "T1", version: 1, placement, patch }),
        }),
      );
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /read-only/);
    }
  });
}
