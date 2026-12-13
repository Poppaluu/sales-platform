import { test, mock } from "node:test";
import * as assert from "node:assert/strict";
import { PATCH } from "../app/api/customers/name/route";
import { correctCustomerName } from "../lib/customer-name";
import { pg } from "../lib/postgres";
import { docs, fromDoc, toDoc, type SalesDoc } from "../lib/mongo";
import {
  parseData,
  fields,
  type Transaction,
  type Placement,
} from "../lib/model";

function row(
  id: string,
  placement: Placement,
  customer = "C1",
  name: string | null = "Old",
  age = 30,
): Transaction {
  return {
    ...parseData({
      Transaction_ID: id,
      Customer_ID: customer,
      Customer_Name: name,
      Customer_Age: age,
      Order_ID: "O1",
      Quantity: 2,
      Sales_Amount: "12.30",
    }),
    placement,
    version: 1,
  };
}
function sqlShape(r: Transaction) {
  return {
    ...Object.fromEntries(fields.map((f) => [f.toLowerCase(), r[f]])),
    placement: r.placement,
    version: r.version,
  };
}
// Fake DB driver calls; real service logic and real BSON conversion run in tests.
function setup(
  opts: {
    failMongo?: boolean;
    conflict?: boolean;
    failSql?: boolean;
    failPreflight?: boolean;
  } = {},
) {
  let sql = [
    row("T1", "sql"),
    row("T2", "both", "C1", null, 42),
    row("T3", "sql", "C2"),
    row("T5", "sql", "C1", "New"),
  ];
  const mongo = new Map<string, SalesDoc>([
    ["T2", toDoc(row("T2", "both", "C1", null, 42), "both", 1)],
    ["T4", toDoc(row("T4", "mongo", "C1", "Different", 61), "mongo", 1)],
    ["T6", toDoc(row("T6", "mongo", "C2"), "mongo", 1)],
  ]);
  let events: Transaction[] = [],
    snapshots = new Map<string, string>();
  const calls: string[] = [];
  let backup:
    | {
        sql: Transaction[];
        events: Transaction[];
        snapshots: Map<string, string>;
      }
    | undefined;
  const client = {
    async query(q: string, args: any[] = []) {
      calls.push(q);
      if (q.startsWith("SELECT pg_advisory_lock")) return { rows: [] };
      if (q.startsWith("SELECT pg_advisory_unlock"))
        return { rows: [{ released: true }] };
      if (q === "BEGIN") {
        backup = {
          sql: structuredClone(sql),
          events: structuredClone(events),
          snapshots: new Map(snapshots),
        };
        return { rows: [] };
      }
      if (q === "COMMIT") {
        backup = undefined;
        return { rows: [] };
      }
      if (q === "ROLLBACK") {
        if (backup) ({ sql, events, snapshots } = backup);
        backup = undefined;
        return { rows: [] };
      }
      if (q.includes("JOIN customer_snapshots"))
        return {
          rows: sql
            .filter((r) => r.Customer_ID === args[0])
            .map((r) => ({ transaction_id: r.Transaction_ID })),
        };
      if (q.includes("FOR UPDATE"))
        return {
          rows: sql
            .filter((r) => args[0].includes(r.Transaction_ID))
            .map((r) => ({ transaction_id: r.Transaction_ID })),
        };
      if (q.includes("FROM transaction_details"))
        return {
          rows: sql
            .filter((r) => args[0].includes(r.Transaction_ID))
            .map(sqlShape),
        };
      if (q.startsWith("INSERT INTO customer_snapshots")) {
        snapshots.set(args[0], args[2]);
        return { rows: [] };
      }
      if (q.startsWith("UPDATE transactions SET customer_key")) {
        sql = sql.map((r) =>
          r.Transaction_ID === args[2]
            ? { ...r, Customer_Name: snapshots.get(args[0])!, version: args[1] }
            : r,
        );
        return { rows: [] };
      }
      if (q.startsWith("INSERT INTO replication_events")) {
        if (opts.failSql) throw Error("SQL insert failed");
        events.push(JSON.parse(args[2]));
        return { rows: [] };
      }
      throw Error(`Unexpected SQL: ${q}`);
    },
    release(discard: boolean) {
      assert.equal(discard, false);
      calls.push("release");
    },
  };
  mock.method(pg, "connect", async () => client);
  mock.method(docs, "find", (filter: any) => ({
    project: () => ({
      sort: () => ({
        toArray: async () => {
          if (opts.failPreflight) throw Error("offline");
          assert.equal(filter.placement, "mongo");
          return [...mongo.values()]
            .filter(
              (d) =>
                d.placement === filter.placement &&
                d.customer.Customer_ID === filter["customer.Customer_ID"],
            )
            .map((d) => ({ _id: d._id }));
        },
      }),
    }),
  }));
  mock.method(docs, "findOne", async (filter: any) => {
    const d = mongo.get(filter._id);
    return d &&
      d.placement === filter.placement &&
      d.customer.Customer_ID === filter["customer.Customer_ID"]
      ? d
      : null;
  });
  mock.method(docs, "replaceOne", async (filter: any, next: SalesDoc) => {
    assert.ok(calls.includes("COMMIT"), "SQL phase committed first");
    if (opts.failMongo) throw Error("Mongo disconnected");
    const d = mongo.get(filter._id)!;
    if (opts.conflict) {
      opts.conflict = false;
      mongo.set(
        d._id,
        toDoc({ ...fromDoc(d), Quantity: 9 }, "mongo", d.version + 1),
      );
      return { matchedCount: 0 };
    }
    if (
      d.version !== filter.version ||
      d.placement !== filter.placement ||
      d.customer.Customer_ID !== filter["customer.Customer_ID"]
    )
      return { matchedCount: 0 };
    mongo.set(d._id, next);
    return { matchedCount: 1 };
  });
  return { sql: () => sql, mongo, events: () => events, calls, opts };
}

test("name correction updates exact customer ID across authorities, queues shared replicas, preserves other fields, and retries idempotently", async () => {
  const db = setup({ conflict: true });
  try {
    const r = await correctCustomerName("C1", " New ");
    assert.deepEqual(r, {
      customerId: "C1",
      customerName: "New",
      sqlOnlyUpdated: 1,
      sharedUpdated: 1,
      mongoOnlyUpdated: 1,
      alreadyCurrent: 1,
      mongoOnlyMatched: 1,
      complete: true,
    });
    assert.deepEqual(
      db
        .sql()
        .map((x) => [
          x.Transaction_ID,
          x.Customer_Name,
          x.Customer_Age,
          x.version,
        ]),
      [
        ["T1", "New", 30, 2],
        ["T2", "New", 42, 2],
        ["T3", "Old", 30, 1],
        ["T5", "New", 30, 1],
      ],
    );
    assert.equal(db.events().length, 1);
    assert.deepEqual(db.events()[0], db.sql()[1]);
    assert.equal(
      fromDoc(db.mongo.get("T2")!).Customer_Name,
      null,
      "shared replica must wait for worker",
    );
    const changed = fromDoc(db.mongo.get("T4")!);
    assert.equal(changed.Customer_Name, "New");
    assert.equal(changed.Customer_Age, 61);
    assert.equal(changed.Quantity, 9);
    assert.equal(changed.Sales_Amount, "12.30");
    assert.equal(changed.version, 3);
    assert.ok(db.mongo.get("T4")!.search_text.includes("new"));
    assert.equal(fromDoc(db.mongo.get("T6")!).Customer_Name, "Old");
    const retry = await correctCustomerName("C1", "New");
    assert.equal(retry.complete, true);
    assert.equal(retry.alreadyCurrent, 4);
    assert.equal(
      retry.sharedUpdated + retry.sqlOnlyUpdated + retry.mongoOnlyUpdated,
      0,
    );
    assert.equal(db.events().length, 1);
  } finally {
    mock.restoreAll();
  }
});

test("Mongo failure after SQL commit reports incomplete and same-name retry finishes without duplicate outbox events", async () => {
  const db = setup({ failMongo: true });
  try {
    const partial = await correctCustomerName("C1", "New");
    assert.equal(partial.complete, false);
    assert.equal(partial.sharedUpdated, 1);
    assert.equal(partial.mongoOnlyUpdated, 0);
    assert.match(partial.warning!, /retry/i);
    assert.equal(db.sql()[1].Customer_Name, "New");
    assert.equal(db.events().length, 1);
    db.opts.failMongo = false;
    const retry = await correctCustomerName("C1", "New");
    assert.equal(retry.complete, true);
    assert.equal(retry.mongoOnlyUpdated, 1);
    assert.equal(retry.sharedUpdated, 0);
    assert.equal(db.events().length, 1);
  } finally {
    mock.restoreAll();
  }
});

test("SQL failure rolls back name changes and prevents Mongo writes", async () => {
  const db = setup({ failSql: true });
  try {
    await assert.rejects(correctCustomerName("C1", "New"), /SQL insert failed/);
    assert.equal(db.sql()[0].Customer_Name, "Old");
    assert.equal(db.events().length, 0);
    assert.equal(fromDoc(db.mongo.get("T4")!).Customer_Name, "Different");
    assert.ok(db.calls.includes("ROLLBACK"));
  } finally {
    mock.restoreAll();
  }
});

test("Mongo preflight failure prevents SQL writes; unknown customer returns 404", async () => {
  const db = setup({ failPreflight: true });
  try {
    await assert.rejects(correctCustomerName("C1", "New"), /offline/);
    assert.ok(!db.calls.includes("BEGIN"));
    db.opts.failPreflight = false;
    await assert.rejects(correctCustomerName("C999", "New"), { status: 404 });
    assert.equal(db.events().length, 0);
  } finally {
    mock.restoreAll();
  }
});

test("customer API rejects missing names/IDs, malformed values and extra fields before database access", async () => {
  for (const body of [
    null,
    [],
    { customerId: "C1" },
    { customerId: "", customerName: "New" },
    { customerId: "C1", customerName: "   " },
    { customerId: "C1", customerName: 3 },
    { customerId: "C1", customerName: "New", Quantity: 9 },
    { customerId: "C1", customerName: "a\0b" },
  ]) {
    const response = await PATCH(
      new Request("http://localhost/api/customers/name", {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    );
    assert.equal(response.status, 400);
  }
});
