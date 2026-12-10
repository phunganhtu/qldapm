'use strict';
/*
 * Lớp truy cập dữ liệu: SQLite chạy bằng sql.js (WebAssembly, không cần biên dịch native).
 * Toàn bộ DB nằm trong bộ nhớ và được ghi ra file data/dienmay.sqlite sau mỗi thao tác ghi.
 */
const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');

const DB_FILE = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'dienmay.sqlite');

const SCHEMA = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS seq (name TEXT PRIMARY KEY, n INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sku (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  cat TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price >= 0),
  has_serial INTEGER NOT NULL DEFAULT 1,
  need_install INTEGER NOT NULL DEFAULT 0,
  icon TEXT NOT NULL DEFAULT '📦',
  warranty_months INTEGER NOT NULL DEFAULT 12,
  stock_qty INTEGER NOT NULL DEFAULT 0,          -- chỉ dùng cho SKU không quản lý serial
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE'))
);
CREATE TABLE IF NOT EXISTS serial (
  sn TEXT PRIMARY KEY,
  sku_id INTEGER NOT NULL REFERENCES sku(id),
  wh TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('IN_STOCK','SOLD','QUARANTINE','RETURNED')),
  order_code TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS serial_hist (id INTEGER PRIMARY KEY AUTOINCREMENT, sn TEXT NOT NULL, t INTEGER NOT NULL, txt TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS voucher (
  code TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('AMT','PCT')),
  value INTEGER NOT NULL CHECK (value > 0),
  max_disc INTEGER NOT NULL DEFAULT 0,
  min_total INTEGER NOT NULL DEFAULT 0,
  limit_uses INTEGER NOT NULL DEFAULT 100,
  used INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  descr TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS orders (
  code TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  cust_name TEXT NOT NULL,
  cust_phone TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('PICKUP','DELIVERY')),
  zone TEXT, addr TEXT, slot TEXT,
  pay_method TEXT NOT NULL,
  voucher TEXT,
  gross INTEGER NOT NULL, disc INTEGER NOT NULL, fee INTEGER NOT NULL, total INTEGER NOT NULL,
  paid INTEGER NOT NULL DEFAULT 0,
  refunded INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  del_status TEXT NOT NULL DEFAULT 'NONE',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  done_at INTEGER
);
CREATE TABLE IF NOT EXISTS order_line (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL REFERENCES orders(code) ON DELETE CASCADE,
  sku_id INTEGER NOT NULL REFERENCES sku(id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  price INTEGER NOT NULL,
  serials TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS order_hist (id INTEGER PRIMARY KEY AUTOINCREMENT, order_code TEXT NOT NULL REFERENCES orders(code) ON DELETE CASCADE, t INTEGER NOT NULL, txt TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS payment (
  id TEXT PRIMARY KEY,
  order_code TEXT NOT NULL REFERENCES orders(code) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  t INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS refund (
  id TEXT PRIMARY KEY,
  order_code TEXT NOT NULL REFERENCES orders(code) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('REQUESTED','DONE','REJECTED')),
  t INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS job (
  id TEXT PRIMARY KEY,
  order_code TEXT NOT NULL REFERENCES orders(code) ON DELETE CASCADE,
  staff TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('WAITING','ASSIGNED','DELIVERING','DONE','FAILED')),
  note TEXT NOT NULL DEFAULT '',
  t INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS po (
  code TEXT PRIMARY KEY,
  supplier TEXT NOT NULL,
  wh TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('DRAFT','APPROVED','RECEIVED','CANCELLED')),
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  received_at INTEGER
);
CREATE TABLE IF NOT EXISTS po_line (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  po_code TEXT NOT NULL REFERENCES po(code) ON DELETE CASCADE,
  sku_id INTEGER NOT NULL REFERENCES sku(id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  cost INTEGER NOT NULL CHECK (cost >= 0)
);
CREATE TABLE IF NOT EXISTS aftersale (
  id TEXT PRIMARY KEY,
  sn TEXT NOT NULL REFERENCES serial(sn),
  order_code TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('RETURN','WARRANTY')),
  issue TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN','RECEIVED','INSPECTING','RESOLVED','REJECTED')),
  resolution TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, usr TEXT NOT NULL, act TEXT NOT NULL, obj TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '');
`;

let db;
let dirty = false;

/** Chuyển kết quả sql.js thành mảng object. */
function all(sql, params = []) {
  const st = db.prepare(sql);
  try {
    st.bind(params);
    const rows = [];
    while (st.step()) rows.push(st.getAsObject());
    return rows;
  } finally {
    st.free();
  }
}
function get(sql, params = []) {
  return all(sql, params)[0] || null;
}
function run(sql, params = []) {
  db.run(sql, params);
  dirty = true;
  return { changes: db.getRowsModified(), lastId: get('SELECT last_insert_rowid() AS id').id };
}

/** Chạy fn trong một transaction; lỗi ném ra thì rollback toàn bộ. */
function tx(fn) {
  db.run('BEGIN');
  try {
    const r = fn();
    db.run('COMMIT');
    dirty = true;
    return r;
  } catch (e) {
    db.run('ROLLBACK');
    throw e;
  }
}

/** Sinh mã có tiền tố, ví dụ DH0001, PO0001. */
function nextCode(prefix, width = 4) {
  const row = get('SELECT n FROM seq WHERE name = ?', [prefix]);
  const n = (row ? row.n : 0) + 1;
  run('INSERT INTO seq(name, n) VALUES(?, ?) ON CONFLICT(name) DO UPDATE SET n = excluded.n', [prefix, n]);
  return prefix + String(n).padStart(width, '0');
}

function persist() {
  if (!dirty || !db) return;
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  fs.writeFileSync(DB_FILE, Buffer.from(db.export()));
  dirty = false;
}

async function init({ reset = false } = {}) {
  const SQL = await initSqlJs();
  if (!reset && fs.existsSync(DB_FILE)) {
    db = new SQL.Database(fs.readFileSync(DB_FILE));
    db.run('PRAGMA foreign_keys = ON');
  } else {
    db = new SQL.Database();
    db.run(SCHEMA);
    require('./seed').seed({ all, get, run, tx, nextCode });
    dirty = true;
    persist();
  }
}

module.exports = { init, all, get, run, tx, nextCode, persist, DB_FILE };
