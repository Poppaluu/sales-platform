import { pg, inTransaction } from "../lib/postgres";
import { docs, toDoc, mongo } from "../lib/mongo";
import { type Data } from "../lib/model";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let running = true;
process.on("SIGTERM", () => {
  running = false;
});
process.on("SIGINT", () => {
  running = false;
});

// REPLICATION PROTOCOL: Process one queued update from PostgreSQL to MongoDB.
async function processOne() {
  return inTransaction(async (c) => {
    // Select a due, unfinished event. NOT EXISTS blocks newer versions until older events finish.
    // FOR UPDATE SKIP LOCKED prevents cooperating workers from claiming the same event at once.
    const r = await c.query(
      `SELECT e.* FROM replication_events e WHERE e.status <> 'completed' AND e.next_attempt_at<=now() AND NOT EXISTS (SELECT 1 FROM replication_events older WHERE older.transaction_id=e.transaction_id AND older.version<e.version AND older.status<>'completed') ORDER BY e.id LIMIT 1 FOR UPDATE SKIP LOCKED`,
    );
    const e = r.rows[0];
    if (!e) return false;
    try {
      // Find the target document by the same transaction ID used in PostgreSQL.
      const current = await docs.findOne({ _id: e.transaction_id });
      // Do not overwrite a MongoDB-exclusive document with a shared replica.
      if (current && current.placement !== "both")
        throw Error("Target placement mismatch");
      // IDEMPOTENCY: Only apply missing or older versions. An already-applied event can safely be retried
      // if the worker crashed before recording completion.
      if (!current || current.version < e.version) {
        // Transform the common event payload into MongoDB's nested document format.
        const next = toDoc(e.payload as Data, "both", e.version);
        if (!current) await docs.insertOne(next);
        else {
          // Conditionally replace the expected replica version to detect concurrent changes.
          const applied = await docs.replaceOne(
            {
              _id: e.transaction_id,
              placement: "both",
              version: current.version,
            },
            next,
          );
          if (!applied.matchedCount)
            throw Error("Concurrent replica change; retry");
        }
      }
      // Acknowledge delivery after MongoDB succeeds, or if its version is already at least as new.
      await c.query(
        "UPDATE replication_events SET status='completed',attempts=attempts+1,completed_at=now(),last_error=NULL WHERE id=$1",
        [e.id],
      );
      console.log(
        `Replicated event ${e.id}: ${e.transaction_id} v${e.version}`,
      );
    } catch (error) {
      // EXPONENTIAL BACKOFF: Retry after 2, 4, 8, 16, then at most 30 seconds.
      // The durable event remains available even if MongoDB is temporarily offline.
      const delay = Math.min(30, 2 ** Math.min(e.attempts + 1, 5));
      // Record the failure, attempt count and next retry time for the dashboard.
      await c.query(
        "UPDATE replication_events SET status='retrying',attempts=attempts+1,last_error=$2,next_attempt_at=now()+($3::int*interval '1 second') WHERE id=$1",
        [e.id, String(error).slice(0, 2000), delay],
      );
      console.error(`Event ${e.id} retry in ${delay}s:`, String(error));
    }
    return true;
  });
}
// The independent worker polls the outbox until it receives a shutdown signal.
async function main() {
  console.log("Replication worker: PostgreSQL → MongoDB");
  let heartbeat = 0;
  while (running) {
    try {
      // Update the heartbeat approximately every two seconds while the loop is responsive.
      if (Date.now() - heartbeat > 2000) {
        await pg.query(
          "INSERT INTO worker_status(id,heartbeat) VALUES(1,now()) ON CONFLICT(id) DO UPDATE SET heartbeat=now()",
        );
        heartbeat = Date.now();
      }
      // If there are no eligible events, wait 750 ms before polling again.
      if (!(await processOne())) await wait(750);
    } catch (e) {
      console.error("Worker:", String(e));
      await wait(2000);
    }
  }
  await Promise.allSettled([pg.end(), mongo.close()]);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
