import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

/* Quantities are stored as integer thousandths (column suffix _m) so stock never drifts.
   Money is stored as integer paise. Every multi-row change runs inside tx(). */

/** returns: 'credit' (refund to the customer's khata) was added later; older databases are rebuilt in openDb. */
const RETURNS_TABLE = (name: string) => `CREATE TABLE IF NOT EXISTS ${name} (
  id TEXT PRIMARY KEY, no TEXT NOT NULL UNIQUE, day TEXT NOT NULL, ts INTEGER NOT NULL,
  staff_id TEXT NOT NULL, staff_name TEXT NOT NULL, sale_id TEXT NOT NULL REFERENCES sales(id), sale_no TEXT NOT NULL,
  round INTEGER NOT NULL, total INTEGER NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('cash','upi','exchange','credit')),
  reason TEXT NOT NULL DEFAULT '', ex_sale_id TEXT, ex_no TEXT
);`;
const RETURNS_COLS = 'id, no, day, ts, staff_id, staff_name, sale_id, sale_no, round, total, mode, reason, ex_sale_id, ex_no';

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
${RETURNS_TABLE('returns')}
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
-- WhatsApp messages this shop sent (or opened as a wa.me link). Never holds the API token.
CREATE TABLE IF NOT EXISTS bill_links (
  token TEXT PRIMARY KEY, sale_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bill_links_sale ON bill_links(sale_id);
CREATE TABLE IF NOT EXISTS wa_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, kind TEXT NOT NULL, phone TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('sent','failed','link')), error TEXT NOT NULL DEFAULT '', msg_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS wa_log_ts ON wa_log(ts);
CREATE INDEX IF NOT EXISTS wa_log_ref ON wa_log(ref, ts);
-- Pro: customer credit (khata). Balance = SUM(ledger.amount); + means the customer owes more.
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', gstin TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', credit_limit INTEGER NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS customers_phone ON customers(phone) WHERE phone <> '';
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id TEXT NOT NULL REFERENCES customers(id), ts INTEGER NOT NULL, day TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('sale','payment','adjust','return')), amount INTEGER NOT NULL,
  sale_id TEXT, ref TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  staff_id TEXT NOT NULL, staff_name TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_c ON ledger(customer_id, id);
CREATE INDEX IF NOT EXISTS ledger_day ON ledger(day);
CREATE INDEX IF NOT EXISTS ledger_sale ON ledger(sale_id);
-- Pro: quotations. They never touch stock.
CREATE TABLE IF NOT EXISTS quotes (
  id TEXT PRIMARY KEY, no TEXT NOT NULL UNIQUE, day TEXT NOT NULL, ts INTEGER NOT NULL, valid_until TEXT NOT NULL,
  staff_id TEXT NOT NULL, staff_name TEXT NOT NULL,
  cust_name TEXT NOT NULL DEFAULT '', cust_phone TEXT NOT NULL DEFAULT '', cust_gstin TEXT NOT NULL DEFAULT '', customer_id TEXT NOT NULL DEFAULT '',
  disc_type TEXT NOT NULL DEFAULT 'amt', disc_val REAL NOT NULL DEFAULT 0,
  sub INTEGER NOT NULL, disc INTEGER NOT NULL, round INTEGER NOT NULL, total INTEGER NOT NULL, taxable INTEGER NOT NULL, tax INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','billed','expired','cancelled')), sale_id TEXT
);
CREATE INDEX IF NOT EXISTS quotes_day ON quotes(day);
CREATE TABLE IF NOT EXISTS quote_lines (
  quote_id TEXT NOT NULL REFERENCES quotes(id), i INTEGER NOT NULL, product_id TEXT NOT NULL,
  name TEXT NOT NULL, unit TEXT NOT NULL, hsn TEXT NOT NULL, q_m INTEGER NOT NULL, rate INTEGER NOT NULL, gst INTEGER NOT NULL,
  net INTEGER NOT NULL, tx INTEGER NOT NULL, PRIMARY KEY (quote_id, i)
);
`;

/** Columns added after the first release. Safe to run on every start. */
const COLUMNS: [string, string, string][] = [
  ['stock_in', 'supplier_id', "TEXT NOT NULL DEFAULT ''"],
  ['settings', 'default_gst', 'INTEGER NOT NULL DEFAULT 18'],
  ['staff', 'lock_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['settings', 'markup', 'INTEGER NOT NULL DEFAULT 25'],
  ['settings', 'cover_days', 'INTEGER NOT NULL DEFAULT 30'],
  // WhatsApp (Pro): bill to the customer after each sale; daily closing summary to the owner at wa_daily_hour
  ['settings', 'wa_auto_bill', 'INTEGER NOT NULL DEFAULT 0'],
  ['settings', 'wa_owner_phone', "TEXT NOT NULL DEFAULT ''"],
  ['settings', 'wa_daily', 'INTEGER NOT NULL DEFAULT 0'],
  ['settings', 'wa_daily_hour', 'INTEGER NOT NULL DEFAULT 21'],
  // Pro khata: the part of a bill sold on credit, and the customer it is owed by
  ['sales', 'pay_credit', 'INTEGER NOT NULL DEFAULT 0'],
  ['sales', 'customer_id', "TEXT NOT NULL DEFAULT ''"],
];

/** Older databases have a returns table whose mode CHECK does not allow 'credit': rebuild it once, keeping every row. */
function migrateReturns(db: DatabaseSync) {
  const r = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'returns'`).get() as Row | undefined;
  if (!r || String(r.sql).includes("'credit'")) return;
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    const orphans = () => db.prepare('PRAGMA foreign_key_check(return_lines)').all().length;
    db.exec('BEGIN IMMEDIATE');
    try {
      const was = orphans();
      db.exec('DROP TABLE IF EXISTS returns_new');
      db.exec(RETURNS_TABLE('returns_new'));
      db.exec(`INSERT INTO returns_new (${RETURNS_COLS}) SELECT ${RETURNS_COLS} FROM returns`);
      const before = (db.prepare('SELECT COUNT(*) AS n FROM returns').get() as Row).n, after = (db.prepare('SELECT COUNT(*) AS n FROM returns_new').get() as Row).n;
      if (before !== after) throw new Error('returns migration lost rows');
      db.exec('DROP TABLE returns');
      db.exec('ALTER TABLE returns_new RENAME TO returns');
      db.exec('CREATE INDEX IF NOT EXISTS returns_day ON returns(day); CREATE INDEX IF NOT EXISTS returns_sale ON returns(sale_id);');
      if (orphans() > was) throw new Error('returns migration broke a reference');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  } finally { db.exec('PRAGMA foreign_keys = ON'); }
}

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
  db.exec('CREATE INDEX IF NOT EXISTS sales_customer ON sales(customer_id)');
  migrateReturns(db);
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

/* Change recording, used only where several server copies share one history (the Vercel demo):
   while on, every write that goes through run/one/all/tx is kept as [sql, params], so another copy
   can replay exactly the same change. Writes undone by a rollback are dropped from the record. */
export type Op = [sql: string, params: unknown[]];
export const recorder: { on: boolean; ops: Op[] } = { on: false, ops: [] };
const isWrite = (sql: string) => /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql);
const note = (sql: string, p: unknown[]) => { if (recorder.on && isWrite(sql)) recorder.ops.push([sql, p]); };

// transactions nest: the outermost is a real transaction, inner ones are savepoints
const depth = new WeakMap<object, number>();

/** Runs fn atomically. SQLite serialises writers, so stock checks inside fn cannot race another counter. */
export function tx<T>(db: DB, fn: () => T): T {
  const d = depth.get(db) || 0, mark = recorder.ops.length;
  db.exec(d ? `SAVEPOINT sp${d}` : 'BEGIN IMMEDIATE');
  depth.set(db, d + 1);
  try {
    const out = fn();
    db.exec(d ? `RELEASE sp${d}` : 'COMMIT');
    return out;
  } catch (e) {
    db.exec(d ? `ROLLBACK TO sp${d}; RELEASE sp${d}` : 'ROLLBACK');
    recorder.ops.length = mark;
    throw e;
  } finally {
    depth.set(db, d);
  }
}

/** An outer transaction held open across awaits, so a whole request can be undone. */
export function beginOuter(db: DB) { db.exec('BEGIN IMMEDIATE'); depth.set(db, 1); }
export function endOuter(db: DB, keep: boolean) { db.exec(keep ? 'COMMIT' : 'ROLLBACK'); depth.set(db, 0); }

export const all = (db: DB, sql: string, ...p: any[]) => { note(sql, p); return db.prepare(sql).all(...p) as Row[]; };
export const one = (db: DB, sql: string, ...p: any[]) => { note(sql, p); return db.prepare(sql).get(...p) as Row | undefined; };
export const run = (db: DB, sql: string, ...p: any[]) => { note(sql, p); return db.prepare(sql).run(...p); };

/** Replays recorded changes in one transaction, in the order they were made.
    Foreign keys were already checked on the copy that made the change; here they are off, because a row
    it relied on (a counter or session rebuilt from a signed cookie while just reading) may exist only there. */
export function replay(db: DB, ops: Op[]) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [sql, p] of ops) db.prepare(sql).all(...(p as any[]));
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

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
