'use strict';
/* Sản phẩm (SKU), Serial/kho, Voucher, tra cứu bảo hành. */
const express = require('express');
const { tx } = require('../db');
const D = require('../domain');
const { all, get, run, str, int, oneOf, notFound, conflict, rule } = D;

const r = express.Router();

/* ====================== SKU ====================== */
function skuView(s) {
  const onHand = D.onHand(s);
  const reserved = D.reserved(s.id);
  return { ...s, has_serial: !!s.has_serial, need_install: !!s.need_install, on_hand: onHand, reserved, available: onHand - reserved };
}
function loadSku(id) {
  const s = get('SELECT * FROM sku WHERE id = ?', [Number(id)]);
  if (!s) throw notFound('sản phẩm #' + id);
  return s;
}
function readSku(b) {
  return {
    code: str(b.code, 'code', { max: 40 }).toUpperCase(),
    name: str(b.name, 'name'),
    cat: str(b.cat, 'cat', { max: 60 }),
    price: int(b.price, 'price'),
    has_serial: b.has_serial ? 1 : 0,
    need_install: b.need_install ? 1 : 0,
    icon: str(b.icon || '📦', 'icon', { max: 8 }),
    warranty_months: int(b.warranty_months ?? 12, 'warranty_months', { max: 120 }),
    status: D.oneOf(b.status || 'ACTIVE', 'status', ['ACTIVE', 'INACTIVE']),
  };
}

r.get('/meta', (req, res) => res.ok({ wh: D.WH, sellWh: D.SELL_WH, zones: D.ZONES, cats: D.CATS, payMethods: D.PAY_METHODS, feeShip: D.FEE_SHIP, feeInstall: D.FEE_INSTALL }));

r.get('/skus', (req, res) => {
  const q = '%' + String(req.query.q || '').trim() + '%';
  const cat = String(req.query.cat || '');
  const rows = all(`SELECT * FROM sku WHERE (name LIKE ? OR code LIKE ?) AND (? = '' OR cat = ?)
                    AND (? = '' OR status = ?) ORDER BY id`,
    [q, q, cat, cat, req.query.status || '', req.query.status || '']);
  res.ok(rows.map(skuView));
});
r.get('/skus/:id', (req, res) => res.ok(skuView(loadSku(req.params.id))));

r.post('/skus', (req, res) => {
  const s = readSku(req.body || {});
  const stock = s.has_serial ? 0 : int(req.body.stock_qty ?? 0, 'stock_qty');
  if (get('SELECT 1 x FROM sku WHERE code = ?', [s.code])) throw conflict('Mã SKU ' + s.code + ' đã tồn tại');
  const { lastId } = run(`INSERT INTO sku(code,name,cat,price,has_serial,need_install,icon,warranty_months,stock_qty,status)
                          VALUES(?,?,?,?,?,?,?,?,?,?)`,
    [s.code, s.name, s.cat, s.price, s.has_serial, s.need_install, s.icon, s.warranty_months, stock, s.status]);
  D.audit(req.user, 'sku.create', s.code, s.name);
  res.ok(skuView(loadSku(lastId)), 'Đã thêm sản phẩm ' + s.code, 201);
});

r.put('/skus/:id', (req, res) => {
  const old = loadSku(req.params.id);
  const s = readSku(req.body || {});
  if (get('SELECT 1 x FROM sku WHERE code = ? AND id <> ?', [s.code, old.id])) throw conflict('Mã SKU ' + s.code + ' đã tồn tại');
  const serialCount = get('SELECT COUNT(*) c FROM serial WHERE sku_id = ?', [old.id]).c;
  if (old.has_serial && !s.has_serial && serialCount > 0) throw rule('SKU đã có ' + serialCount + ' serial, không thể tắt quản lý serial');
  const stock = s.has_serial ? 0 : int(req.body.stock_qty ?? old.stock_qty, 'stock_qty');
  run(`UPDATE sku SET code=?,name=?,cat=?,price=?,has_serial=?,need_install=?,icon=?,warranty_months=?,stock_qty=?,status=? WHERE id=?`,
    [s.code, s.name, s.cat, s.price, s.has_serial, s.need_install, s.icon, s.warranty_months, stock, s.status, old.id]);
  const changes = old.price !== s.price ? `giá ${D.fmt(old.price)} → ${D.fmt(s.price)}` : '';
  D.audit(req.user, 'sku.update', s.code, changes);
  res.ok(skuView(loadSku(old.id)), 'Đã cập nhật ' + s.code);
});

/* Xóa: nếu SKU đã có serial / đơn / PO thì chỉ ngừng kinh doanh (xóa mềm). */
r.delete('/skus/:id', (req, res) => {
  const s = loadSku(req.params.id);
  const used = get(`SELECT (SELECT COUNT(*) FROM serial WHERE sku_id=?) + (SELECT COUNT(*) FROM order_line WHERE sku_id=?)
                    + (SELECT COUNT(*) FROM po_line WHERE sku_id=?) c`, [s.id, s.id, s.id]).c;
  if (used > 0) {
    run("UPDATE sku SET status='INACTIVE' WHERE id=?", [s.id]);
    D.audit(req.user, 'sku.deactivate', s.code);
    return res.ok(null, s.code + ' đã có dữ liệu liên quan nên chỉ chuyển sang ngừng kinh doanh');
  }
  run('DELETE FROM sku WHERE id=?', [s.id]);
  D.audit(req.user, 'sku.delete', s.code);
  res.ok(null, 'Đã xóa ' + s.code);
});

/* ====================== SERIAL ====================== */
const SERIAL_STATUS = ['IN_STOCK', 'QUARANTINE', 'RETURNED'];

r.get('/serials', (req, res) => {
  const q = '%' + D.normSerial(req.query.q || '') + '%';
  const rows = all(`SELECT s.*, k.code sku_code, k.name sku_name FROM serial s JOIN sku k ON k.id = s.sku_id
                    WHERE s.sn LIKE ? AND (? = '' OR s.sku_id = ?) AND (? = '' OR s.status = ?) AND (? = '' OR s.wh = ?)
                    ORDER BY k.id, s.sn`,
    [q, req.query.sku || '', Number(req.query.sku || 0), req.query.status || '', req.query.status || '', req.query.wh || '', req.query.wh || '']);
  res.ok(rows);
});

/* Thêm một hoặc nhiều serial. Một mã lỗi thì từ chối cả lô. */
r.post('/serials', (req, res) => {
  const b = req.body || {};
  const sku = loadSku(b.sku_id);
  if (!sku.has_serial) throw rule(sku.code + ' không quản lý theo serial, hãy sửa số tồn ở màn Sản phẩm');
  const wh = oneOf(b.wh, 'wh', Object.keys(D.WH));
  const status = oneOf(b.status || 'IN_STOCK', 'status', SERIAL_STATUS);
  const raw = Array.isArray(b.serials) ? b.serials : String(b.serials || '').split(/[\n,;]+/);
  const list = raw.map(D.normSerial).filter(Boolean);
  if (!list.length) throw D.bad('Chưa nhập serial nào', [{ field: 'serials', message: 'Nhập ít nhất 1 serial' }]);
  const errors = [];
  const seen = new Set();
  list.forEach((sn, i) => {
    if (sn.length < 4) errors.push({ field: `serials[${i}]`, message: sn + ': quá ngắn' });
    else if (seen.has(sn)) errors.push({ field: `serials[${i}]`, message: sn + ': bị nhập trùng trong lô' });
    else if (get('SELECT 1 x FROM serial WHERE sn = ?', [sn])) errors.push({ field: `serials[${i}]`, message: sn + ': đã tồn tại' });
    seen.add(sn);
  });
  if (errors.length) throw new D.AppError(409, 'DUPLICATE_SERIAL', 'Lô có ' + errors.length + ' serial lỗi, không nhập serial nào', errors);
  tx(() => list.forEach((sn) => {
    run('INSERT INTO serial(sn,sku_id,wh,status,created_at) VALUES(?,?,?,?,?)', [sn, sku.id, wh, status, Date.now()]);
    D.serialHist(sn, 'Nhập thủ công vào ' + D.WH[wh]);
  }));
  D.audit(req.user, 'serial.create', sku.code, list.join(', '));
  res.ok(list, 'Đã thêm ' + list.length + ' serial cho ' + sku.code, 201);
});

r.put('/serials/:sn', (req, res) => {
  const sr = get('SELECT * FROM serial WHERE sn = ?', [req.params.sn]);
  if (!sr) throw notFound('serial ' + req.params.sn);
  if (sr.status === 'SOLD') throw rule('Serial đã bán, chỉ thay đổi qua quy trình hậu mãi');
  const wh = oneOf(req.body.wh, 'wh', Object.keys(D.WH));
  const status = oneOf(req.body.status, 'status', SERIAL_STATUS);
  run('UPDATE serial SET wh=?, status=? WHERE sn=?', [wh, status, sr.sn]);
  D.serialHist(sr.sn, `Cập nhật: ${D.WH[wh]}, ${status}`);
  D.audit(req.user, 'serial.update', sr.sn, `${sr.wh}/${sr.status} → ${wh}/${status}`);
  res.ok(get('SELECT * FROM serial WHERE sn=?', [sr.sn]), 'Đã cập nhật serial ' + sr.sn);
});

r.delete('/serials/:sn', (req, res) => {
  const sr = get('SELECT * FROM serial WHERE sn = ?', [req.params.sn]);
  if (!sr) throw notFound('serial ' + req.params.sn);
  if (sr.status === 'SOLD' || sr.order_code) throw rule('Serial đã gắn với đơn ' + sr.order_code + ', không thể xóa');
  if (get('SELECT 1 x FROM aftersale WHERE sn = ?', [sr.sn])) throw rule('Serial có phiếu hậu mãi, không thể xóa');
  tx(() => {
    run('DELETE FROM serial_hist WHERE sn=?', [sr.sn]);
    run('DELETE FROM serial WHERE sn=?', [sr.sn]);
  });
  D.audit(req.user, 'serial.delete', sr.sn);
  res.ok(null, 'Đã xóa serial ' + sr.sn);
});

/* Tra cứu bảo hành theo serial (giả lập quét QR). */
r.get('/warranty/:sn', (req, res) => {
  const sn = D.normSerial(req.params.sn);
  const sr = get('SELECT s.*, k.name sku_name, k.code sku_code, k.warranty_months FROM serial s JOIN sku k ON k.id=s.sku_id WHERE s.sn=?', [sn]);
  if (!sr) throw notFound('serial ' + sn);
  const end = D.warrantyEnd(sr);
  res.ok({
    ...sr,
    warranty_end: end,
    in_warranty: end ? end > Date.now() : false,
    hist: all('SELECT t, txt FROM serial_hist WHERE sn=? ORDER BY t, id', [sn]),
    cases: all('SELECT id, kind, status, issue, created_at FROM aftersale WHERE sn=? ORDER BY created_at DESC', [sn]),
  });
});

/* ====================== VOUCHER ====================== */
function readVoucher(b) {
  const type = oneOf(b.type, 'type', ['AMT', 'PCT']);
  return {
    type,
    value: int(b.value, 'value', { min: 1, max: type === 'PCT' ? 100 : 1e10 }),
    max_disc: int(b.max_disc ?? 0, 'max_disc'),
    min_total: int(b.min_total ?? 0, 'min_total'),
    limit_uses: int(b.limit_uses ?? 100, 'limit_uses', { min: 1 }),
    active: b.active === false || b.active === 0 ? 0 : 1,
    descr: str(b.descr, 'descr', { required: false }),
  };
}
r.get('/vouchers', (req, res) => res.ok(all('SELECT * FROM voucher ORDER BY code')));
r.post('/vouchers', (req, res) => {
  const code = str(req.body.code, 'code', { max: 30 }).toUpperCase();
  if (!/^[A-Z0-9]+$/.test(code)) throw D.bad('Mã voucher chỉ gồm chữ và số', [{ field: 'code', message: 'Chỉ A-Z, 0-9' }]);
  if (get('SELECT 1 x FROM voucher WHERE code=?', [code])) throw conflict('Voucher ' + code + ' đã tồn tại');
  const v = readVoucher(req.body);
  run('INSERT INTO voucher(code,type,value,max_disc,min_total,limit_uses,active,descr) VALUES(?,?,?,?,?,?,?,?)',
    [code, v.type, v.value, v.max_disc, v.min_total, v.limit_uses, v.active, v.descr]);
  D.audit(req.user, 'voucher.create', code);
  res.ok(get('SELECT * FROM voucher WHERE code=?', [code]), 'Đã thêm voucher ' + code, 201);
});
r.put('/vouchers/:code', (req, res) => {
  const old = get('SELECT * FROM voucher WHERE code=?', [req.params.code]);
  if (!old) throw notFound('voucher ' + req.params.code);
  const v = readVoucher(req.body);
  if (v.limit_uses < old.used) throw rule('Số lượt tối đa không được nhỏ hơn số lượt đã dùng (' + old.used + ')');
  run('UPDATE voucher SET type=?,value=?,max_disc=?,min_total=?,limit_uses=?,active=?,descr=? WHERE code=?',
    [v.type, v.value, v.max_disc, v.min_total, v.limit_uses, v.active, v.descr, old.code]);
  D.audit(req.user, 'voucher.update', old.code);
  res.ok(get('SELECT * FROM voucher WHERE code=?', [old.code]), 'Đã cập nhật voucher ' + old.code);
});
r.delete('/vouchers/:code', (req, res) => {
  const v = get('SELECT * FROM voucher WHERE code=?', [req.params.code]);
  if (!v) throw notFound('voucher ' + req.params.code);
  if (get('SELECT 1 x FROM orders WHERE voucher=?', [v.code])) {
    run('UPDATE voucher SET active=0 WHERE code=?', [v.code]);
    D.audit(req.user, 'voucher.deactivate', v.code);
    return res.ok(null, 'Voucher đã được dùng trong đơn nên chỉ tắt, không xóa');
  }
  run('DELETE FROM voucher WHERE code=?', [v.code]);
  D.audit(req.user, 'voucher.delete', v.code);
  res.ok(null, 'Đã xóa voucher ' + v.code);
});

module.exports = r;
