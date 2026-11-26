import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type SmartCareDb = DatabaseSync;

const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS businesses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  industry TEXT NOT NULL,
  operating_hours TEXT NOT NULL DEFAULT 'Mon-Sat 09:00-19:00 UTC',
  currency TEXT NOT NULL DEFAULT 'USD',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'staff', 'admin')),
  password_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, email)
);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  marketing_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (marketing_opt_in IN (0, 1)),
  preferred_channel TEXT NOT NULL DEFAULT 'website' CHECK (preferred_channel IN ('website', 'whatsapp')),
  loyalty_tier TEXT NOT NULL DEFAULT 'Standard',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, email)
);

CREATE TABLE IF NOT EXISTS customer_channel_identities (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('website', 'whatsapp')),
  channel_identifier TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 1 CHECK (verified IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, channel, channel_identifier)
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('website', 'whatsapp', 'owner_dashboard')),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED', 'ESCALATED')),
  last_sentiment TEXT DEFAULT 'neutral',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  sender_type TEXT NOT NULL CHECK (sender_type IN ('customer', 'ai', 'owner', 'system')),
  channel TEXT NOT NULL CHECK (channel IN ('website', 'whatsapp', 'owner_dashboard', 'scheduler')),
  external_message_id TEXT,
  body TEXT NOT NULL,
  task_id TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, external_message_id)
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  color TEXT NOT NULL,
  gender TEXT NOT NULL DEFAULT 'Unisex',
  style TEXT NOT NULL DEFAULT 'Casual',
  sizes_json TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  image_url TEXT,
  returnable INTEGER NOT NULL DEFAULT 1 CHECK (returnable IN (0, 1)),
  return_window_days INTEGER NOT NULL DEFAULT 30,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, sku)
);

CREATE TABLE IF NOT EXISTS inventory (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity_on_hand INTEGER NOT NULL CHECK (quantity_on_hand >= 0),
  reserved_quantity INTEGER NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0),
  reorder_threshold INTEGER NOT NULL DEFAULT 8 CHECK (reorder_threshold >= 0),
  reorder_quantity INTEGER NOT NULL DEFAULT 25 CHECK (reorder_quantity > 0),
  unit_cost_cents INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  order_number TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PROCESSING', 'SHIPPED', 'IN_TRANSIT', 'DELAYED', 'DELIVERED', 'RETURN_REQUESTED', 'CANCELLED', 'REFUNDED')),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  tracking_number TEXT,
  carrier TEXT,
  estimated_delivery_at TEXT,
  delivered_at TEXT,
  shipping_address TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, order_number)
);

CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  selected_size TEXT NOT NULL,
  selected_color TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS complaints (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  category TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'URGENT')),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'ESCALATED', 'RESOLVED')),
  description TEXT NOT NULL,
  idempotency_key TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS return_requests (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT REFERENCES products(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'APPROVED' CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PICKUP_SCHEDULED', 'COMPLETED')),
  refund_amount_cents INTEGER NOT NULL DEFAULT 0,
  is_exceptional INTEGER NOT NULL DEFAULT 0 CHECK (is_exceptional IN (0, 1)),
  verified_at TEXT,
  idempotency_key TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS sales_leads (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  interest TEXT NOT NULL,
  budget_cents INTEGER,
  status TEXT NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW', 'QUALIFIED', 'FOLLOW_UP', 'CONVERTED', 'CLOSED')),
  notes TEXT,
  idempotency_key TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS followups (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  lead_id TEXT NOT NULL REFERENCES sales_leads(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  scheduled_for TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'website',
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'COMPLETED', 'CANCELLED')),
  message_preview TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS agent_tasks (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  source_channel TEXT NOT NULL,
  objective TEXT NOT NULL,
  intent TEXT NOT NULL,
  urgency TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (urgency IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  status TEXT NOT NULL CHECK (status IN ('OBSERVING', 'PLANNING', 'EXECUTING', 'VERIFYING', 'AWAITING_APPROVAL', 'COMPLETED', 'ESCALATED', 'FAILED', 'REJECTED')),
  execution_plan_json TEXT NOT NULL DEFAULT '[]',
  assigned_agents_json TEXT NOT NULL DEFAULT '[]',
  action_history_json TEXT NOT NULL DEFAULT '[]',
  approval_state TEXT NOT NULL DEFAULT 'NONE' CHECK (approval_state IN ('NONE', 'PENDING', 'APPROVED', 'REJECTED')),
  verification_state TEXT NOT NULL DEFAULT 'PENDING' CHECK (verification_state IN ('PENDING', 'VERIFIED', 'FAILED', 'SKIPPED')),
  verification_result_json TEXT,
  pending_action_payload_json TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  error_details TEXT,
  final_result TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS agent_actions (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
  agent_name TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  input_json TEXT NOT NULL,
  output_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'SUCCESS', 'FAILED', 'BLOCKED_FOR_APPROVAL')),
  idempotency_key TEXT,
  duration_ms INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES agent_tasks(id) ON DELETE SET NULL,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  action_type TEXT NOT NULL,
  risk_level TEXT NOT NULL CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH')),
  title TEXT NOT NULL,
  reason TEXT NOT NULL,
  proposed_payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  decided_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  decision_notes TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  task_id TEXT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('agent', 'owner', 'customer', 'system', 'permission_engine', 'verification_agent')),
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  details_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS business_settings (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL UNIQUE REFERENCES businesses(id) ON DELETE CASCADE,
  return_window_days INTEGER NOT NULL DEFAULT 30,
  auto_approve_standard_returns INTEGER NOT NULL DEFAULT 1 CHECK (auto_approve_standard_returns IN (0, 1)),
  auto_approve_refund_limit_cents INTEGER NOT NULL DEFAULT 0,
  low_stock_alert_enabled INTEGER NOT NULL DEFAULT 1 CHECK (low_stock_alert_enabled IN (0, 1)),
  delivery_delay_sla_hours INTEGER NOT NULL DEFAULT 48,
  whatsapp_enabled INTEGER NOT NULL DEFAULT 1 CHECK (whatsapp_enabled IN (0, 1)),
  return_policy_summary TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_customers_business ON customers(business_id);
CREATE INDEX IF NOT EXISTS idx_orders_business_customer ON orders(business_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_returns_business_order ON return_requests(business_id, order_id);
CREATE INDEX IF NOT EXISTS idx_tasks_business_status ON agent_tasks(business_id, status);
CREATE INDEX IF NOT EXISTS idx_approvals_business_status ON approvals(business_id, status);
CREATE INDEX IF NOT EXISTS idx_audit_business_created ON audit_logs(business_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);
`;

export function createDatabase(dbPath?: string): SmartCareDb {
  const resolvedPath =
    dbPath ?? process.env.SMARTCARE_DB_PATH ?? path.resolve(process.cwd(), 'data', 'smartcare.db');
  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }
  const db = new DatabaseSync(resolvedPath);
  db.exec(SCHEMA_SQL);

  // Idempotent column migrations for pre-existing SQLite files
  const productCols = db.prepare(`PRAGMA table_info(products)`).all() as Array<{ name: string }>;
  const productColSet = new Set(productCols.map((c) => c.name));
  if (!productColSet.has('gender')) {
    db.exec(`ALTER TABLE products ADD COLUMN gender TEXT NOT NULL DEFAULT 'Unisex'`);
  }
  if (!productColSet.has('style')) {
    db.exec(`ALTER TABLE products ADD COLUMN style TEXT NOT NULL DEFAULT 'Casual'`);
  }

  const msgCols = db.prepare(`PRAGMA table_info(messages)`).all() as Array<{ name: string }>;
  const msgColSet = new Set(msgCols.map((c) => c.name));
  if (!msgColSet.has('metadata_json')) {
    db.exec(`ALTER TABLE messages ADD COLUMN metadata_json TEXT`);
  }

  return db;
}

export function withTransaction<T>(db: SmartCareDb, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback error if transaction already closed
    }
    throw err;
  }
}
