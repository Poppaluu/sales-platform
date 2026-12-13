import { Pool, type PoolClient } from "pg";
import { createHash } from "node:crypto";
import {
  dimensions,
  groups,
  localFields,
  fields,
  type Data,
  type Transaction,
  type Placement,
} from "./model";
const globalPg = globalThis as typeof globalThis & { salesPool?: Pool };
export const pg = (globalPg.salesPool ??= new Pool({
  connectionString:
    process.env.DATABASE_URL ||
    "postgresql://sales:sales@localhost:15432/sales",
  connectionTimeoutMillis: 3000,
}));
// Allow operations holding a session-level advisory lock to use the same connection.
export async function transactionOnClient<T>(
  c: PoolClient,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  await c.query("BEGIN");
  try {
    const result = await fn(c);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  }
}
export async function inTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const c = await pg.connect();
  try {
    return await transactionOnClient(c, fn);
  } finally {
    c.release();
  }
}

export function fromSql(row: Record<string, any>): Transaction {
  return {
    ...Object.fromEntries(fields.map((f) => [f, row[f.toLowerCase()] ?? null])),
    placement: row.placement,
    version: row.version,
  } as Transaction;
}

export async function storeSql(
  c: PoolClient,
  data: Data,
  placement: Exclude<Placement, "mongo">,
  version: number,
) {
  const keys: string[] = [];
  for (const g of dimensions) {
    const fs = groups[g];
    const values = fs.map((f) => data[f]);
    const key = createHash("sha256")
      .update(JSON.stringify(values))
      .digest("hex");
    keys.push(key);
    await c.query(
      `INSERT INTO ${g}_snapshots(snapshot_key,${fs.map((f) => f.toLowerCase()).join(",")}) VALUES (${[key, ...values].map((_, i) => "$" + (i + 1)).join(",")}) ON CONFLICT DO NOTHING`,
      [key, ...values],
    );
  }
  const cols = [
    "transaction_id",
    ...dimensions.map((g) => g + "_key"),
    ...localFields.map((f) => f.toLowerCase()),
    "placement",
    "version",
  ];
  const vals = [
    data.Transaction_ID,
    ...keys,
    ...localFields.map((f) => data[f]),
    placement,
    version,
  ];
  await c.query(
    `INSERT INTO transactions(${cols.join(",")}) VALUES (${vals.map((_, i) => "$" + (i + 1)).join(",")}) ON CONFLICT(transaction_id) DO UPDATE SET ${cols
      .slice(1)
      .map((f) => `${f}=EXCLUDED.${f}`)
      .join(",")}`,
    vals,
  );
}
export async function searchSql(
  q: string,
  limit: number,
  offset = 0,
  sharedOnly = false,
) {
  const where = `strpos(lower(concat_ws(' ',${fields.map((f) => `coalesce(${f.toLowerCase()}::text,'')`).join(",")})),lower($1)) > 0${sharedOnly ? " AND placement='both'" : ""}`;
  // Empty query bypasses the substring expression (PostgreSQL strpos('', '') = 1).
  const [data, count] = await Promise.all([
    pg.query(
      `SELECT * FROM transaction_details WHERE ${where} ORDER BY transaction_id COLLATE "C" LIMIT $2 OFFSET $3`,
      [q, limit, offset],
    ),
    pg.query(
      `SELECT count(*)::int AS n FROM transaction_details WHERE ${where}`,
      [q],
    ),
  ]);
  return { rows: data.rows.map(fromSql), total: Number(count.rows[0].n) };
}
