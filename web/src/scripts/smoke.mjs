// Run only on a development dataset: creates one shared edit + restores its value,
// leaving two replication events in the log. No records are inserted or deleted.
import assert from "node:assert/strict";
const base = process.env.APP_URL || "http://localhost:3000";
async function request(path, options) {
  const res = await fetch(base + path, options);
  const json = await res.json();
  if (!res.ok) throw Error(`${res.status}: ${json.error}`);
  return json;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const overview = await request("/api/overview");
assert.equal(overview.sqlOnline, true);
assert.equal(overview.mongoOnline, true);
assert.equal(overview.shared, overview.mongoShared);
assert.equal(
  overview.unique,
  overview.sqlOnly + overview.shared + overview.mongoOnly,
);
let row;
for (let page = 1; !row; page++) {
  const result = await request(`/api/transactions?mode=sql&page=${page}`);
  row = result.rows.find((x) => x.placement === "both");
  if (!row && page * 30 >= result.total) throw Error("No shared records found");
}
const id = row.Transaction_ID;
const exact = async (mode) =>
  (
    await request(`/api/transactions?mode=${mode}&q=${encodeURIComponent(id)}`)
  ).rows.find((x) => x.Transaction_ID === id);
const beforeMongo = await exact("mongo");
assert.equal(
  beforeMongo.version,
  row.version,
  "Shared row should be synchronized before test",
);
const all = await request(
  `/api/transactions?mode=all&q=${encodeURIComponent(id)}`,
);
assert.equal(all.rows.filter((x) => x.Transaction_ID === id).length, 1);
async function change(current, value) {
  return (
    await request("/api/transactions", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id,
        placement: "both",
        version: current.version,
        patch: { Promotion_Code: value },
      }),
    })
  ).row;
}
async function verify(expected) {
  for (let i = 0; i < 60; i++) {
    const m = await exact("mongo");
    const events = await request("/api/replication");
    const event = events.events.find(
      (e) => e.transaction_id === id && e.version === expected.version,
    );
    if (m?.version === expected.version && event?.status === "completed") {
      assert.equal(m.Promotion_Code, expected.Promotion_Code);
      return;
    }
    await wait(1000);
  }
  throw Error(
    "Timed out waiting for replica; inspect the Replication dashboard",
  );
}
const original = row.Promotion_Code;
const updated = await change(row, `SMOKE-${Date.now()}`);
try {
  await verify(updated);
  console.log("Shared edit replicated:", id, updated.version);
} finally {
  const restored = await change(updated, original);
  await verify(restored);
  console.log("Original value restored:", id, restored.version);
}
console.log(
  "Smoke test passed: connectivity, deduplication, edit, outbox event and MongoDB replication.",
);
