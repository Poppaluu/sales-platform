import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { pg, fromSql, transactionOnClient } from "./postgres";
import { docs, fromDoc, toDoc } from "./mongo";
import { groups, type Transaction } from "./model";
import { HttpError } from "./service";

export type CustomerNameResult = {
  customerId: string;
  customerName: string;
  sqlOnlyUpdated: number;
  sharedUpdated: number;
  mongoOnlyUpdated: number;
  alreadyCurrent: number;
  mongoOnlyMatched: number;
  complete: boolean;
  warning?: string;
};

// Snapshot keys are content-addressed. Never edit a snapshot in place, because
// that would invalidate its hash and could silently rewrite historical fields.
async function renameSqlRow(c: PoolClient, old: Transaction, name: string) {
  const next = { ...old, Customer_Name: name, version: old.version + 1 };
  const values = groups.customer.map((f) => next[f]);
  const key = createHash("sha256").update(JSON.stringify(values)).digest("hex");
  if (next.placement === "both") toDoc(next, "both", next.version);
  await c.query(
    `INSERT INTO customer_snapshots(snapshot_key,${groups.customer.map((f) => f.toLowerCase()).join(",")}) VALUES (${[key, ...values].map((_, i) => "$" + (i + 1)).join(",")}) ON CONFLICT DO NOTHING`,
    [key, ...values],
  );
  await c.query(
    "UPDATE transactions SET customer_key=$1,version=$2 WHERE transaction_id=$3",
    [key, next.version, next.Transaction_ID],
  );
  if (next.placement === "both")
    await c.query(
      "INSERT INTO replication_events(transaction_id,version,payload) VALUES ($1,$2,$3)",
      [next.Transaction_ID, next.version, JSON.stringify(next)],
    );
}

// Match only Mongo-exclusive records. Shared Mongo documents are replicas and
// must be updated by the existing ordered, versioned SQL outbox worker.
async function renameMongoRow(id: string, customerId: string, name: string) {
  const filter = {
    _id: id,
    placement: "mongo" as const,
    "customer.Customer_ID": customerId,
  };
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await docs.findOne(filter);
    if (!current)
      throw Error(`MongoDB transaction ${id} is no longer available`);
    const old = fromDoc(current);
    if (old.Customer_Name === name) return false;
    const next = toDoc(
      { ...old, Customer_Name: name },
      "mongo",
      old.version + 1,
    );
    const result = await docs.replaceOne(
      { ...filter, version: old.version },
      next,
    );
    if (result.matchedCount) return true;
    // Another edit won the race. Read the newest version and preserve its fields.
  }
  throw Error(
    `Concurrent edits prevented updating ${id}; retry the correction`,
  );
}

export async function correctCustomerName(
  rawId: unknown,
  rawName: unknown,
): Promise<CustomerNameResult> {
  if (
    typeof rawId !== "string" ||
    !rawId.trim() ||
    rawId.length > 500 ||
    rawId.includes("\0")
  )
    throw new HttpError(400, "A valid Customer_ID is required");
  if (
    typeof rawName !== "string" ||
    !rawName.trim() ||
    rawName.trim().length > 500 ||
    /[\u0000-\u001f\u007f]/.test(rawName)
  )
    throw new HttpError(
      400,
      "Enter a non-empty customer name (maximum 500 characters, no control characters)",
    );
  const customerId = rawId.trim();
  const customerName = rawName.trim();
  const result: CustomerNameResult = {
    customerId,
    customerName,
    sqlOnlyUpdated: 0,
    sharedUpdated: 0,
    mongoOnlyUpdated: 0,
    alreadyCurrent: 0,
    mongoOnlyMatched: 0,
    complete: false,
  };
  const c = await pg.connect();
  let locked = false;
  let discard = false;
  const lockKey = "customer-name:" + customerId;
  try {
    // Serialize competing corrections of the same ID across both database phases.
    // A session lock survives the SQL COMMIT; use the same pooled connection.
    await c.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
      lockKey,
    ]);
    locked = true;
    // Preflight MongoDB before committing SQL changes. This does not guarantee
    // MongoDB remains reachable, so partial results are handled below.
    const mongoMatches = await docs
      .find({ placement: "mongo", "customer.Customer_ID": customerId })
      .project<{ _id: string }>({ _id: 1 })
      .sort({ _id: 1 })
      .toArray();
    result.mongoOnlyMatched = mongoMatches.length;
    const sql = await transactionOnClient(c, async (client) => {
      // Lock the transaction rows, not their reusable customer snapshots. Then
      // read the latest values under those locks to avoid lost unrelated edits.
      // Resolve membership before locking, then lock by immutable transaction ID.
      // A concurrent edit can create a new customer snapshot, so locking through
      // the join itself could miss a row whose snapshot reference just changed.
      const matches = await client.query(
        `SELECT t.transaction_id FROM transactions t JOIN customer_snapshots s ON s.snapshot_key=t.customer_key WHERE s.customer_id=$1 ORDER BY t.transaction_id`,
        [customerId],
      );
      const ids = matches.rows.map((r) => r.transaction_id as string);
      if (ids.length)
        await client.query(
          "SELECT transaction_id FROM transactions WHERE transaction_id=ANY($1::text[]) ORDER BY transaction_id FOR UPDATE",
          [ids],
        );
      if (!ids.length && !mongoMatches.length)
        throw new HttpError(404, "No transactions found for this Customer_ID");
      const rows = ids.length
        ? (
            await client.query(
              "SELECT * FROM transaction_details WHERE transaction_id=ANY($1::text[]) ORDER BY transaction_id",
              [ids],
            )
          ).rows.map(fromSql)
        : [];
      let sqlOnlyUpdated = 0,
        sharedUpdated = 0,
        alreadyCurrent = 0;
      for (const old of rows) {
        if (old.Customer_Name === customerName) {
          alreadyCurrent++;
          continue;
        }
        await renameSqlRow(client, old, customerName);
        if (old.placement === "both") sharedUpdated++;
        else sqlOnlyUpdated++;
      }
      return { sqlOnlyUpdated, sharedUpdated, alreadyCurrent };
    });
    // SQL updates and their shared outbox events are now committed together.
    Object.assign(result, sql);
    try {
      for (const { _id } of mongoMatches) {
        if (await renameMongoRow(_id, customerId, customerName))
          result.mongoOnlyUpdated++;
        else result.alreadyCurrent++;
      }
      result.complete = true;
    } catch (error) {
      console.error("Customer name correction incomplete:", error);
      result.warning =
        "The SQL phase committed, but MongoDB-only updates could not all be confirmed. Retry with the same name after checking the connection. Already-correct records will be skipped.";
    }
    return result;
  } finally {
    if (locked) {
      try {
        const unlock = await c.query(
          "SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS released",
          [lockKey],
        );
        discard = unlock.rows[0]?.released !== true;
      } catch (error) {
        console.error("Customer correction lock release failed:", error);
        discard = true;
      }
    } else {
      // A failed lock request may have acquired the lock before losing its reply.
      discard = true;
    }
    c.release(discard);
  }
}
