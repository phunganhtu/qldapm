'use strict';
/* Hằng số và quy tắc nghiệp vụ dùng chung, lấy theo prototype. */
const { all, get, run } = require('./db');

const WH = { W1: 'Kho Cầu Giấy', W2: 'Kho Hà Đông', W3: 'Kho cách ly / hàng trả về' };
const SELL_WH = ['W1', 'W2'];
const ZONES = ['Cầu Giấy', 'Đống Đa', 'Hà Đông'];
const FEE_SHIP = 150000;
const FEE_INSTALL = 200000;
const PAY_METHODS = ['CASH', 'TRANSFER', 'COD'];
const CATS = ['Tivi', 'Tủ lạnh', 'Điện thoại', 'Máy giặt', 'Gia dụng', 'Điều hòa'];

/** Lỗi nghiệp vụ: code ổn định để frontend dựa vào, msg để hiển thị. */
class AppError extends Error {
  constructor(status, code, msg, errors) {
    super(msg);
    this.status = status;
    this.code = code;
    this.errors = errors;
  }
}
const bad = (msg, errors) => new AppError(400, 'VALIDATION_ERROR', msg, errors);
const rule = (msg) => new AppError(400, 'BUSINESS_RULE_VIOLATION', msg);
const notFound = (what) => new AppError(404, 'NOT_FOUND', 'Không tìm thấy ' + what);
const conflict = (msg) => new AppError(409, 'CONFLICT', msg);

const normSerial = (s) => String(s || '').trim().toUpperCase().replace(/[\s\-_.]/g, '');
const fmt = (n) => Math.round(n).toLocaleString('vi-VN') + ' đ';

function audit(usr, act, obj, detail = '') {
  run('INSERT INTO audit(t, usr, act, obj, detail) VALUES(?,?,?,?,?)', [Date.now(), usr, act, String(obj), String(detail)]);
}
function orderHist(code, txt) {
  run('INSERT INTO order_hist(order_code, t, txt) VALUES(?,?,?)', [code, Date.now(), txt]);
}
function serialHist(sn, txt) {
  run('INSERT INTO serial_hist(sn, t, txt) VALUES(?,?,?)', [sn, Date.now(), txt]);
}

/* ---------- Tồn kho ---------- */
function onHand(sku) {
  if (!sku.has_serial) return sku.stock_qty;
  const ph = SELL_WH.map(() => '?').join(',');
  return get(`SELECT COUNT(*) c FROM serial WHERE sku_id = ? AND status = 'IN_STOCK' AND wh IN (${ph})`, [sku.id, ...SELL_WH]).c;
}
/** Số lượng đang được giữ cho các đơn chưa xuất kho. */
function reserved(skuId, exceptOrder = '') {
  return get(`SELECT COALESCE(SUM(l.qty),0) q FROM order_line l JOIN orders o ON o.code = l.order_code
              WHERE l.sku_id = ? AND o.status IN ('PENDING','CONFIRMED') AND o.code <> ?`, [skuId, exceptOrder]).q;
}
/** Tồn bán được = tồn thực tại kho bán - phần đang giữ cho đơn. */
function available(sku) {
  return onHand(sku) - reserved(sku.id);
}

/* ---------- Giá ---------- */
function checkVoucher(code, gross) {
  if (!code) return { disc: 0, v: null };
  const v = get('SELECT * FROM voucher WHERE code = ?', [code.toUpperCase()]);
  if (!v || !v.active) throw new AppError(400, 'VOUCHER_INVALID', 'Mã giảm giá không tồn tại hoặc đã tắt');
  if (gross < v.min_total) throw new AppError(400, 'VOUCHER_INVALID', 'Chưa đạt giá trị tối thiểu ' + fmt(v.min_total));
  if (v.used >= v.limit_uses) throw new AppError(400, 'VOUCHER_INVALID', 'Mã đã hết lượt dùng');
  const disc = v.type === 'AMT' ? Math.min(v.value, gross) : Math.min(v.max_disc || Infinity, Math.round((gross * v.value) / 100));
  return { disc, v };
}
function calcFee(lines, mode) {
  if (mode !== 'DELIVERY') return 0;
  const inst = lines.filter((l) => l.need_install).reduce((a, l) => a + l.qty, 0);
  return FEE_SHIP + inst * FEE_INSTALL;
}

/* ---------- Đơn hàng ---------- */
function loadOrder(code) {
  const o = get('SELECT * FROM orders WHERE code = ?', [code]);
  if (!o) throw notFound('đơn ' + code);
  return o;
}
function needsInstall(code) {
  return !!get('SELECT 1 x FROM order_line l JOIN sku s ON s.id = l.sku_id WHERE l.order_code = ? AND s.need_install = 1', [code]);
}
/** Đơn chỉ hoàn tất khi đã giao/nhận và đã thu đủ tiền. */
function checkDone(code) {
  const o = loadOrder(code);
  if (o.status !== 'IN_PROGRESS') return;
  const handed = ['DELIVERED', 'PICKED_UP'].includes(o.del_status);
  if (handed && o.paid >= o.total) {
    run("UPDATE orders SET status = 'DONE', done_at = ? WHERE code = ?", [Date.now(), code]);
    orderHist(code, 'Hoàn tất đơn - ghi nhận doanh thu');
  }
}

/** Hạn bảo hành tính từ ngày hoàn tất đơn (hoặc ngày tạo nếu chưa hoàn tất). */
function warrantyEnd(serialRow) {
  if (!serialRow.order_code) return null;
  const o = get('SELECT created_at, done_at FROM orders WHERE code = ?', [serialRow.order_code]);
  const s = get('SELECT warranty_months FROM sku WHERE id = ?', [serialRow.sku_id]);
  if (!o || !s) return null;
  const d = new Date(o.done_at || o.created_at);
  d.setMonth(d.getMonth() + s.warranty_months);
  return d.getTime();
}

/* ---------- Kiểm tra dữ liệu đầu vào ---------- */
function str(v, field, { required = true, max = 200 } = {}) {
  const s = v == null ? '' : String(v).trim();
  if (required && !s) throw bad('Thiếu ' + field, [{ field, message: 'Không được để trống' }]);
  if (s.length > max) throw bad(field + ' quá dài', [{ field, message: 'Tối đa ' + max + ' ký tự' }]);
  return s;
}
function int(v, field, { min = 0, max = 1e12 } = {}) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(field + ' không hợp lệ', [{ field, message: `Phải là số nguyên từ ${min} đến ${max}` }]);
  return n;
}
function oneOf(v, field, list) {
  if (!list.includes(v)) throw bad(field + ' không hợp lệ', [{ field, message: 'Chỉ nhận: ' + list.join(', ') }]);
  return v;
}

module.exports = {
  WH, SELL_WH, ZONES, FEE_SHIP, FEE_INSTALL, PAY_METHODS, CATS,
  AppError, bad, rule, notFound, conflict,
  normSerial, fmt, audit, orderHist, serialHist,
  onHand, reserved, available, checkVoucher, calcFee,
  loadOrder, needsInstall, checkDone, warrantyEnd,
  str, int, oneOf, all, get, run,
};
