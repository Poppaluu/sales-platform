import { pg, inTransaction, fromSql, storeSql, searchSql } from "./postgres";
import { docs, fromDoc, toDoc, searchMongo, mongoDb } from "./mongo";
import {
  parseData,
  mergeRows,
  isEditableField,
  type Transaction,
} from "./model";
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function search(
  mode: string,
  q: string,
  page: number,
  size: number,
) {
  const offset = (page - 1) * size;
  if (mode === "sql") return searchSql(q, size, offset);
  if (mode === "mongo") return searchMongo(q, size, offset);
  if (mode !== "all") throw new HttpError(400, "Unknown database");
  // Shared records are read from their authoritative SQL copy. Mongo contributes exclusive records only.
  const [a, b] = await Promise.all([
    searchSql(q, offset + size),
    searchMongo(q, offset + size, 0, "mongo"),
  ]);
  return {
    rows: mergeRows(a.rows, b.rows).slice(offset, offset + size),
    total: a.total + b.total,
  };
}

export async function edit(
  id: string,
  expected: number,
  patch: Record<string, unknown>,
  placement: unknown,
) {
  if (!id || !Number.isInteger(expected) || expected < 1)
    throw new HttpError(400, "Transaction ID and version are required");
  if (placement !== "sql" && placement !== "mongo" && placement !== "both")
    throw new HttpError(400, "Invalid placement");
  if (
    !patch ||
    typeof patch !== "object" ||
    Array.isArray(patch) ||
    Object.keys(patch).some((k) => !isEditableField(k))
  )
    throw new HttpError(
      400,
      "Invalid editable fields. Transaction_ID, Order_ID and Customer_ID are read-only; Customer_Name requires the customer-wide correction operation.",
    );

  function validated(old: Transaction) {
    try {
      return parseData({ ...old, ...patch, Transaction_ID: id });
    } catch (e) {
      throw new HttpError(400, String((e as Error).message));
    }
  }

  //mongo insert
  if (placement === "mongo") {
    const current = await docs.findOne({ _id: id, placement: "mongo" });
    if (!current)
      throw new HttpError(404, "MongoDB-only transaction not found");
    if (current.version !== expected)
      throw new HttpError(409, "Record changed. Reload before editing.");
    const data = validated(fromDoc(current));
    let next;
    try {
      next = toDoc(data, "mongo", expected + 1);
    } catch (e) {
      throw new HttpError(
        400,
        `Invalid document value: ${(e as Error).message}`,
      );
    }

    const result = await docs.replaceOne(
      { _id: id, placement: "mongo", version: expected },
      next,
    );
    if (!result.matchedCount)
      throw new HttpError(409, "Record changed. Reload before editing.");
    return { row: fromDoc(next), replication: "not-required" };
  }

  return inTransaction(async (c) => {
    const lock = await c.query(
      "SELECT placement,version FROM transactions WHERE transaction_id=$1 FOR UPDATE",
      [id],
    );
    if (!lock.rowCount) throw new HttpError(404, "SQL transaction not found");
    const old = fromSql(
      (
        await c.query(
          "SELECT * FROM transaction_details WHERE transaction_id=$1",
          [id],
        )
      ).rows[0],
    );

    if (old.placement !== placement || old.version !== expected)
      throw new HttpError(409, "Record changed. Reload before editing.");
    const data = validated(old);
    // Validate Decimal128 compatibility before committing a shared update.
    if (old.placement === "both") {
      try {
        toDoc(data, "both", expected + 1);
      } catch (e) {
        throw new HttpError(
          400,
          `Invalid document value: ${(e as Error).message}`,
        );
      }
    }

    await storeSql(c, data, old.placement as "sql" | "both", expected + 1);
    const row = { ...data, placement: old.placement, version: expected + 1 };
    if (old.placement === "both")
      await c.query(
        "INSERT INTO replication_events(transaction_id,version,payload) VALUES ($1,$2,$3)",
        [id, row.version, JSON.stringify(row)],
      );
    return {
      row,
      replication: old.placement === "both" ? "pending" : "not-required",
    };
  });
}

export async function overview() {
  const [a, b] = await Promise.allSettled([
    pg.query(
      "SELECT placement,count(*)::int AS n FROM transactions GROUP BY placement",
    ),
    docs
      .aggregate([{ $group: { _id: "$placement", n: { $sum: 1 } } }])
      .toArray(),
  ]);
  const s =
    a.status === "fulfilled"
      ? Object.fromEntries(a.value.rows.map((r) => [r.placement, r.n]))
      : null;
  const m =
    b.status === "fulfilled"
      ? Object.fromEntries(b.value.map((r) => [r._id, r.n]))
      : null;
  return {
    sqlOnline: !!s,
    mongoOnline: !!m,
    sqlOnly: s ? Number(s.sql || 0) : null,
    mongoOnly: m ? Number(m.mongo || 0) : null,
    shared: s ? Number(s.both || 0) : null,
    mongoShared: m ? Number(m.both || 0) : null,
    unique:
      s && m
        ? Number(s.sql || 0) + Number(s.both || 0) + Number(m.mongo || 0)
        : null,
  };
}

export async function replicationStatus() {
  const [a, b, h] = await Promise.all([
    pg.query(
      "SELECT status,count(*)::int AS n FROM replication_events GROUP BY status",
    ),
    pg.query("SELECT * FROM replication_events ORDER BY id DESC LIMIT 100"),
    pg.query("SELECT heartbeat FROM worker_status WHERE id=1"),
  ]);
  return {
    counts: Object.fromEntries(a.rows.map((r) => [r.status, r.n])),
    events: b.rows,
    heartbeat: h.rows[0]?.heartbeat ?? null,
  };
}

export async function analytics(mode: string, group: string) {
  const maps: Record<string, { sql: string; mongo: string }> = {
    category: { sql: "product_category", mongo: "product.Product_Category" },
    country: { sql: "country", mongo: "store.Country" },
    year: { sql: "order_year", mongo: "order.Order_Year" },
    customer: { sql: "customer_id", mongo: "customer.Customer_ID" },
  };
  const col = maps[group];
  if (!col) throw new HttpError(400, "Invalid grouping");
  const getSql = async () =>
    (
      await pg.query(
        `SELECT coalesce(${col.sql}::text,'Unknown') AS label,count(*)::int AS count,coalesce(sum(sales_amount),0)::text AS sales,coalesce(sum(profit),0)::text AS profit FROM transaction_details GROUP BY 1 ORDER BY 1`,
      )
    ).rows;
  const getMongo = async (exclusive: boolean) =>
    await docs
      .aggregate([
        ...(exclusive ? [{ $match: { placement: "mongo" } }] : []),
        {
          $group: {
            _id: { $ifNull: [{ $toString: "$" + col.mongo }, "Unknown"] },
            count: { $sum: 1 },
            sales: { $sum: "$financial.Sales_Amount" },
            profit: { $sum: "$financial.Profit" },
          },
        },
        {
          $project: {
            _id: 0,
            label: "$_id",
            count: 1,
            sales: { $toString: "$sales" },
            profit: { $toString: "$profit" },
          },
        },
      ])
      .toArray();
  // Combined totals use exact SQL NUMERIC arithmetic on the two sets of aggregate strings.
  let rows: any[];
  if (mode === "sql") rows = await getSql();
  else if (mode === "mongo") rows = await getMongo(false);
  else if (mode === "all") {
    const [a, b] = await Promise.all([getSql(), getMongo(true)]);
    rows = (
      await pg.query(
        `SELECT label,sum(count)::int AS count,sum(sales::numeric)::text AS sales,sum(profit::numeric)::text AS profit FROM jsonb_to_recordset($1::jsonb) AS x(label text,count integer,sales text,profit text) GROUP BY label`,
        [JSON.stringify([...a, ...b])],
      )
    ).rows;
  } else throw new HttpError(400, "Invalid mode");
  return rows.sort((a, b) => Number(b.sales) - Number(a.sales));
}

export async function benchmark() {
  const ids = (
    await pg.query(
      "SELECT transaction_id FROM transactions WHERE placement='both' ORDER BY transaction_id LIMIT 100",
    )
  ).rows.map((r) => r.transaction_id as string);
  if (!ids.length) throw new HttpError(400, "Import shared records first");
  const mongoRows = await docs
    .find({ _id: { $in: ids }, placement: "both" })
    .toArray();
  const sqlRows = (
    await pg.query(
      "SELECT transaction_id,version FROM transactions WHERE transaction_id=ANY($1)",
      [ids],
    )
  ).rows;
  const versions = new Map(mongoRows.map((r) => [r._id, r.version]));
  if (sqlRows.some((r) => versions.get(r.transaction_id) !== r.version))
    throw new HttpError(409, "Shared sample is not synchronized; retry later");
  const sqlRead = async () => {
    const r = await pg.query(
      "SELECT * FROM transaction_details WHERE transaction_id=ANY($1)",
      [ids],
    );
    return r.rows.map(fromSql);
  };
  const mongoRead = async () => {
    const r = await docs.find({ _id: { $in: ids } }).toArray();
    return r.map(fromDoc);
  };
  await sqlRead();
  await mongoRead();
  const a: number[] = [],
    b: number[] = [];
  async function measure(fn: () => Promise<Transaction[]>, arr: number[]) {
    const t = performance.now();
    await fn();
    arr.push(performance.now() - t);
  }
  for (let i = 0; i < 7; i++) {
    if (i % 2) {
      await measure(mongoRead, b);
      await measure(sqlRead, a);
    } else {
      await measure(sqlRead, a);
      await measure(mongoRead, b);
    }
  }
  const median = (x: number[]) =>
    [...x].sort((a, b) => a - b)[Math.floor(x.length / 2)];
  return {
    records: ids.length,
    runs: 7,
    sqlMs: median(a),
    mongoMs: median(b),
    sqlSamples: a,
    mongoSamples: b,
  };
}
