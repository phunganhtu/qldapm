'use strict';
/* Đơn hàng (tạo từ POS), xác nhận, hủy, xuất kho, thu tiền, hoàn tiền. */
const express = require('express');
const { tx, nextCode } = require('../db');
const D = require('../domain');
const { all, get, run, str, int, oneOf, rule, notFound } = D;

const r = express.Router();
const OPEN = ['PENDING', 'CONFIRMED'];

function orderFull(code) {
  const o = D.loadOrder(code);
  o.lines = all(`SELECT l.*, k.code sku_code, k.name sku_name, k.icon, k.has_serial, k.need_install
                 FROM order_line l JOIN sku k ON k.id = l.sku_id WHERE l.order_code = ? ORDER BY l.id`, [code])
    .map((l) => ({ ...l, serials: l.serials ? l.serials.split(',') : [] }));
  o.hist = all('SELECT t, txt FROM order_hist WHERE order_code = ? ORDER BY t, id', [code]);
  o.payments = all('SELECT * FROM payment WHERE order_code = ? ORDER BY t', [code]);
  o.refunds = all('SELECT * FROM refund WHERE order_code = ? ORDER BY t', [code]);
  o.job = get('SELECT * FROM job WHERE order_code = ?', [code]);
  o.due = Math.max(0, o.total - o.paid);
  return o;
}

/** Đọc và kiểm tra giỏ hàng; tính tiền. exceptOrder: bỏ qua phần giữ hàng của chính đơn đang sửa. */
function priceCart(b, exceptOrder = '') {
  if (!Array.isArray(b.lines) || !b.lines.length) throw D.bad('Giỏ hàng trống', [{ field: 'lines', message: 'Cần ít nhất 1 sản phẩm' }]);
  const merged = new Map();
  b.lines.forEach((l, i) => {
    const id = int(l.sku_id, `lines[${i}].sku_id`, { min: 1 });
    merged.set(id, (merged.get(id) || 0) + int(l.qty, `lines[${i}].qty`, { min: 1, max: 100 }));
  });
  const lines = [];
  for (const [id, qty] of merged) {
    const s = get('SELECT * FROM sku WHERE id = ?', [id]);
    if (!s) throw notFound('sản phẩm #' + id);
    if (s.status !== 'ACTIVE') throw rule(s.name + ' đã ngừng kinh doanh');
    const avail = D.onHand(s) - D.reserved(s.id, exceptOrder);
    if (avail < qty) throw new D.AppError(409, 'OUT_OF_STOCK', `"${s.name}" chỉ còn ${Math.max(0, avail)} có thể bán`);
    lines.push({ sku_id: s.id, qty, price: s.price, need_install: s.need_install });
  }
  const gross = lines.reduce((a, l) => a + l.price * l.qty, 0);
  const { disc, v } = D.checkVoucher(b.voucher, gross);
  const fee = D.calcFee(lines, b.mode);
  return { lines, gross, disc, fee, total: gross - disc + fee, voucher: v ? v.code : null };
}

function readCustomer(b) {
  const c = {
    cust_name: str(b.cust_name, 'cust_name', { max: 100 }),
    cust_phone: str(b.cust_phone, 'cust_phone', { max: 10 }),
    mode: oneOf(b.mode || 'PICKUP', 'mode', ['PICKUP', 'DELIVERY']),
    pay_method: oneOf(b.pay_method || 'CASH', 'pay_method', D.PAY_METHODS),
    note: str(b.note, 'note', { required: false, max: 500 }),
    zone: null, addr: null, slot: null,
  };
  if (!/^0\d{9}$/.test(c.cust_phone)) throw D.bad('Số điện thoại phải gồm 10 số, bắt đầu bằng 0', [{ field: 'cust_phone', message: 'Sai định dạng' }]);
  if (c.mode === 'DELIVERY') {
    c.zone = oneOf(b.zone, 'zone', D.ZONES);
    c.addr = str(b.addr, 'addr');
    c.slot = str(b.slot, 'slot', { max: 40 });
  }
  if (c.pay_method === 'COD' && c.mode !== 'DELIVERY') throw rule('COD chỉ áp dụng cho đơn giao hàng');
  return c;
}

/* ---------------- Danh sách & chi tiết ---------------- */
r.get('/orders', (req, res) => {
  const q = '%' + String(req.query.q || '').trim() + '%';
  const st = String(req.query.status || '');
  const rows = all(`SELECT code, channel, cust_name, cust_phone, mode, total, paid, refunded, status, del_status, created_at
                    FROM orders WHERE (code LIKE ? OR cust_name LIKE ? OR cust_phone LIKE ?) AND (? = '' OR status = ?)
                    ORDER BY created_at DESC`, [q, q, q, st, st]);
  res.ok(rows);
});
r.get('/orders/:code', (req, res) => res.ok(orderFull(req.params.code)));

/* ---------------- Tạo đơn ---------------- */
r.post('/orders', (req, res) => {
  const b = req.body || {};
  const c = readCustomer(b);
  const code = tx(() => {
    const p = priceCart(b);
    const code = nextCode('DH');
    run(`INSERT INTO orders(code,channel,cust_name,cust_phone,mode,zone,addr,slot,pay_method,voucher,gross,disc,fee,total,status,note,created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [code, b.channel === 'WEB' ? 'WEB' : 'POS', c.cust_name, c.cust_phone, c.mode, c.zone, c.addr, c.slot, c.pay_method,
        p.voucher, p.gross, p.disc, p.fee, p.total, 'PENDING', c.note, Date.now()]);
    p.lines.forEach((l) => run('INSERT INTO order_line(order_code,sku_id,qty,price) VALUES(?,?,?,?)', [code, l.sku_id, l.qty, l.price]));
    if (p.voucher) run('UPDATE voucher SET used = used + 1 WHERE code = ?', [p.voucher]);
    D.orderHist(code, `Tạo đơn, tổng ${D.fmt(p.total)}${p.disc ? ' (giảm ' + D.fmt(p.disc) + ')' : ''}, giữ hàng chờ xác nhận`);
    return code;
  });
  D.audit(req.user, 'order.create', code);
  res.ok(orderFull(code), 'Đã tạo đơn ' + code, 201);
});

/* ---------------- Sửa đơn ---------------- */
/* Đơn chờ xác nhận: sửa được cả giỏ hàng. Đơn đã xác nhận: chỉ sửa thông tin khách / giao hàng. */
r.put('/orders/:code', (req, res) => {
  const o = D.loadOrder(req.params.code);
  if (!OPEN.includes(o.status)) throw rule('Chỉ sửa được đơn chờ xác nhận hoặc đã xác nhận');
  const b = req.body || {};
  const c = readCustomer(b);
  tx(() => {
    if (o.status === 'PENDING' && Array.isArray(b.lines)) {
      const p = priceCart({ ...b, mode: c.mode }, o.code);
      if (o.voucher) run('UPDATE voucher SET used = MAX(0, used - 1) WHERE code = ?', [o.voucher]);
      if (p.voucher) run('UPDATE voucher SET used = used + 1 WHERE code = ?', [p.voucher]);
      run('DELETE FROM order_line WHERE order_code = ?', [o.code]);
      p.lines.forEach((l) => run('INSERT INTO order_line(order_code,sku_id,qty,price) VALUES(?,?,?,?)', [o.code, l.sku_id, l.qty, l.price]));
      run('UPDATE orders SET voucher=?, gross=?, disc=?, fee=?, total=? WHERE code=?', [p.voucher, p.gross, p.disc, p.fee, p.total, o.code]);
      if (o.paid > p.total) throw rule('Đơn đã thu ' + D.fmt(o.paid) + ', tổng mới không được nhỏ hơn số đã thu');
    } else if (c.mode !== o.mode) {
      throw rule('Đơn đã xác nhận, không đổi hình thức nhận hàng');
    }
    run('UPDATE orders SET cust_name=?, cust_phone=?, mode=?, zone=?, addr=?, slot=?, pay_method=?, note=? WHERE code=?',
      [c.cust_name, c.cust_phone, c.mode, c.zone, c.addr, c.slot, c.pay_method, c.note, o.code]);
    D.orderHist(o.code, 'Sửa thông tin đơn');
  });
  D.audit(req.user, 'order.update', o.code);
  res.ok(orderFull(o.code), 'Đã cập nhật đơn ' + o.code);
});

/* ---------------- Chuyển trạng thái ---------------- */
r.post('/orders/:code/confirm', (req, res) => {
  const o = D.loadOrder(req.params.code);
  if (o.status !== 'PENDING') throw rule('Chỉ xác nhận đơn đang chờ xác nhận');
  if (o.pay_method === 'TRANSFER' && o.paid < o.total) throw new D.AppError(400, 'PAYMENT_MISMATCH', 'Đơn chuyển khoản còn phải thu ' + D.fmt(o.total - o.paid) + ', chưa thể xác nhận');
  run("UPDATE orders SET status='CONFIRMED' WHERE code=?", [o.code]);
  D.orderHist(o.code, 'Xác nhận đơn');
  D.audit(req.user, 'order.confirm', o.code);
  res.ok(orderFull(o.code), 'Đã xác nhận ' + o.code);
});

r.post('/orders/:code/cancel', (req, res) => {
  const o = D.loadOrder(req.params.code);
  if (!OPEN.includes(o.status)) throw rule('Đơn đã xuất kho hoặc đã kết thúc, không hủy được (dùng quy trình đổi trả)');
  const reason = str(req.body && req.body.reason, 'reason', { required: false }) || 'Không ghi lý do';
  let refundMsg = '';
  tx(() => {
    run("UPDATE orders SET status='CANCELLED' WHERE code=?", [o.code]);
    if (o.voucher) run('UPDATE voucher SET used = MAX(0, used - 1) WHERE code = ?', [o.voucher]);
    const owe = o.paid - o.refunded - pendingRefund(o.code);
    if (owe > 0) {
      run('INSERT INTO refund(id,order_code,amount,reason,status,t) VALUES(?,?,?,?,?,?)', [nextCode('HT'), o.code, owe, 'Hủy đơn đã thu tiền', 'REQUESTED', Date.now()]);
      refundMsg = ' - đã lập đề nghị hoàn ' + D.fmt(owe);
    }
    D.orderHist(o.code, 'Hủy đơn: ' + reason + refundMsg);
  });
  D.audit(req.user, 'order.cancel', o.code, reason);
  res.ok(orderFull(o.code), 'Đã hủy ' + o.code + refundMsg);
});

r.delete('/orders/:code', (req, res) => {
  const o = D.loadOrder(req.params.code);
  if (o.status !== 'CANCELLED') throw rule('Chỉ xóa được đơn đã hủy');
  if (o.paid > o.refunded) throw rule('Đơn còn ' + D.fmt(o.paid - o.refunded) + ' chưa hoàn cho khách, chưa xóa được');
  run('DELETE FROM orders WHERE code=?', [o.code]);
  D.audit(req.user, 'order.delete', o.code);
  res.ok(null, 'Đã xóa đơn ' + o.code);
});

/* ---------------- Xuất kho ---------------- */
/* Gợi ý serial còn trong kho bán cho từng dòng của đơn. */
r.get('/orders/:code/suggest', (req, res) => {
  const o = orderFull(req.params.code);
  const ph = D.SELL_WH.map(() => '?').join(',');
  res.ok(o.lines.map((l) => ({
    line_id: l.id,
    serials: l.has_serial ? all(`SELECT sn, wh FROM serial WHERE sku_id=? AND status='IN_STOCK' AND wh IN (${ph}) ORDER BY created_at, sn`, [l.sku_id, ...D.SELL_WH]) : [],
  })));
});

r.post('/orders/:code/issue', (req, res) => {
  const o = orderFull(req.params.code);
  if (o.status !== 'CONFIRMED') throw rule('Chỉ xuất kho đơn đã xác nhận');
  const picks = (req.body && req.body.picks) || {};
  const used = new Set();
  const plan = [];
  for (const l of o.lines) {
    if (!l.has_serial) {
      const s = get('SELECT stock_qty FROM sku WHERE id=?', [l.sku_id]);
      if (s.stock_qty < l.qty) throw rule(`"${l.sku_name}" chỉ còn ${s.stock_qty} trong kho`);
      continue;
    }
    const arr = (picks[l.id] || []).map(D.normSerial).filter(Boolean);
    if (arr.length !== l.qty) throw D.bad(`Dòng "${l.sku_name}" cần đúng ${l.qty} serial (đã chọn ${arr.length})`, [{ field: `picks.${l.id}`, message: 'Sai số lượng serial' }]);
    for (const sn of arr) {
      if (used.has(sn)) throw rule('Serial ' + sn + ' bị chọn trùng');
      used.add(sn);
      const sr = get('SELECT * FROM serial WHERE sn=?', [sn]);
      if (!sr) throw notFound('serial ' + sn);
      if (sr.sku_id !== l.sku_id) throw rule('Serial ' + sn + ' thuộc sản phẩm khác');
      if (sr.status !== 'IN_STOCK' || !D.SELL_WH.includes(sr.wh)) throw rule(`Serial ${sn} đang ở trạng thái ${sr.status} (${sr.wh}), không xuất được`);
    }
    plan.push([l.id, arr]);
  }
  tx(() => {
    for (const l of o.lines) {
      if (!l.has_serial) run('UPDATE sku SET stock_qty = stock_qty - ? WHERE id=?', [l.qty, l.sku_id]);
    }
    for (const [lineId, arr] of plan) {
      run('UPDATE order_line SET serials=? WHERE id=?', [arr.join(','), lineId]);
      arr.forEach((sn) => {
        run("UPDATE serial SET status='SOLD', order_code=? WHERE sn=?", [o.code, sn]);
        D.serialHist(sn, 'Xuất bán theo đơn ' + o.code);
      });
    }
    if (o.mode === 'DELIVERY') {
      run("UPDATE orders SET status='IN_PROGRESS', del_status='WAITING' WHERE code=?", [o.code]);
      run("INSERT INTO job(id,order_code,status,t) VALUES(?,?,'WAITING',?)", [nextCode('GV'), o.code, Date.now()]);
    } else {
      run("UPDATE orders SET status='IN_PROGRESS', del_status='READY_PICKUP' WHERE code=?", [o.code]);
    }
    D.orderHist(o.code, 'Xuất kho' + (used.size ? ': ' + [...used].join(', ') : ''));
  });
  D.audit(req.user, 'order.issue', o.code, [...used].join(', '));
  res.ok(orderFull(o.code), 'Đã xuất kho đơn ' + o.code);
});

/* Khách nhận hàng tại quầy. */
r.post('/orders/:code/pickup', (req, res) => {
  const o = D.loadOrder(req.params.code);
  if (o.status !== 'IN_PROGRESS' || o.del_status !== 'READY_PICKUP') throw rule('Đơn chưa sẵn sàng để khách nhận tại quầy');
  if (o.paid < o.total) throw new D.AppError(400, 'PAYMENT_MISMATCH', 'Còn phải thu ' + D.fmt(o.total - o.paid) + ' trước khi giao hàng');
  tx(() => {
    run("UPDATE orders SET del_status='PICKED_UP' WHERE code=?", [o.code]);
    D.orderHist(o.code, 'Khách đã nhận hàng tại quầy');
    D.checkDone(o.code);
  });
  D.audit(req.user, 'order.pickup', o.code);
  res.ok(orderFull(o.code), 'Khách đã nhận hàng');
});

/* ====================== THU TIỀN ====================== */
r.get('/payments', (req, res) => {
  res.ok(all(`SELECT p.*, o.cust_name FROM payment p JOIN orders o ON o.code=p.order_code
              WHERE (? = '' OR p.order_code = ?) ORDER BY p.t DESC`, [req.query.order || '', req.query.order || '']));
});
r.post('/payments', (req, res) => {
  const b = req.body || {};
  const o = D.loadOrder(str(b.order_code, 'order_code'));
  if (!['PENDING', 'CONFIRMED', 'IN_PROGRESS'].includes(o.status)) throw rule('Đơn ' + o.status + ' không nhận thêm thanh toán');
  const amount = int(b.amount, 'amount', { min: 1 });
  const due = o.total - o.paid;
  if (amount > due) throw new D.AppError(400, 'PAYMENT_MISMATCH', 'Số tiền vượt số còn phải thu (' + D.fmt(due) + ')');
  const method = oneOf(b.method || 'CASH', 'method', D.PAY_METHODS);
  const id = tx(() => {
    const id = nextCode('TT');
    run('INSERT INTO payment(id,order_code,amount,method,note,t) VALUES(?,?,?,?,?,?)', [id, o.code, amount, method, str(b.note, 'note', { required: false }), Date.now()]);
    run('UPDATE orders SET paid = paid + ? WHERE code=?', [amount, o.code]);
    D.orderHist(o.code, `Thu ${D.fmt(amount)} (${method}, ${id})`);
    D.checkDone(o.code);
    return id;
  });
  D.audit(req.user, 'payment.create', id, o.code + ' ' + D.fmt(amount));
  res.ok(orderFull(o.code), 'Đã ghi nhận thu ' + D.fmt(amount), 201);
});
r.delete('/payments/:id', (req, res) => {
  const p = get('SELECT * FROM payment WHERE id=?', [req.params.id]);
  if (!p) throw notFound('phiếu thu ' + req.params.id);
  const o = D.loadOrder(p.order_code);
  if (o.status === 'DONE') throw rule('Đơn đã hoàn tất, không hủy phiếu thu được');
  if (o.paid - p.amount < o.refunded + pendingRefund(o.code)) throw rule('Phiếu thu đã được dùng để hoàn tiền, không hủy được');
  tx(() => {
    run('DELETE FROM payment WHERE id=?', [p.id]);
    run('UPDATE orders SET paid = paid - ? WHERE code=?', [p.amount, o.code]);
    D.orderHist(o.code, `Hủy phiếu thu ${p.id} (${D.fmt(p.amount)})`);
  });
  D.audit(req.user, 'payment.delete', p.id);
  res.ok(null, 'Đã hủy phiếu thu ' + p.id);
});

/* ====================== HOÀN TIỀN ====================== */
function pendingRefund(code) {
  return get("SELECT COALESCE(SUM(amount),0) s FROM refund WHERE order_code=? AND status='REQUESTED'", [code]).s;
}
r.get('/refunds', (req, res) => {
  res.ok(all(`SELECT f.*, o.cust_name FROM refund f JOIN orders o ON o.code=f.order_code ORDER BY f.t DESC`));
});
r.post('/refunds', (req, res) => {
  const b = req.body || {};
  const o = D.loadOrder(str(b.order_code, 'order_code'));
  const amount = int(b.amount, 'amount', { min: 1 });
  const room = o.paid - o.refunded - pendingRefund(o.code);
  if (amount > room) throw rule('Chỉ có thể hoàn tối đa ' + D.fmt(Math.max(0, room)) + ' (đã thu trừ đã hoàn và đang chờ hoàn)');
  const id = nextCode('HT');
  run("INSERT INTO refund(id,order_code,amount,reason,status,t) VALUES(?,?,?,?,'REQUESTED',?)", [id, o.code, amount, str(b.reason, 'reason'), Date.now()]);
  D.orderHist(o.code, `Đề nghị hoàn ${D.fmt(amount)} (${id})`);
  D.audit(req.user, 'refund.create', id, D.fmt(amount));
  res.ok(get('SELECT * FROM refund WHERE id=?', [id]), 'Đã lập đề nghị hoàn ' + id, 201);
});
/* Duyệt (DONE: đã chi tiền cho khách) hoặc từ chối. */
r.put('/refunds/:id', (req, res) => {
  const f = get('SELECT * FROM refund WHERE id=?', [req.params.id]);
  if (!f) throw notFound('đề nghị hoàn ' + req.params.id);
  if (f.status !== 'REQUESTED') throw rule('Đề nghị đã xử lý xong');
  const status = oneOf(req.body && req.body.status, 'status', ['DONE', 'REJECTED']);
  tx(() => {
    run('UPDATE refund SET status=? WHERE id=?', [status, f.id]);
    if (status === 'DONE') run('UPDATE orders SET refunded = refunded + ? WHERE code=?', [f.amount, f.order_code]);
    D.orderHist(f.order_code, (status === 'DONE' ? 'Đã hoàn ' : 'Từ chối hoàn ') + D.fmt(f.amount) + ' (' + f.id + ')');
  });
  D.audit(req.user, 'refund.' + status.toLowerCase(), f.id);
  res.ok(get('SELECT * FROM refund WHERE id=?', [f.id]), status === 'DONE' ? 'Đã hoàn tiền ' + f.id : 'Đã từ chối ' + f.id);
});
r.delete('/refunds/:id', (req, res) => {
  const f = get('SELECT * FROM refund WHERE id=?', [req.params.id]);
  if (!f) throw notFound('đề nghị hoàn ' + req.params.id);
  if (f.status !== 'REQUESTED') throw rule('Chỉ xóa được đề nghị chưa xử lý');
  run('DELETE FROM refund WHERE id=?', [f.id]);
  D.audit(req.user, 'refund.delete', f.id);
  res.ok(null, 'Đã xóa đề nghị ' + f.id);
});

module.exports = r;
module.exports.orderFull = orderFull;
