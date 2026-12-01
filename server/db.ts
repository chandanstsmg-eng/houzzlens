import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

/* Quantities are stored as integer thousandths (column suffix _m) so stock never drifts.
   Money is stored as integer paise. Every multi-row change runs inside tx(). */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL, addr TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', gstin TEXT NOT NULL DEFAULT '',
  prefix TEXT NOT NULL DEFAULT 'INV', footer TEXT NOT NULL DEFAULT '', tz TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  paper TEXT NOT NULL DEFAULT 'a5', owner_pw TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS staff (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('owner','cashier')),
  pin_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, failed INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, staff_id TEXT NOT NULL REFERENCES staff(id), device_id TEXT NOT NULL REFERENCES devices(id),
  created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS throttle (k TEXT PRIMARY KEY, fails INTEGER NOT NULL, until INTEGER NOT NULL, first INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, n INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY, sku TEXT NOT NULL COLLATE NOCASE UNIQUE, name TEXT NOT NULL, cat TEXT NOT NULL, unit TEXT NOT NULL,
  cost INTEGER NOT NULL CHECK (cost >= 0), price INTEGER NOT NULL CHECK (price > 0), gst INTEGER NOT NULL,
  hsn TEXT NOT NULL DEFAULT '', min_m INTEGER NOT NULL DEFAULT 0, rack TEXT NOT NULL DEFAULT '',
  stock_m INTEGER NOT NULL DEFAULT 0, open_m INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
  day TEXT NOT NULL, created_at INTEGER NOT NULL, created_by TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sales (
  id TEXT PRIMARY KEY, no TEXT NOT NULL UNIQUE, day TEXT NOT NULL, ts INTEGER NOT NULL,
  staff_id TEXT NOT NULL, staff_name TEXT NOT NULL,
  sub INTEGER NOT NULL, disc INTEGER NOT NULL, round INTEGER NOT NULL, total INTEGER NOT NULL,
  taxable INTEGER NOT NULL, tax INTEGER NOT NULL,
  pay_mode TEXT NOT NULL, pay_cash INTEGER NOT NULL, pay_upi INTEGER NOT NULL, pay_card INTEGER NOT NULL,
  refund INTEGER NOT NULL DEFAULT 0, credit_no TEXT, credit_amt INTEGER NOT NULL DEFAULT 0,
  cust_name TEXT NOT NULL DEFAULT '', cust_phone TEXT NOT NULL DEFAULT '', cust_gstin TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS sales_day ON sales(day);
CREATE TABLE IF NOT EXISTS sale_lines (
  sale_id TEXT NOT NULL REFERENCES sales(id), i INTEGER NOT NULL, product_id TEXT NOT NULL,
  name TEXT NOT NULL, unit TEXT NOT NULL, hsn TEXT NOT NULL, q_m INTEGER NOT NULL, rate INTEGER NOT NULL, gst INTEGER NOT NULL,
  net INTEGER NOT NULL, tx INTEGER NOT NULL, cost INTEGER NOT NULL, PRIMARY KEY (sale_id, i)
);
CREATE INDEX IF NOT EXISTS sale_lines_p ON sale_lines(product_id);
CREATE TABLE IF NOT EXISTS returns (
  id TEXT PRIMARY KEY, no TEXT NOT NULL UNIQUE, day TEXT NOT NULL, ts INTEGER NOT NULL,
  staff_id TEXT NOT NULL, staff_name TEXT NOT NULL, sale_id TEXT NOT NULL REFERENCES sales(id), sale_no TEXT NOT NULL,
  round INTEGER NOT NULL, total INTEGER NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('cash','upi','exchange')),
  reason TEXT NOT NULL DEFAULT '', ex_sale_id TEXT, ex_no TEXT
);
CREATE INDEX IF NOT EXISTS returns_day ON returns(day);
CREATE INDEX IF NOT EXISTS returns_sale ON returns(sale_id);
CREATE TABLE IF NOT EXISTS return_lines (
  return_id TEXT NOT NULL REFERENCES returns(id), i INTEGER NOT NULL, product_id TEXT NOT NULL, name TEXT NOT NULL, unit TEXT NOT NULL,
  q_m INTEGER NOT NULL, amt INTEGER NOT NULL, tx INTEGER NOT NULL, gst INTEGER NOT NULL, cost INTEGER NOT NULL, restock INTEGER NOT NULL,
  PRIMARY KEY (return_id, i)
);
CREATE TABLE IF NOT EXISTS stock_in (
  id TEXT PRIMARY KEY, no TEXT NOT NULL UNIQUE, day TEXT NOT NULL, ts INTEGER NOT NULL, supplier TEXT NOT NULL DEFAULT '',
  inv TEXT NOT NULL DEFAULT '', total INTEGER NOT NULL, src TEXT NOT NULL, staff_id TEXT NOT NULL, staff_name TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS stock_in_day ON stock_in(day);
CREATE TABLE IF NOT EXISTS stock_in_lines (
  stock_in_id TEXT NOT NULL REFERENCES stock_in(id), i INTEGER NOT NULL, product_id TEXT NOT NULL, name TEXT NOT NULL,
  unit TEXT NOT NULL, q_m INTEGER NOT NULL, cost INTEGER NOT NULL, PRIMARY KEY (stock_in_id, i)
);
CREATE TABLE IF NOT EXISTS moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, day TEXT NOT NULL, product_id TEXT NOT NULL,
  name TEXT NOT NULL, unit TEXT NOT NULL, type TEXT NOT NULL, q_m INTEGER NOT NULL, ref TEXT NOT NULL DEFAULT '', staff_name TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS moves_p ON moves(product_id, ts);
CREATE INDEX IF NOT EXISTS moves_ts ON moves(ts);
CREATE TABLE IF NOT EXISTS expenses (
  id TEXT PRIMARY KEY, day TEXT NOT NULL, ts INTEGER NOT NULL, cat TEXT NOT NULL, amt INTEGER NOT NULL CHECK (amt > 0),
  note TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL CHECK (mode IN ('cash','upi')), staff_id TEXT NOT NULL, staff_name TEXT NOT NULL,
  deleted_at INTEGER, deleted_by TEXT
);
CREATE INDEX IF NOT EXISTS expenses_day ON expenses(day);
CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, contact TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
  phone2 TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', gstin TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS supplier_products (
  supplier_id TEXT NOT NULL REFERENCES suppliers(id), product_id TEXT NOT NULL REFERENCES products(id),
  last_cost INTEGER NOT NULL DEFAULT 0, last_day TEXT NOT NULL DEFAULT '', PRIMARY KEY (supplier_id, product_id)
);
CREATE INDEX IF NOT EXISTS supplier_products_p ON supplier_products(product_id);
CREATE TABLE IF NOT EXISTS price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, product_id TEXT NOT NULL, ts INTEGER NOT NULL, day TEXT NOT NULL,
  old_price INTEGER NOT NULL, new_price INTEGER NOT NULL, old_cost INTEGER NOT NULL, new_cost INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '', staff_name TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS price_history_p ON price_history(product_id, ts);
CREATE TABLE IF NOT EXISTS product_aliases (
  norm TEXT NOT NULL, supplier_id TEXT NOT NULL DEFAULT '', product_id TEXT NOT NULL, PRIMARY KEY (norm, supplier_id)
);
`;

/** Columns added after the first release. Safe to run on every start. */
const COLUMNS: [string, string, string][] = [
  ['stock_in', 'supplier_id', "TEXT NOT NULL DEFAULT ''"],
  ['settings', 'default_gst', 'INTEGER NOT NULL DEFAULT 18'],
  ['settings', 'markup', 'INTEGER NOT NULL DEFAULT 25'],
  ['settings', 'cover_days', 'INTEGER NOT NULL DEFAULT 30'],
];

export type Row = Record<string, any>;

export function openDb(file: string) {
  if (file !== ':memory:') mkdirSync(dirname(resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  db.exec(SCHEMA);
  for (const [t, c, def] of COLUMNS) {
    const has = (db.prepare(`PRAGMA table_info(${t})`).all() as Row[]).some((r) => r.name === c);
    if (!has) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`);
  }
  // link stock entries made before suppliers existed to supplier records
  const orphan = db.prepare(`SELECT DISTINCT supplier FROM stock_in WHERE supplier <> '' AND supplier_id = ''`).all() as Row[];
  for (const o of orphan) {
    let s = db.prepare('SELECT id FROM suppliers WHERE name = ?').get(o.supplier) as Row | undefined;
    if (!s) { const id = uid('v'); db.prepare('INSERT INTO suppliers (id, name, created_at) VALUES (?, ?, ?)').run(id, o.supplier, Date.now()); s = { id }; }
    db.prepare('UPDATE stock_in SET supplier_id = ? WHERE supplier = ? AND supplier_id = \'\'').run(s.id, o.supplier);
  }
  db.prepare(`INSERT OR REPLACE INTO meta (k, v) VALUES ('schema', '2')`).run();
  return db;
}

export type DB = ReturnType<typeof openDb>;

/** Runs fn atomically. SQLite serialises writers, so stock checks inside fn cannot race another counter. */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export const all = (db: DB, sql: string, ...p: any[]) => db.prepare(sql).all(...p) as Row[];
export const one = (db: DB, sql: string, ...p: any[]) => db.prepare(sql).get(...p) as Row | undefined;
export const run = (db: DB, sql: string, ...p: any[]) => db.prepare(sql).run(...p);

export const uid = (pre: string) => pre + Date.now().toString(36) + randomBytes(5).toString('hex');
export const toM = (q: number) => Math.round(q * 1000);
export const fromM = (m: number) => m / 1000;

/** Next document number such as INV-0042. Runs inside the caller's transaction. */
export function nextNo(db: DB, counter: string, prefix: string) {
  const r = one(db, 'INSERT INTO counters (name, n) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET n = n + 1 RETURNING n', counter)!;
  return prefix + '-' + String(r.n).padStart(4, '0');
}

/** The shop's calendar day for a timestamp, in the shop's time zone (the server may run in UTC). */
export function dayKey(ts: number, tz: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
}
export function hourOf(ts: number, tz: string) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date(ts)));
}
export function addDays(k: string, n: number) {
  const [y, m, d] = k.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}
