# Sales Data Platform

A small local data-intensive systems project demonstrating relational PostgreSQL, document-oriented MongoDB, horizontal fragmentation, heterogeneous replication and federated queries. Inspired by the LAN Operation Center project in the same course.

## Quick start (Docker Desktop / WSL 2)

1. Extract this folder. Start Docker Desktop and enable WSL integration if using Ubuntu.
2. Put your actual assignment CSV in `data/transactions.csv`. The supplied `data/demo.csv` contains **12 synthetic records**, not the assignment dataset. The importer accepts comma- or semicolon-separated UTF-8 CSV with the exact 36 named columns; order of columns does not matter. Header is not counted. Use ISO dates and times, decimal points, and unique transaction IDs. Missing fields are nullable except ID; malformed typed values fail with a record number before import. Existing valid but unusual values are not silently cleaned.
3. In the project root (Ubuntu or Git Bash):

```bash
bash setup.sh
```

For an isolated demo without the real CSV, run `bash setup.sh --demo` instead. The importer refuses to overwrite an existing dataset. For restarting an already imported project use `docker compose up -d` rather than the setup script. Visit **http://localhost:3000**.

### PowerShell equivalent (from project root)

```powershell
docker compose up -d --wait postgres mongo
docker compose build web worker importer
docker compose run --rm importer npm run import -- /data/transactions.csv
docker compose up -d web worker
```

For demo, replace `/data/transactions.csv` with `/data/demo.csv`.

### Daily development

```bash
docker compose up -d
docker compose ps
docker compose logs -f web worker
docker compose stop
```

Source code is bind-mounted for web and worker. Next.js dev reloads UI changes; run `docker compose restart worker` after changing the worker or shared backend code. If dependencies change, rebuild with `docker compose up -d --build web worker`. The containers use Node 22. PostgreSQL host port 15432 and MongoDB host port 27017 are loopback-only; change them if occupied. This is a local classroom project; do not expose it to the internet. Development credentials are intentionally simple.

If you prefer the previous group's host web workflow, run only `docker compose up -d postgres mongo worker`, then `cd web`, `npm install`, `npm run dev`. The source defaults to the host database ports. Stop the containerized web service if it is already using port 3000. No Prisma required: `pg` and the MongoDB driver expose native features directly.

### Reimport (DESTRUCTIVE)

Only if you want to delete **all existing data, edits and replication history**, e.g. switching from demo to the real dataset:

```bash
docker compose down -v
bash setup.sh
```

Volumes otherwise persist across stops and restarts. Initial seeding is an offline operation, not a distributed atomic transaction; if an import fails after partial writes, fix the error and reset the volumes before retrying. Do not import while another user is editing.

## Features and evaluation

- Overview: live connection status and actual counts (polling every five seconds).
- Transactions: combined or individual database search across all 36 fields, sorted by ID, 30 results/page. Combined mode reads SQL (including shared primaries) and Mongo-exclusive documents only, so stale replicas cannot create duplicates or stale search results. Both databases must be reachable for a complete combined search; individual search still works on the available database.
- PostgreSQL: typed relational data with foreign keys to reusable order/customer/store/product snapshots; joined view reconstructs each original row. Snapshot identities include their attributes so inconsistent historical customer/product/order details are not overwritten or lost. Updating a transaction creates/reuses a snapshot, rather than rewriting the history of other transactions. Unreferenced old snapshots are retained in this small project.
- MongoDB: one document per transaction, with embedded nested order, customer, product, store, financial and fulfillment groups. Financial values are Decimal128; the JSON viewer shows a convenient logical shape rather than raw BSON Extended JSON.
- Modification: edit all 35 non-ID fields. IDs and original placement are immutable. Optimistic version checks prevent lost updates. Financial values are independent recorded values, not automatically recalculated. No insert/delete UI (the task requires modifying existing data).
- Replication: durable SQL outbox, background worker, automatic retries, per-record order, full snapshots, version checks, and a live dashboard showing latest 100 events, status, attempts, timestamps, last failure, payload and elapsed time. Only shared records replicate. Initial imports create both copies directly and do not populate the event log.
- Analytics: SQL GROUP BY and MongoDB aggregation pipelines, grouped by product category, country, year or customer ID. Combined aggregation excludes shared Mongo copies. Exact decimal arithmetic in the DB; display rounds to two decimals. Currency is not specified in the CSV; the app does not infer a currency or exchange rates.
- Benchmark: same up-to-100 shared IDs with matching versions, warm-up, seven alternating runs, median end-to-end read and conversion times. Not a scalability benchmark; avoid edits while testing.

## Data partition

Stable pseudorandom order based on SHA-256 of transaction ID, then thirds. For 18,046 actual records: 6,015 SQL-only, 6,015 Mongo-only, 6,016 both. Each DB contains 12,031 records, 18,046 unique transactions and 24,062 total copies. If 18,046 includes the header, all groups have 6,015. Dashboard shows actual counts, not fixed estimates.

## Replication protocol

PostgreSQL is the single write leader for shared records, including edits initiated in MongoDB view. SQL-only and MongoDB-only records use their original databases. This avoids multi-leader conflict resolution. All mutations must go through the application; direct manual database changes are not captured.

1. API checks the supplied record version, locks the SQL row and modifies its relational data.
2. In the same PostgreSQL transaction, insert the full canonical transaction payload into `replication_events`. Commit both together or neither.
3. Worker polls for ready events, uses `FOR UPDATE SKIP LOCKED` and prevents later versions of the same transaction overtaking pending earlier ones.
4. Transform canonical data into MongoDB nested document. If a target copy has an equal or newer version, skip the write. Otherwise insert/replace with a version guard.
5. Mark event completed only after the Mongo write is acknowledged. If the worker crashes between Mongo acknowledgement and SQL commit, the next attempt recognizes the version and safely completes. If Mongo fails, save error and retry after exponential delay up to 30 seconds; retries continue until success. A pending event is not a guarantee of current synchronization. Event status changes are visible after the SQL transaction commits.

This is asynchronous, single-leader, application-level heterogeneous replication using a transactional outbox (at-least-once delivery attempts, idempotent application, eventual consistency when both services recover). No external broker is needed. A future Kafka producer could read the outbox and a consumer could reuse the document transformation/version checks; no Kafka adapter is implemented.

### Demonstration checklist

1. Open Overview; verify distribution. Search a known shared ID in SQL, Mongo and All. All returns it only once.
2. Edit a shared record in SQL or combined mode. Open Replication; see event payload, status and version. In Mongo mode refresh and verify new values.
3. Edit an exclusive record; no replication event should be generated.
4. Run `docker compose stop mongo`. Edit a shared transaction **from SQL mode**. Watch retrying event and failure details. SQL edit remains committed. Run `docker compose start mongo`; wait for retry, then verify completed status and the new Mongo value.
5. Run `docker compose stop worker`, edit a shared record twice (refresh version between edits), verify two pending events, then `docker compose start worker`; verify ordered completion and latest Mongo version.
6. Compare combined analytics against individual databases (their totals overlap). Run the benchmark after replication completes.

## Layout

```text
sales-platform/
  compose.yaml
  setup.sh
  data/                        # CSV input, demo
  infra/postgres/01-schema.sql  # schema and outbox
  web/
    Dockerfile
    package.json
    src/
      app/                     # dashboard and Next.js API routes
      components/ui.tsx         # shared Card, StatCard, Badge, EmptyState
      lib/model.ts              # canonical 36-field mapping
      lib/postgres.ts           # SQL queries and relational snapshots
      lib/mongo.ts              # BSON document transformation and queries
      lib/service.ts            # federated search, editing, analytics
      workers/replication.ts    # asynchronous worker
      scripts/import.ts         # CSV import and partitioning
      tests/model.test.ts       # basic pure logic tests
```

Commands for validation (requires dependency install):

```bash
docker compose run --rm --no-deps web npm test
docker compose run --rm --no-deps web npm run typecheck
```

SQL and Mongo databases must be running to exercise integration behavior. The delivered code has not been run against live database containers in the generation environment; follow the checklist above to verify actual operation with your data. The real CSV was not available during creation; the importer assumes the schema supplied in the assignment description.

### Optional automated integration smoke test

With a populated app and both databases running, run from the project root using Node.js 22:

```bash
node web/src/scripts/smoke.mjs
```

This test **modifies a shared record and then restores its original promotion code**, leaving two real events and higher versions in the log. Use a development dataset only, and avoid concurrent edits. It checks connection counts, deduplication, editing and eventual delivery. It is included for local verification and was not executed in the generation environment.

## AI usage and contribution

ChatGPT (OpenAI) was used extensively during the planning, development and documentation of this project.

| Area | AI contribution |
|---|---|
| System architecture | Designing the combined PostgreSQL and MongoDB architecture and selecting appropriate technologies. |
| Database modelling | Creating the relational schema, document structure, historical snapshots and common data model. |
| Data fragmentation | Implementing the deterministic division of the dataset into three approximately equal subsets. |
| Search functionality | Implementing individual and combined database searches, pagination and duplicate prevention. |
| Data modification | Implementing transaction modification, version checking and concurrency control. |
| Replication | Designing and implementing the asynchronous replication protocol, transactional outbox, event ordering and automatic retry mechanism. |
| Frontend | Generating the user interface, database explorers and replication monitoring dashboard. |
| Analytics and benchmarking | Implementing database-specific aggregation queries and performance comparisons. |
| Development environment | Creating the Docker Compose configuration, setup scripts and database connections. |
| Data cleaning | Creating a Python script for removing and documenting duplicate transaction identifiers and resolving data type validation issues. |
| Documentation | Generating code comments, technical documentation and explanations of the implemented functionality. |

The initial implementation of the application was generated by ChatGPT based on the assignment requirements and design decisions by me. I directed the development process, selected the functionalities, ran and tested the application locally, and investigated problems encountered during implementation.

AI-generated code and architectural decisions were reviewed through practical testing and discussions to support my understanding of the implemented database concepts.
