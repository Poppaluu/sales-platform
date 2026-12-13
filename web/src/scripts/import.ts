import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { fields, parseData, split } from '../lib/model';
import { pg, inTransaction, storeSql } from '../lib/postgres';
import { docs, mongo, toDoc } from '../lib/mongo';
async function main() {
    const path = process.argv[2] || '/data/transactions.csv';
    const raw = readFileSync(path, 'utf8');
    const header = raw.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0];
    const delimiter = header.includes(';') ? ';' : ',';
    // Read CSV headers and reject missing or duplicate column names before processing the rows.
    const rows = parse(raw, { bom: true, delimiter, columns: (h: string[]) => { const normalized = h.map(x => x.trim()); const missing = fields.filter(f => !normalized.includes(f)); if (missing.length)
            throw Error('Missing CSV columns: ' + missing.join(', ')); if (new Set(normalized).size !== normalized.length)
            throw Error('Duplicate header'); return normalized; }, skip_empty_lines: true, trim: true }) as Record<string, unknown>[];
    if (rows.length < 3)
        throw Error('At least 3 records required');
    // Validate every record before writing anything. Reject repeated transaction IDs,
    // which would otherwise conflict with primary keys and replication identity.
    const seen = new Set<string>();
    const data = rows.map((r, i) => { try {
        const d = parseData(r);
        const id = String(d.Transaction_ID);
        if (seen.has(id))
            throw Error('Duplicate ID: ' + id);
        seen.add(id);
        toDoc(d, 'both', 1);
        return d;
    }
    catch (e) {
        throw Error(`CSV record ${i + 1}: ${String(e)}`);
    } });
    // Stable pseudorandom order based on unique ID, independent of file ordering.
    // HASH-BASED ORDERING: SHA-256 provides a reproducible pseudorandom order.
    // The fixed prefix and unique ID give the same order even if the CSV is reordered.
    const hashed = data.map(row => ({ row, key: createHash('sha256').update('sales-split-v1:' + row.Transaction_ID).digest('hex') }));
    hashed.sort((a, b) => a.key.localeCompare(b.key));
    // The data is assigned by position in the sorted list, not by product, customer or database suitability.
    const parts = split(hashed.map(x => x.row));
    // Protect existing edits: do not run the initial import if either database already contains records.
    const sqlCount = Number((await pg.query('SELECT count(*) FROM transactions')).rows[0].count);
    const mongoCount = await docs.countDocuments();
    if (sqlCount || mongoCount)
        throw Error('Databases already contain records. Import refused to avoid overwriting edits. Use the documented reset only if intended.');
    await docs.createIndex({ placement: 1, _id: 1 });
    await docs.createIndex({ 'product.Product_Category': 1 });
    await docs.createIndex({ 'customer.Customer_ID': 1 });
    // SQL and Mongo do not share a transaction. Import is an offline initial load; reset if interrupted.
    // PostgreSQL receives its exclusive fragment and the shared fragment, both starting at version 1.
    await inTransaction(async (c) => { for (const placement of ['sql', 'both'] as const) {
        let n = 0;
        for (const row of parts[placement]) {
            await storeSql(c, row, placement, 1);
            if (++n % 1000 === 0)
                console.log(`SQL ${placement}: ${n}`);
        }
    } });
    // MongoDB receives its exclusive fragment and the same shared fragment in batches of 1,000.
    // Initial copies are inserted directly; later shared edits use the replication worker.
    for (const placement of ['mongo', 'both'] as const) {
        const list = parts[placement];
        for (let i = 0; i < list.length; i += 1000)
            await docs.insertMany(list.slice(i, i + 1000).map(row => toDoc(row, placement, 1)));
    }
    console.log(JSON.stringify({ unique: data.length, sqlOnly: parts.sql.length, mongoOnly: parts.mongo.length, shared: parts.both.length, postgres: parts.sql.length + parts.both.length, mongodb: parts.mongo.length + parts.both.length }, null, 2));
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(async () => { await Promise.allSettled([pg.end(), mongo.close()]); });
