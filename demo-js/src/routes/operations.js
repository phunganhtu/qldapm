'use strict';
/* Giao & lắp, Mua hàng (PO), Hậu mãi, Báo cáo, Nhật ký. */
const express = require('express');
const { tx, nextCode } = require('../db');
const D = require('../domain');
const { all, get, run, str, int, oneOf, rule, notFound } = D;

const r = express.Router();

/* ====================== GIAO & LẮP ====================== */
const JOB_FLOW = {
  WAITING: ['ASSIGNED'],
  ASSIGNED: ['DELIVERING', 'WAITING'],
  DELIVERING: ['DONE', 'FAILED'],
  FAILED: ['ASSIGNED'],
  DONE: [],
};
r.get('/jobs', (req, res) => {
  res.ok(all(`SELECT j.*, o.cust_name, o.cust_phone, o.addr, o.zone, o.slot, o.total, o.paid, o.pay_method
              FROM job j JOIN orders o ON o.code=j.order_code
              WHERE (? = '' OR j.status = ?) ORDER BY j.t DESC`, [req.query.status || '', req.query.status || '']));
});
r.put('/jobs/:id', (req, res) => {
  const j = get('SELECT * FROM job WHERE id=?', [req.params.id]);
  if (!j) throw notFound('công việc ' + req.params.id);
  const b = req.body || {};
  const status = oneOf(b.status || j.status, 'status', Object.keys(JOB_FLOW));
  const staff = str(b.staff ?? j.staff, 'staff', { required: false, max: 60 });
  const note = str(b.note ?? j.note, 'note', { required: false, max: 300 });
  if (status !== j.status && !JOB_FLOW[j.status].includes(status)) {
    throw rule(`Không chuyển được từ ${j.status} sang ${status}`);
  }
  if (status === 'ASSIGNED' && !staff) throw D.bad('Cần chọn nhân viên giao lắp', [{ field: 'staff', message: 'Không được để trống' }]);
  const o = D.loadOrder(j.order_code);
  if (status === 'DONE' && o.pay_method === 'COD' && o.paid < o.total) {
    throw new D.AppError(400, 'PAYMENT_MISMATCH', 'Đơn COD còn ' + D.fmt(o.total - o.paid) + ' chưa thu. Ghi nhận thu tiền trước khi hoàn tất giao.');
  }
  tx(() => {
    run('UPDATE job SET status=?, staff=?, note=? WHERE id=?', [status, staff, note, j.id]);
    const del = { WAITING: 'WAITING', ASSIGNED: 'ASSIGNED', DELIVERING: 'DELIVERING', DONE: 'DELIVERED', FAILED: 'FAILED' }[status];
    run('UPDATE orders SET del_status=? WHERE code=?', [del, j.order_code]);
    if (status !== j.status) D.orderHist(j.order_code, `Giao lắp: ${j.status} → ${status}${staff ? ' (' + staff + ')' : ''}${note ? ' - ' + note : ''}`);
    if (status === 'DONE') D.checkDone(j.order_code);
  });
  D.audit(req.user, 'job.update', j.id, status);
  res.ok(get('SELECT * FROM job WHERE id=?', [j.id]), 'Đã cập nhật ' + j.id);
});

/* ====================== MUA HÀNG (PO) ====================== */
function poFull(code) {
  const p = get('SELECT * FROM po WHERE code=?', [code]);
  if (!p) throw notFound('PO ' + code);
  p.lines = all(`SELECT l.*, k.code sku_code, k.name sku_name, k.has_serial FROM po_line l JOIN sku k ON k.id=l.sku_id WHERE l.po_code=? ORDER BY l.id`, [code]);
  p.total = p.lines.reduce((a, l) => a + l.qty * l.cost, 0);
  return p;
}
function readPo(b) {
  const p = {
    supplier: str(b.supplier, 'supplier', { max: 100 }),
    wh: oneOf(b.wh, 'wh', D.SELL_WH),
    note: str(b.note, 'note', { required: false, max: 300 }),
  };
  if (!Array.isArray(b.lines) || !b.lines.length) throw D.bad('PO cần ít nhất 1 dòng', [{ field: 'lines', message: 'Trống' }]);
  p.lines = b.lines.map((l, i) => {
    const sku = get('SELECT id, status FROM sku WHERE id=?', [int(l.sku_id, `lines[${i}].sku_id`, { min: 1 })]);
    if (!sku) throw notFound('sản phẩm #' + l.sku_id);
    return { sku_id: sku.id, qty: int(l.qty, `lines[${i}].qty`, { min: 1, max: 1000 }), cost: int(l.cost, `lines[${i}].cost`) };
  });
  return p;
}
r.get('/pos', (req, res) => res.ok(all('SELECT code FROM po ORDER BY created_at DESC').map((x) => poFull(x.code))));
r.get('/pos/:code', (req, res) => res.ok(poFull(req.params.code)));
r.post('/pos', (req, res) => {
  const p = readPo(req.body || {});
  const code = tx(() => {
    const code = nextCode('PO');
    run("INSERT INTO po(code,supplier,wh,status,note,created_at) VALUES(?,?,?,'DRAFT',?,?)", [code, p.supplier, p.wh, p.note, Date.now()]);
    p.lines.forEach((l) => run('INSERT INTO po_line(po_code,sku_id,qty,cost) VALUES(?,?,?,?)', [code, l.sku_id, l.qty, l.cost]));
    return code;
  });
  D.audit(req.user, 'po.create', code, p.supplier);
  res.ok(poFull(code), 'Đã tạo ' + code, 201);
});
r.put('/pos/:code', (req, res) => {
  const old = poFull(req.params.code);
  if (old.status !== 'DRAFT') throw rule('Chỉ sửa được PO nháp');
  const p = readPo(req.body || {});
  tx(() => {
    run('UPDATE po SET supplier=?, wh=?, note=? WHERE code=?', [p.supplier, p.wh, p.note, old.code]);
    run('DELETE FROM po_line WHERE po_code=?', [old.code]);
    p.lines.forEach((l) => run('INSERT INTO po_line(po_code,sku_id,qty,cost) VALUES(?,?,?,?)', [old.code, l.sku_id, l.qty, l.cost]));
  });
  D.audit(req.user, 'po.update', old.code);
  res.ok(poFull(old.code), 'Đã cập nhật ' + old.code);
});
r.post('/pos/:code/approve', (req, res) => {
  const p = poFull(req.params.code);
  if (p.status !== 'DRAFT') throw rule('Chỉ duyệt được PO nháp');
  run("UPDATE po SET status='APPROVED' WHERE code=?", [p.code]);
  D.audit(req.user, 'po.approve', p.code);
  res.ok(poFull(p.code), 'Đã duyệt ' + p.code);
});
r.post('/pos/:code/cancel', (req, res) => {
  const p = poFull(req.params.code);
  if (!['DRAFT', 'APPROVED'].includes(p.status)) throw rule('PO đã nhận hàng hoặc đã hủy');
  run("UPDATE po SET status='CANCELLED' WHERE code=?", [p.code]);
  D.audit(req.user, 'po.cancel', p.code);
  res.ok(poFull(p.code), 'Đã hủy ' + p.code);
});
/* Nhận hàng: SKU có serial thì nhận danh sách serial (bỏ trống sẽ tự sinh), SKU không serial thì tăng tồn. */
r.post('/pos/:code/receive', (req, res) => {
  const p = poFull(req.params.code);
  if (p.status !== 'APPROVED') throw rule('Chỉ nhận hàng cho PO đã duyệt');
  const given = (req.body && req.body.serials) || {};
  const plan = [];
  const seen = new Set();
  for (const l of p.lines) {
    if (!l.has_serial) continue;
    let list = String(given[l.id] || '').split(/[\n,;]+/).map(D.normSerial).filter(Boolean);
    if (!list.length) {
      const base = l.sku_code.replace(/[^A-Z0-9]/g, '').slice(0, 6) + p.code.slice(2);
      list = Array.from({ length: l.qty }, (_, i) => base + String(i + 1).padStart(3, '0'));
    }
    if (list.length !== l.qty) throw D.bad(`Dòng ${l.sku_code} cần ${l.qty} serial, đã nhập ${list.length}`, [{ field: `serials.${l.id}`, message: 'Sai số lượng' }]);
    for (const sn of list) {
      if (seen.has(sn) || get('SELECT 1 x FROM serial WHERE sn=?', [sn])) throw new D.AppError(409, 'DUPLICATE_SERIAL', 'Serial ' + sn + ' đã tồn tại hoặc bị nhập trùng');
      seen.add(sn);
    }
    plan.push([l, list]);
  }
  tx(() => {
    p.lines.filter((l) => !l.has_serial).forEach((l) => run('UPDATE sku SET stock_qty = stock_qty + ? WHERE id=?', [l.qty, l.sku_id]));
    plan.forEach(([l, list]) => list.forEach((sn) => {
      run("INSERT INTO serial(sn,sku_id,wh,status,created_at) VALUES(?,?,?,'IN_STOCK',?)", [sn, l.sku_id, p.wh, Date.now()]);
      D.serialHist(sn, `Nhập kho ${D.WH[p.wh]} theo ${p.code}`);
    }));
    run("UPDATE po SET status='RECEIVED', received_at=? WHERE code=?", [Date.now(), p.code]);
  });
  D.audit(req.user, 'po.receive', p.code, [...seen].join(', '));
  res.ok(poFull(p.code), 'Đã nhận hàng ' + p.code + (seen.size ? ` (${seen.size} serial)` : ''));
});
r.delete('/pos/:code', (req, res) => {
  const p = poFull(req.params.code);
  if (!['DRAFT', 'CANCELLED'].includes(p.status)) throw rule('Chỉ xóa được PO nháp hoặc đã hủy');
  run('DELETE FROM po WHERE code=?', [p.code]);
  D.audit(req.user, 'po.delete', p.code);
  res.ok(null, 'Đã xóa ' + p.code);
});

/* ====================== HẬU MÃI ====================== */
const CASE_FLOW = {
  OPEN: ['RECEIVED', 'REJECTED'],
  RECEIVED: ['INSPECTING'],
  INSPECTING: ['RESOLVED', 'REJECTED'],
  RESOLVED: [],
  REJECTED: [],
};
const RETURN_DAYS = 15;
r.get('/cases', (req, res) => {
  res.ok(all(`SELECT c.*, k.name sku_name, o.cust_name FROM aftersale c JOIN serial s ON s.sn=c.sn JOIN sku k ON k.id=s.sku_id
              LEFT JOIN orders o ON o.code=c.order_code WHERE (? = '' OR c.status = ?) ORDER BY c.created_at DESC`,
    [req.query.status || '', req.query.status || '']));
});
r.post('/cases', (req, res) => {
  const b = req.body || {};
  const sn = D.normSerial(str(b.sn, 'sn'));
  const sr = get('SELECT * FROM serial WHERE sn=?', [sn]);
  if (!sr) throw notFound('serial ' + sn);
  if (sr.status !== 'SOLD' || !sr.order_code) throw rule('Serial ' + sn + ' chưa được bán, không lập phiếu hậu mãi');
  const kind = oneOf(b.kind, 'kind', ['RETURN', 'WARRANTY']);
  const o = D.loadOrder(sr.order_code);
  if (kind === 'RETURN') {
    const days = (Date.now() - (o.done_at || o.created_at)) / 864e5;
    if (days > RETURN_DAYS) throw rule(`Đã quá ${RETURN_DAYS} ngày đổi trả (${Math.floor(days)} ngày), chỉ có thể bảo hành`);
  } else {
    const end = D.warrantyEnd(sr);
    if (!end || end < Date.now()) throw rule('Thiết bị đã hết hạn bảo hành');
  }
  if (get("SELECT 1 x FROM aftersale WHERE sn=? AND status NOT IN ('RESOLVED','REJECTED')", [sn])) throw D.conflict('Serial đang có phiếu hậu mãi chưa đóng');
  const id = nextCode('HM');
  run("INSERT INTO aftersale(id,sn,order_code,kind,issue,status,created_at) VALUES(?,?,?,?,?,'OPEN',?)",
    [id, sn, sr.order_code, kind, str(b.issue, 'issue', { max: 500 }), Date.now()]);
  D.serialHist(sn, `Lập phiếu ${kind === 'RETURN' ? 'đổi trả' : 'bảo hành'} ${id}`);
  D.audit(req.user, 'case.create', id, sn);
  res.ok(get('SELECT * FROM aftersale WHERE id=?', [id]), 'Đã lập phiếu ' + id, 201);
});
/* Cập nhật trạng thái / mô tả. Đổi trả được chấp nhận: serial về kho cách ly và lập đề nghị hoàn tiền. */
r.put('/cases/:id', (req, res) => {
  const c = get('SELECT * FROM aftersale WHERE id=?', [req.params.id]);
  if (!c) throw notFound('phiếu ' + req.params.id);
  const b = req.body || {};
  const status = oneOf(b.status || c.status, 'status', Object.keys(CASE_FLOW));
  if (status !== c.status && !CASE_FLOW[c.status].includes(status)) throw rule(`Không chuyển được từ ${c.status} sang ${status}`);
  const issue = str(b.issue ?? c.issue, 'issue', { max: 500 });
  const resolution = str(b.resolution ?? c.resolution, 'resolution', { required: status === 'RESOLVED' || status === 'REJECTED', max: 500 });
  let extra = '';
  tx(() => {
    run('UPDATE aftersale SET status=?, issue=?, resolution=? WHERE id=?', [status, issue, resolution, c.id]);
    if (status !== c.status) D.serialHist(c.sn, `Phiếu ${c.id}: ${c.status} → ${status}${resolution ? ' - ' + resolution : ''}`);
    if (status === 'RESOLVED' && c.status !== 'RESOLVED' && c.kind === 'RETURN') {
      const line = get("SELECT * FROM order_line WHERE order_code=? AND (',' || serials || ',') LIKE ?", [c.order_code, '%,' + c.sn + ',%']);
      const o = D.loadOrder(c.order_code);
      const unit = line ? Math.round(line.price - (o.disc * line.price) / (o.gross || 1)) : 0;
      run("UPDATE serial SET status='RETURNED', wh='W3' WHERE sn=?", [c.sn]);
      D.serialHist(c.sn, 'Khách trả hàng - về kho cách ly');
      const room = o.paid - o.refunded;
      const amt = Math.min(unit, room);
      if (amt > 0) {
        const rid = nextCode('HT');
        run("INSERT INTO refund(id,order_code,amount,reason,status,t) VALUES(?,?,?,?,'REQUESTED',?)", [rid, o.code, amt, 'Trả hàng ' + c.sn + ' (' + c.id + ')', Date.now()]);
        D.orderHist(o.code, `Trả hàng ${c.sn}, đề nghị hoàn ${D.fmt(amt)} (${rid})`);
        extra = ' - đã lập đề nghị hoàn ' + D.fmt(amt);
      }
    }
  });
  D.audit(req.user, 'case.update', c.id, status);
  res.ok(get('SELECT * FROM aftersale WHERE id=?', [c.id]), 'Đã cập nhật ' + c.id + extra);
});
r.delete('/cases/:id', (req, res) => {
  const c = get('SELECT * FROM aftersale WHERE id=?', [req.params.id]);
  if (!c) throw notFound('phiếu ' + req.params.id);
  if (c.status !== 'OPEN') throw rule('Chỉ xóa được phiếu mới mở');
  run('DELETE FROM aftersale WHERE id=?', [c.id]);
  D.audit(req.user, 'case.delete', c.id);
  res.ok(null, 'Đã xóa phiếu ' + c.id);
});

/* ====================== BÁO CÁO & NHẬT KÝ ====================== */
r.get('/reports', (req, res) => {
  const revenue = get("SELECT COALESCE(SUM(total - refunded),0) s, COUNT(*) c FROM orders WHERE status='DONE'");
  const byStatus = all('SELECT status, COUNT(*) c FROM orders GROUP BY status');
  const sold = all(`SELECT k.code, k.name, SUM(l.qty) qty, SUM(l.qty*l.price) amount FROM order_line l
                    JOIN orders o ON o.code=l.order_code JOIN sku k ON k.id=l.sku_id
                    WHERE o.status IN ('IN_PROGRESS','DONE') GROUP BY k.id ORDER BY qty DESC`);
  const stock = all('SELECT * FROM sku ORDER BY id').map((s) => ({
    code: s.code, name: s.name, on_hand: D.onHand(s), reserved: D.reserved(s.id),
    quarantine: s.has_serial ? get("SELECT COUNT(*) c FROM serial WHERE sku_id=? AND status IN ('QUARANTINE','RETURNED')", [s.id]).c : 0,
  }));
  res.ok({
    revenue: revenue.s,
    done_orders: revenue.c,
    collected: get('SELECT COALESCE(SUM(amount),0) s FROM payment').s,
    refunded: get("SELECT COALESCE(SUM(amount),0) s FROM refund WHERE status='DONE'").s,
    pending_refund: get("SELECT COALESCE(SUM(amount),0) s FROM refund WHERE status='REQUESTED'").s,
    open_cases: get("SELECT COUNT(*) c FROM aftersale WHERE status NOT IN ('RESOLVED','REJECTED')").c,
    by_status: byStatus, sold, stock,
  });
});
r.get('/audit', (req, res) => {
  const limit = Math.min(500, Number(req.query.limit) || 200);
  res.ok(all('SELECT * FROM audit ORDER BY id DESC LIMIT ?', [limit]));
});

module.exports = r;
