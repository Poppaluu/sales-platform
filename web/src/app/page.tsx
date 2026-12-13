"use client";
import {
  useEffect,
  useState,
  useCallback,
  useRef,
  type FormEvent,
} from "react";
import { Card, StatCard, Badge, EmptyState } from "../components/ui";
import type { CustomerNameResult } from "../lib/customer-name";
import {
  fields,
  isEditableField,
  groups,
  types,
  type Transaction,
  type Data,
  type Field,
  type Placement,
} from "../lib/model";
const pages = [
  "Overview",
  "Transactions",
  "PostgreSQL",
  "MongoDB",
  "Replication",
  "Analytics",
  "Benchmarks",
] as const;
type Page = (typeof pages)[number];
type Mode = "all" | "sql" | "mongo";
const icons = ["◫", "⌕", "▤", "▧", "⇄", "▥", "◴"];
const labels: Record<Placement, string> = {
  sql: "SQL only",
  mongo: "NoSQL only",
  both: "Shared",
};
const fmt = (v: unknown) => (v == null ? "—" : String(v));
const num = (v: unknown) =>
  v == null ? "—" : Number(v).toLocaleString("en-US");
const money = (v: unknown) =>
  v == null
    ? "—"
    : Number(v).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
async function api<T = any>(url: string, options?: RequestInit): Promise<T> {
  const r = await fetch(url, { cache: "no-store", ...options });
  const j = await r.json();
  if (!r.ok) throw Error(j.error || `HTTP ${r.status}`);
  return j as T;
}
function useLive(url: string, interval = 0) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++seq.current;
    try {
      const d = await api(url);
      if (n === seq.current) {
        setData(d);
        setError("");
      }
    } catch (e) {
      if (n === seq.current) setError((e as Error).message);
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [url]);
  useEffect(() => {
    setData(null);
    setLoading(true);
    void refresh();
    const t = interval ? setInterval(refresh, interval) : null;
    return () => {
      ++seq.current;
      if (t) clearInterval(t);
    };
  }, [refresh, interval]);
  return { data, error, loading, refresh };
}
function Notice({ error }: { error: string }) {
  return error ? (
    <div className="notice" role="alert">
      {error}
    </div>
  ) : null;
}
function ModeSelect({
  mode,
  setMode,
}: {
  mode: Mode;
  setMode: (v: Mode) => void;
}) {
  return (
    <div className="segments">
      {(["all", "sql", "mongo"] as const).map((x) => (
        <button
          key={x}
          className={mode === x ? "selected" : ""}
          onClick={() => setMode(x)}
        >
          {x === "all"
            ? "All databases"
            : x === "sql"
              ? "PostgreSQL"
              : "MongoDB"}
        </button>
      ))}
    </div>
  );
}
function Overview({ data, error }: { data: any; error: string }) {
  return (
    <>
      <Notice error={error} />
      <div className="stats">
        <StatCard
          label="Unique transactions"
          value={num(data?.unique)}
          detail="Shared records counted once"
        />
        <StatCard
          label="PostgreSQL"
          value={data?.sqlOnline ? num(data.sqlOnly + data.shared) : "—"}
          detail="SQL-only + primary shared records"
        />
        <StatCard
          label="MongoDB"
          value={
            data?.mongoOnline ? num(data.mongoOnly + data.mongoShared) : "—"
          }
          detail="NoSQL-only + shared replicas"
        />
        <StatCard
          label="Replicated records (primary)"
          value={num(data?.shared)}
          detail="PostgreSQL → MongoDB"
        />
      </div>
      <Card
        title="Data distribution"
        subtitle="Actual record counts in the connected databases."
      >
        <div className="distribution">
          {(["sqlOnly", "shared", "mongoOnly"] as const).map((k, i) => (
            <div
              key={k}
              className={"dist " + ["blue", "purple", "green"][i]}
              style={{ flex: Math.max(1, Number(data?.[k] || 0)) }}
            >
              <strong>{num(data?.[k])}</strong>
              <span>{["SQL only", "Shared", "NoSQL only"][i]}</span>
            </div>
          ))}
        </div>
        {data && data.shared !== data.mongoShared && (
          <p className="muted">
            Shared copy counts differ or a database is offline.
          </p>
        )}
      </Card>
      <Card
        title="Architecture"
        subtitle="One application, two data models, one durable replication queue."
      >
        <div className="architecture">
          <div>
            PostgreSQL <small>Relational snapshots + transactions</small>
          </div>
          <b>→</b>
          <div>
            Outbox worker <small>Retries + version checks</small>
          </div>
          <b>→</b>
          <div>
            MongoDB <small>Embedded documents</small>
          </div>
        </div>
        <p className="muted">
          Shared updates are committed to PostgreSQL first. MongoDB-only and
          SQL-only edits remain in their original database. No Kafka or Redis
          required.
        </p>
      </Card>
    </>
  );
}
function Editor({
  row,
  close,
  onSave,
}: {
  row: Transaction;
  close: () => void;
  onSave: (message?: string) => void;
}) {
  const [draft, setDraft] = useState<Data>(
    () => Object.fromEntries(fields.map((f) => [f, row[f]])) as Data,
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [json, setJson] = useState(false);
  const [renameMode, setRenameMode] = useState(false);
  const [newName, setNewName] = useState("");
  const [correction, setCorrection] = useState<CustomerNameResult | null>(null);
  async function saveCustomerName(e: FormEvent) {
    e.preventDefault();
    if (!row.Customer_ID || !newName.trim() || busy) return;
    if (
      !window.confirm(
        `Set the name of every transaction for ${row.Customer_ID} to ${newName.trim()}? This applies across both databases.`,
      )
    )
      return;
    setBusy(true);
    setError("");
    setCorrection(null);
    try {
      const result = await api<CustomerNameResult>("/api/customers/name", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerId: row.Customer_ID,
          customerName: newName,
        }),
      });
      const summary = `Customer ${result.customerId}: ${result.sqlOnlyUpdated} SQL-only, ${result.sharedUpdated} shared primary, ${result.mongoOnlyUpdated} MongoDB-only updated; ${result.alreadyCurrent} already correct.`;
      if (!result.complete) {
        setCorrection(result);
        setError(`${summary} ${result.warning}`);
        onSave(`${summary} Correction incomplete; retry with the same name.`);
        return;
      }
      onSave(
        `${summary} Shared replicas synchronize asynchronously; check Replication.`,
      );
      close();
    } catch (e) {
      setError(
        `${(e as Error).message} If the result is uncertain, retry with the same name.`,
      );
    } finally {
      setBusy(false);
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const patch = Object.fromEntries(
        fields
          .filter((f) => isEditableField(f) && draft[f] !== row[f])
          .map((f) => [f, draft[f]]),
      );
      if (!Object.keys(patch).length) {
        close();
        return;
      }
      await api("/api/transactions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: row.Transaction_ID,
          version: row.version,
          placement: row.placement,
          patch,
        }),
      });
      onSave();
      close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      className="overlay"
      onClick={() => {
        if (!busy) close();
      }}
    >
      <section
        className="modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Edit transaction"
      >
        <div className="heading">
          <div>
            <h2>{row.Transaction_ID}</h2>
            <p className="muted">
              {labels[row.placement]} · version {row.version}
            </p>
          </div>
          <button onClick={close} disabled={busy}>
            Close
          </button>
        </div>
        <Notice error={error} />
        {row.placement === "both" && (
          <div className="info">
            Shared edits are routed to PostgreSQL and replicated asynchronously.
            A stale version must be reloaded first.
          </div>
        )}
        <div className="toolbar">
          <button
            disabled={busy || !!correction}
            onClick={() => {
              setRenameMode(false);
              setJson(!json);
              setError("");
            }}
          >
            {json ? "Edit fields" : "View document shape"}
          </button>
          <button
            disabled={busy || !row.Customer_ID || !!correction}
            onClick={() => {
              if (
                !renameMode &&
                fields.some((f) => isEditableField(f) && draft[f] !== row[f]) &&
                !window.confirm(
                  "Discard unsaved transaction changes and open the customer-wide correction?",
                )
              )
                return;
              if (!renameMode)
                setDraft(
                  Object.fromEntries(fields.map((f) => [f, row[f]])) as Data,
                );
              setRenameMode(!renameMode);
              setJson(false);
              setError("");
            }}
          >
            {renameMode
              ? "Back to transaction"
              : "Correct customer name (all transactions)"}
          </button>
        </div>
        {renameMode ? (
          <form onSubmit={saveCustomerName}>
            <fieldset>
              <legend>Customer-wide name correction</legend>
              <p>
                This changes every transaction with the exact same Customer ID,
                including missing or inconsistent names, across PostgreSQL and
                MongoDB. Other customers and fields are not changed.
              </p>
              <div className="form-grid">
                <label>
                  Customer ID
                  <input readOnly value={row.Customer_ID ?? ""} />
                </label>
                <label>
                  Name in selected record
                  <input readOnly value={row.Customer_Name ?? ""} />
                </label>
                <label>
                  Corrected name
                  <input
                    required
                    maxLength={500}
                    value={newName}
                    disabled={busy || !!correction}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Enter the correct name"
                  />
                </label>
              </div>
              <p className="muted small">
                Shared MongoDB copies are updated by the replication worker.
                Both databases must be reachable to start; the operation is not
                a distributed atomic transaction.
              </p>
            </fieldset>
            <div className="toolbar">
              <button
                type="submit"
                className="primary"
                disabled={busy || !newName.trim()}
              >
                {busy
                  ? "Correcting…"
                  : correction
                    ? "Retry same correction"
                    : "Correct name in all matching transactions"}
              </button>
              <button type="button" onClick={close} disabled={busy}>
                Close
              </button>
            </div>
          </form>
        ) : json ? (
          <pre>
            {JSON.stringify(
              {
                _id: row.Transaction_ID,
                ...Object.fromEntries(
                  Object.entries(groups).map(([g, fs]) => [
                    g,
                    Object.fromEntries(fs.map((f) => [f, draft[f]])),
                  ]),
                ),
                placement: row.placement,
                version: row.version,
              },
              null,
              2,
            )}
          </pre>
        ) : (
          <form onSubmit={save}>
            {Object.entries(groups).map(([group, fs]) => (
              <fieldset key={group}>
                <legend>{group}</legend>
                <div className="form-grid">
                  {fs.map((f) => (
                    <label key={f}>
                      {f.replaceAll("_", " ")}
                      {f === "Customer_Name"
                        ? " (use customer-wide correction)"
                        : !isEditableField(f) && " (read-only)"}
                      <input
                        value={draft[f] ?? ""}
                        readOnly={!isEditableField(f)}
                        onChange={(e) => {
                          if (isEditableField(f)) {
                            setDraft((d) => ({ ...d, [f]: e.target.value }));
                          }
                        }}
                        placeholder={
                          types[f] === "date"
                            ? "YYYY-MM-DD"
                            : types[f] === "time"
                              ? "HH:MM:SS"
                              : types[f]
                        }
                      />
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
            <p className="muted small">
              Transaction ID, Order ID and Customer ID cannot be changed. Use
              the customer-wide correction button to change a customer name.
              Recorded financial values are edited independently; the
              application does not silently recalculate them.
            </p>
            <div className="toolbar">
              <button type="submit" className="primary" disabled={busy}>
                {busy ? "Saving…" : "Save changes"}
              </button>
              <button type="button" onClick={close} disabled={busy}>
                Cancel
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
function Transactions({ initialMode }: { initialMode: Mode }) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [row, setRow] = useState<Transaction | null>(null);
  const [message, setMessage] = useState("");
  const { data, error, loading, refresh } = useLive(
    `/api/transactions?mode=${mode}&q=${encodeURIComponent(q)}&page=${page}`,
  );
  return (
    <>
      <Card
        title={
          mode === "all"
            ? "Federated transaction search"
            : mode === "sql"
              ? "Relational transaction explorer"
              : "Document transaction explorer"
        }
        subtitle={
          mode === "all"
            ? "Shared rows use their authoritative SQL copy."
            : mode === "sql"
              ? "SQL view reconstructs transaction details using joins."
              : "Documents embed order, customer, product, store and financial data."
        }
      >
        <ModeSelect
          mode={mode}
          setMode={(v) => {
            setMode(v);
            setPage(1);
          }}
        />
        <form
          className="toolbar"
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setQ(input);
            if (input === q && page === 1) void refresh();
          }}
        >
          <input
            className="search"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Search any CSV field…"
            maxLength={500}
          />
          <button className="primary">Search</button>
          <button
            type="button"
            onClick={() => {
              setInput("");
              setQ("");
              setPage(1);
              void refresh();
            }}
          >
            Clear / refresh
          </button>
        </form>
      </Card>
      <Notice error={error} />
      {message && <div className="info">{message}</div>}
      <Card title={`${data ? num(data.total) : "—"} matching transactions`}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {[
                  "Transaction",
                  "Customer",
                  "Product",
                  "Date",
                  "Sales",
                  "Location",
                  "Version",
                  "",
                ].map((h, i) => (
                  <th key={i}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data?.rows.map((r: Transaction) => (
                <tr key={String(r.Transaction_ID)}>
                  <td className="mono">{r.Transaction_ID}</td>
                  <td>{fmt(r.Customer_Name)}</td>
                  <td>{fmt(r.Product_Name)}</td>
                  <td>{fmt(r.Order_Date)}</td>
                  <td>{money(r.Sales_Amount)}</td>
                  <td>
                    <Badge value={labels[r.placement]} />
                  </td>
                  <td>{r.version}</td>
                  <td>
                    <button onClick={() => setRow(r)}>View / edit</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data?.rows.length && (
          <EmptyState>
            {loading ? "Loading…" : "No matching transactions"}
          </EmptyState>
        )}
        <div className="toolbar">
          <button
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => p - 1)}
          >
            Previous
          </button>
          <span className="muted">
            Page {page} / {Math.max(1, Math.ceil((data?.total || 0) / 30))}
          </span>
          <button
            disabled={loading || page * 30 >= (data?.total || 0)}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      </Card>
      {row && (
        <Editor
          row={row}
          close={() => setRow(null)}
          onSave={(message) => {
            setMessage(
              message ??
                (row.placement === "both"
                  ? "Saved to primary. Follow the event on the Replication page."
                  : "Saved successfully."),
            );
            void refresh();
          }}
        />
      )}
    </>
  );
}
function Replication() {
  const { data, error, refresh } = useLive("/api/replication", 2000);
  const [status, setStatus] = useState("all");
  const alive =
    data?.heartbeat && Date.now() - new Date(data.heartbeat).getTime() < 12000;
  const counts = data?.counts;
  return (
    <>
      <Notice error={error} />
      <div className="stats">
        <StatCard
          label="Pending"
          value={num(counts?.pending ?? (data ? 0 : null))}
        />
        <StatCard
          label="Retrying"
          value={num(counts?.retrying ?? (data ? 0 : null))}
        />
        <StatCard
          label="Completed"
          value={num(counts?.completed ?? (data ? 0 : null))}
        />
        <StatCard
          label="Worker"
          value={data ? (alive ? "Online" : "Offline") : "—"}
          detail="Heartbeat every 2 seconds"
        />
      </div>
      <Card
        title="Replication event log"
        subtitle="Latest 100 real events · auto-refresh every 2 seconds · PostgreSQL → MongoDB"
      >
        <div className="toolbar">
          <label>
            Status{" "}
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              {["all", "pending", "retrying", "completed"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <button onClick={refresh}>Refresh</button>
          <span className="muted">
            Last heartbeat:{" "}
            {data?.heartbeat
              ? new Date(data.heartbeat).toLocaleTimeString()
              : "—"}
          </span>
        </div>
        <div className="events">
          {data?.events
            .filter((e: any) => status === "all" || e.status === status)
            .map((e: any) => (
              <details key={e.id} className="event">
                <summary>
                  <span className="mono">
                    #{e.id} · {e.transaction_id} · v{e.version}
                  </span>
                  <Badge value={e.status} />
                  <span>{e.attempts} attempts</span>
                </summary>
                <p>
                  {e.operation} · Created{" "}
                  {new Date(e.created_at).toLocaleString()}
                </p>
                <p>
                  {e.completed_at
                    ? "Completed " + new Date(e.completed_at).toLocaleString()
                    : "Next attempt " +
                      new Date(e.next_attempt_at).toLocaleString()}
                </p>
                {e.completed_at && (
                  <p>
                    End-to-end delay:{" "}
                    {new Date(e.completed_at).getTime() -
                      new Date(e.created_at).getTime()}{" "}
                    ms
                  </p>
                )}
                {e.last_error && <div className="notice">{e.last_error}</div>}
                <pre>{JSON.stringify(e.payload, null, 2)}</pre>
              </details>
            ))}
        </div>
        {!data?.events.length && (
          <EmptyState>
            Edit a shared transaction to generate your first replication event.
          </EmptyState>
        )}
      </Card>
      <Card title="Failure demonstration">
        <p>
          Stop MongoDB with <code>docker compose stop mongo</code>, edit a
          shared record from PostgreSQL, and watch the event move to retrying.
          Restart MongoDB with <code>docker compose start mongo</code>. The
          worker will replay the pending update automatically.
        </p>
      </Card>
    </>
  );
}
function Analytics() {
  const [mode, setMode] = useState<Mode>("all");
  const [group, setGroup] = useState("category");
  const { data, error, loading } = useLive(
    `/api/analytics?mode=${mode}&group=${group}`,
  );
  const max = Math.max(
    1,
    ...(data || []).map((x: any) => Math.abs(Number(x.sales))),
  );
  return (
    <>
      <Card
        title="Sales analytics"
        subtitle="SQL GROUP BY / SUM versus MongoDB aggregation pipelines; combined results exclude replica duplicates."
      >
        <ModeSelect mode={mode} setMode={setMode} />
        <div className="toolbar">
          <label>
            Group by{" "}
            <select value={group} onChange={(e) => setGroup(e.target.value)}>
              {["category", "country", "year", "customer"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        </div>
      </Card>
      <Notice error={error} />
      <Card title="Sales by group">
        {loading && <EmptyState>Loading…</EmptyState>}
        {data?.slice(0, 15).map((r: any) => (
          <div className="bar-row" key={r.label}>
            <span>{r.label}</span>
            <div className="track">
              <div
                style={{ width: `${(Math.abs(Number(r.sales)) / max) * 100}%` }}
              />
            </div>
            <strong>{money(r.sales)}</strong>
          </div>
        ))}
      </Card>
      <Card title="Aggregation results">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Group</th>
                <th>Transactions</th>
                <th>Sales</th>
                <th>Profit</th>
              </tr>
            </thead>
            <tbody>
              {data?.map((r: any) => (
                <tr key={r.label}>
                  <td>{r.label}</td>
                  <td>{num(r.count)}</td>
                  <td>{money(r.sales)}</td>
                  <td>{money(r.profit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
function Benchmarks() {
  const [data, setData] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run() {
    setBusy(true);
    setError("");
    try {
      setData(await api("/api/benchmarks"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Card
        title="Shared-record retrieval benchmark"
        subtitle="Same transaction IDs, warmed connections, seven alternating runs per engine. Measures application-side retrieval and conversion, not raw server execution."
      >
        <button className="primary" onClick={run} disabled={busy}>
          {busy ? "Running…" : "Run benchmark"}
        </button>
        <Notice error={error} />
      </Card>
      {data && (
        <>
          <div className="stats">
            <StatCard
              label="PostgreSQL median"
              value={`${data.sqlMs.toFixed(2)} ms`}
            />
            <StatCard
              label="MongoDB median"
              value={`${data.mongoMs.toFixed(2)} ms`}
            />
            <StatCard label="Shared transactions" value={data.records} />
            <StatCard label="Runs per engine" value={data.runs} />
          </div>
          <Card title="Individual runs">
            <pre>
              {JSON.stringify(
                {
                  sql: data.sqlSamples.map((x: number) => x.toFixed(2)),
                  mongo: data.mongoSamples.map((x: number) => x.toFixed(2)),
                },
                null,
                2,
              )}
            </pre>
          </Card>
        </>
      )}
      <Card title="Interpretation">
        <p>
          Results depend on indexes, local hardware, cache and network
          conditions. They do not establish which database scales better. Avoid
          editing while benchmarking.
        </p>
      </Card>
    </>
  );
}
export default function Home() {
  const [page, setPage] = useState<Page>("Overview");
  const { data, error } = useLive("/api/overview", 5000);
  return (
    <div className="shell">
      <aside>
        <div className="brand">
          <div className="logo">SD</div>
          <div>
            <strong>Sales Data</strong>
            <small>PLATFORM / 01</small>
          </div>
        </div>
        <div className="nav-label">WORKSPACE</div>
        <nav>
          {pages.map((p, i) => (
            <button
              key={p}
              className={p === page ? "active" : ""}
              onClick={() => setPage(p)}
            >
              <span>{icons[i]}</span>
              {p}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          SQL + NoSQL
          <br />
          <span>Distributed data assignment</span>
        </div>
      </aside>
      <div className="workspace">
        <header>
          <span>
            DATA OPERATIONS <b>/</b> {page.toUpperCase()}
          </span>
          <div className="connections">
            <span className={data?.sqlOnline ? "online" : "offline"}>
              ● PostgreSQL
            </span>
            <span className={data?.mongoOnline ? "online" : "offline"}>
              ● MongoDB
            </span>
          </div>
        </header>
        <main>
          <div className="page-title">
            <div>
              <p className="eyebrow">SALES MANAGEMENT / DATABASES</p>
              <h1>{page}</h1>
            </div>
            <span className="muted small">Local development</span>
          </div>
          {page === "Overview" && <Overview data={data} error={error} />}
          {(["Transactions", "PostgreSQL", "MongoDB"] as Page[]).includes(
            page,
          ) && (
            <Transactions
              key={page}
              initialMode={
                page === "PostgreSQL"
                  ? "sql"
                  : page === "MongoDB"
                    ? "mongo"
                    : "all"
              }
            />
          )}
          {page === "Replication" && <Replication />}
          {page === "Analytics" && <Analytics />}
          {page === "Benchmarks" && <Benchmarks />}
        </main>
      </div>
    </div>
  );
}
