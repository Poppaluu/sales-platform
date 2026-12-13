-- RELATIONAL MODEL: Store reusable snapshots of order, customer, store and product attributes.
-- Snapshot keys are generated from the values in storeSql(), not just the original business IDs.
CREATE TABLE IF NOT EXISTS order_snapshots (
  snapshot_key text PRIMARY KEY,
  order_id text,
  order_date date,
  order_time time,
  sales_channel text,
  order_status text,
  payment_method text,
  shipping_method text,
  order_year integer
);

CREATE TABLE IF NOT EXISTS customer_snapshots (
  snapshot_key text PRIMARY KEY,
  customer_id text,
  customer_name text,
  customer_age integer,
  customer_gender text,
  customer_segment text
);

CREATE TABLE IF NOT EXISTS store_snapshots (
  snapshot_key text PRIMARY KEY,
  store_id text,
  store_name text,
  country text,
  region text,
  city text
);

CREATE TABLE IF NOT EXISTS product_snapshots (
  snapshot_key text PRIMARY KEY,
  product_id text,
  product_name text,
  product_category text,
  product_subcategory text
);

-- Each transaction has a unique ID and four foreign keys pointing to its snapshots.
-- Only SQL-exclusive and shared records are stored in PostgreSQL.
CREATE TABLE IF NOT EXISTS transactions (
  transaction_id text PRIMARY KEY,
  order_key text NOT NULL REFERENCES order_snapshots(snapshot_key),
  customer_key text NOT NULL REFERENCES customer_snapshots(snapshot_key),
  store_key text NOT NULL REFERENCES store_snapshots(snapshot_key),
  product_key text NOT NULL REFERENCES product_snapshots(snapshot_key),
  quantity integer,
  unit_price numeric,
  discount_percentage numeric,
  sales_amount numeric,
  cost_amount numeric,
  profit numeric,
  delivery_days integer,
  return_flag text,
  return_reason text,
  sales_representative text,
  promotion_code text,
  customer_rating numeric,
  inventory_level integer,
  -- Placement decides ownership; version increases with each successful modification.
  placement text NOT NULL CHECK (placement IN ('sql','both')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0)
);

-- Reconstruct the original transaction using JOINs. This is a query view, not a second stored copy.
CREATE OR REPLACE VIEW transaction_details AS SELECT
  t.transaction_id,
  o.order_id,
  c.customer_id,
  c.customer_name,
  c.customer_age,
  c.customer_gender,
  c.customer_segment,
  o.order_date::text AS order_date,
  o.order_time::text AS order_time,
  o.sales_channel,
  s.store_id,
  s.store_name,
  s.country,
  s.region,
  s.city,
  p.product_id,
  p.product_name,
  p.product_category,
  p.product_subcategory,
  t.quantity,
  t.unit_price,
  t.discount_percentage,
  t.sales_amount,
  t.cost_amount,
  t.profit,
  o.payment_method,
  o.order_status,
  o.shipping_method,
  t.delivery_days,
  t.return_flag,
  t.return_reason,
  t.sales_representative,
  t.promotion_code,
  t.customer_rating,
  t.inventory_level,
  o.order_year,
  t.placement, t.version
FROM transactions t
JOIN order_snapshots o ON o.snapshot_key = t.order_key
JOIN customer_snapshots c ON c.snapshot_key = t.customer_key
JOIN store_snapshots s ON s.snapshot_key = t.store_key
JOIN product_snapshots p ON p.snapshot_key = t.product_key;

-- TRANSACTIONAL OUTBOX: A durable queue of shared-record UPDATE events.
-- A unique transaction ID/version pair prevents duplicate events for the same version.
CREATE TABLE IF NOT EXISTS replication_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 transaction_id text NOT NULL REFERENCES transactions(transaction_id),
 version integer NOT NULL,
 operation text NOT NULL DEFAULT 'UPDATE',
 -- The payload carries the complete updated record so the worker can transform it into a document.
 payload jsonb NOT NULL,
 -- Track whether delivery is pending, retrying or completed.
 status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','retrying','completed')),
 attempts integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz,
 last_error text,
 UNIQUE (transaction_id,version)
);
-- Index unfinished events to support the worker's due-event query.
CREATE INDEX IF NOT EXISTS replication_ready ON replication_events(next_attempt_at,id) WHERE status <> 'completed';
CREATE INDEX IF NOT EXISTS transactions_placement ON transactions(placement);
CREATE INDEX IF NOT EXISTS product_category ON product_snapshots(product_category);
CREATE INDEX IF NOT EXISTS customer_id ON customer_snapshots(customer_id);
CREATE INDEX IF NOT EXISTS order_date ON order_snapshots(order_date);
-- Store the last worker heartbeat for monitoring.
CREATE TABLE IF NOT EXISTS worker_status (id integer PRIMARY KEY CHECK(id=1), heartbeat timestamptz NOT NULL);
