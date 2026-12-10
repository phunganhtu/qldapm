'use strict';
/* Giao diện demo: mỗi màn hình là một hàm trả về HTML, dữ liệu lấy qua fetch tới /api. */

/* ====================== TIỆN ÍCH ====================== */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Math.round(n || 0).toLocaleString('vi-VN') + ' đ';
const ts = (t) => (t ? new Date(t).toLocaleString('vi-VN', { hour12: false }) : '');
const day = (t) => (t ? new Date(t).toLocaleDateString('vi-VN') : '');
const badge = (map, k) => { const v = map[k] || [k, '']; return `<span class="badge ${v[1]}">${esc(v[0])}</span>`; };
const opts = (list, cur) => list.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(l)}</option>`).join('');
const btn = (a, k, label, cls = '', extra = '') => `<button type="button" class="b ${cls}" data-a="${a}" data-k="${esc(k)}" ${extra}>${label}</button>`;
const empty = (cols, txt = 'Không có dữ liệu') => `<tr><td colspan="${cols}" class="empty">${txt}</td></tr>`;

const ORDER_ST = { PENDING: ['Chờ xác nhận', 'wa'], CONFIRMED: ['Đã xác nhận', ''], IN_PROGRESS: ['Đang thực hiện', ''], DONE: ['Hoàn tất', 'ok'], CANCELLED: ['Đã hủy', 'er'] };
const DEL_ST = { NONE: '-', READY_PICKUP: 'Chờ khách nhận', PICKED_UP: 'Đã nhận tại quầy', WAITING: 'Chờ điều phối', ASSIGNED: 'Đã gán nhân viên', DELIVERING: 'Đang giao', DELIVERED: 'Đã giao & lắp', FAILED: 'Giao thất bại' };
const JOB_ST = { WAITING: ['Chờ gán', 'wa'], ASSIGNED: ['Đã gán', ''], DELIVERING: ['Đang giao', ''], DONE: ['Hoàn tất', 'ok'], FAILED: ['Thất bại', 'er'] };
const SER_ST = { IN_STOCK: ['Trong kho', 'ok'], SOLD: ['Đã bán', ''], QUARANTINE: ['Cách ly', 'wa'], RETURNED: ['Hàng trả về', 'er'] };
const PO_ST = { DRAFT: ['Nháp', 'wa'], APPROVED: ['Đã duyệt', ''], RECEIVED: ['Đã nhận hàng', 'ok'], CANCELLED: ['Đã hủy', 'er'] };
const CASE_ST = { OPEN: ['Mới mở', 'wa'], RECEIVED: ['Đã nhận máy', ''], INSPECTING: ['Đang kiểm tra', ''], RESOLVED: ['Đã xử lý', 'ok'], REJECTED: ['Từ chối', 'er'] };
const REF_ST = { REQUESTED: ['Chờ duyệt', 'wa'], DONE: ['Đã hoàn', 'ok'], REJECTED: ['Từ chối', 'er'] };
const SKU_ST = { ACTIVE: ['Đang bán', 'ok'], INACTIVE: ['Ngừng kinh doanh', 'er'] };
const PAY = { CASH: 'Tiền mặt', TRANSFER: 'Chuyển khoản', COD: 'COD (thu khi giao)' };
const KIND = { RETURN: 'Đổi trả', WARRANTY: 'Bảo hành' };
const STAFF = ['Tuấn', 'Nam', 'Phong', 'Đức'];

const VIEWS = {
  pos: '🧾 Bán hàng (POS)', orders: '📋 Đơn hàng', issue: '📤 Xuất kho', products: '🛍 Sản phẩm', inventory: '🏭 Kho & Serial',
  po: '📥 Mua hàng (PO)', dispatch: '🚚 Giao & lắp', aftersales: '🔧 Hậu mãi', payments: '💰 Thu tiền & hoàn',
  pricing: '🏷 Giá & voucher', reports: '📊 Báo cáo', audit: '🕮 Nhật ký', qr: '🔳 Tra cứu bảo hành',
};

let META = null;
const ui = {
  view: 'pos', q: {}, sel: {},
  cart: [], pos: { mode: 'PICKUP', pay_method: 'CASH', zone: '', addr: '', slot: '', cust_name: '', cust_phone: '', voucher: '', note: '' },
  cache: { skus: [], vouchers: [] },
};

/* ====================== GỌI API ====================== */
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  let j;
  try { j = await res.json(); } catch { j = { ok: false, code: 'HTTP_' + res.status, msg: 'Máy chủ trả về dữ liệu không hợp lệ' }; }
  if (res.status === 401 && !url.startsWith('/api/auth/')) showLogin();
  if (!j.ok) {
    const e = new Error(j.msg);
    e.code = j.code;
    e.errors = j.errors;
    throw e;
  }
  return j;
}
const GET = async (url) => (await api('GET', url)).data;

function toast(msg, t) {
  const d = document.createElement('div');
  d.className = t || '';
  d.textContent = msg;
  $('#toast').appendChild(d);
  setTimeout(() => d.remove(), t === 'e' ? 6500 : 3500);
}
const errText = (e) => (e.code ? '[' + e.code + '] ' : '') + e.message;

/** Chạy một thao tác ghi: báo kết quả rồi vẽ lại màn hình. */
async function act(fn) {
  try {
    const j = await fn();
    if (j && j.msg) toast(j.msg, 'o');
    await render();
    return j;
  } catch (e) {
    toast(errText(e), 'e');
    return null;
  }
}

/* ====================== HỘP THOẠI FORM ====================== */
/*
 * field: {name, label, type: text|number|select|textarea|checkbox|lines|html, value, options:[[v,l]], hint, show(vals)}
 * lines: {cols: [{name, label, type, options}], value: [{...}]}
 */
function openForm({ title, fields, submit = 'Lưu', onSubmit, danger = false }) {
  const box = document.createElement('div');
  box.className = 'modal';
  const fieldHtml = (f) => {
    const id = 'f_' + f.name;
    const v = f.value == null ? '' : f.value;
    let input;
    if (f.type === 'select') input = `<select id="${id}" name="${f.name}">${opts(f.options, v)}</select>`;
    else if (f.type === 'textarea') input = `<textarea id="${id}" name="${f.name}" rows="${f.rows || 3}" placeholder="${esc(f.placeholder || '')}">${esc(v)}</textarea>`;
    else if (f.type === 'checkbox') return `<div data-field="${f.name}"><label class="chk"><input type="checkbox" id="${id}" name="${f.name}"${v ? ' checked' : ''}> ${esc(f.label)}</label><div class="ferr"></div></div>`;
    else if (f.type === 'html') return `<div data-field="${f.name}">${f.label ? `<label>${esc(f.label)}</label>` : ''}${f.html}<div class="ferr"></div></div>`;
    else if (f.type === 'lines') input = `<div class="lines" id="${id}">${(f.value || []).map((row) => lineRow(f, row)).join('')}</div>
      <button type="button" class="b s" data-addline="${f.name}">+ Thêm dòng</button>`;
    else input = `<input id="${id}" name="${f.name}" type="${f.type || 'text'}" value="${esc(v)}" placeholder="${esc(f.placeholder || '')}"${f.readonly ? ' readonly' : ''}>`;
    return `<div data-field="${f.name}"><label for="${id}">${esc(f.label)}</label>${input}${f.hint ? `<div class="mu sm">${esc(f.hint)}</div>` : ''}<div class="ferr"></div></div>`;
  };
  box.innerHTML = `<form class="box" novalidate><h3>${esc(title)}</h3>${fields.map(fieldHtml).join('')}
    <div class="ferr" data-general></div>
    <div class="foot"><button type="button" class="b s" data-close>Hủy</button><button type="submit" class="b ${danger ? 'd' : ''}">${esc(submit)}</button></div></form>`;
  $('#modal').appendChild(box);
  const form = box.querySelector('form');
  const close = () => box.remove();

  const collect = () => {
    const out = {};
    for (const f of fields) {
      if (f.type === 'html' && !f.collect) continue;
      if (f.type === 'html') { out[f.name] = f.collect(form); continue; }
      if (f.type === 'checkbox') { out[f.name] = form.elements[f.name].checked; continue; }
      if (f.type === 'lines') {
        out[f.name] = [...form.querySelectorAll(`[data-line="${f.name}"]`)].map((row) => {
          const o = {};
          f.cols.forEach((c) => { o[c.name] = row.querySelector(`[data-col="${c.name}"]`).value; });
          return o;
        });
        continue;
      }
      const el = form.elements[f.name];
      out[f.name] = el ? el.value.trim() : '';
    }
    return out;
  };
  const toggle = () => {
    const vals = collect();
    fields.forEach((f) => { if (f.show) form.querySelector(`[data-field="${f.name}"]`).classList.toggle('hide', !f.show(vals)); });
  };
  form.addEventListener('change', toggle);
  toggle();
  form.addEventListener('click', (ev) => {
    if (ev.target.matches('[data-close]')) close();
    const add = ev.target.getAttribute('data-addline');
    if (add) {
      const f = fields.find((x) => x.name === add);
      form.querySelector('#f_' + add).insertAdjacentHTML('beforeend', lineRow(f, {}));
    }
    if (ev.target.matches('[data-delline]')) ev.target.closest('[data-line]').remove();
  });
  box.addEventListener('mousedown', (ev) => { if (ev.target === box) close(); });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    form.querySelectorAll('.ferr').forEach((x) => { x.textContent = ''; });
    const sb = form.querySelector('[type=submit]');
    sb.disabled = true;
    try {
      const j = await onSubmit(collect());
      close();
      if (j && j.msg) toast(j.msg, 'o');
      await render();
    } catch (e) {
      let placed = false;
      (e.errors || []).forEach((er) => {
        const key = String(er.field).split(/[.[]/)[0];
        const box2 = form.querySelector(`[data-field="${key}"] .ferr`);
        if (box2) { box2.textContent = er.message; placed = true; }
      });
      form.querySelector('[data-general]').textContent = errText(e) + (placed ? '' : '');
    } finally {
      sb.disabled = false;
    }
  });
  const first = form.querySelector('input:not([readonly]),select,textarea');
  if (first) first.focus();
}
function lineRow(f, row) {
  return `<div class="row" data-line="${f.name}">${f.cols.map((c) => {
    const v = row[c.name] == null ? (c.default ?? '') : row[c.name];
    const input = c.type === 'select'
      ? `<select data-col="${c.name}">${opts(c.options, v)}</select>`
      : `<input data-col="${c.name}" type="${c.type || 'text'}" value="${esc(v)}">`;
    return `<div style="${c.width ? 'flex:0 0 ' + c.width : ''}"><label>${esc(c.label)}</label>${input}</div>`;
  }).join('')}<div style="flex:0 0 auto"><button type="button" class="b d" data-delline title="Xóa dòng">✕</button></div></div>`;
}
function confirmBox(title, text, onYes, submit = 'Đồng ý', danger = true) {
  openForm({ title, fields: [{ name: 'x', type: 'html', html: `<p>${esc(text)}</p>` }], submit, danger, onSubmit: onYes });
}

/* ====================== ĐIỀU HƯỚNG ====================== */
function nav() {
  $('#nav').innerHTML = Object.entries(VIEWS).map(([k, n]) => `<button type="button" data-go="${k}" class="${ui.view === k ? 'on' : ''}">${n}</button>`).join('');
}
const closeModals = () => { $('#modal').innerHTML = ''; };
/** Đổi màn hình mà không vẽ lại ngay (người gọi sẽ vẽ lại), giữ URL khớp với màn đang xem. */
const setView = (v) => { ui.view = v; history.replaceState(null, '', '#' + v); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModals(); });
function go(view, sel) {
  closeModals();
  ui.view = view;
  if (sel) Object.assign(ui.sel, sel);
  location.hash = view;
  render();
}
async function render() {
  nav();
  const main = $('#main');
  try {
    const html = await V[ui.view]();
    main.innerHTML = html;
    if (V[ui.view].after) V[ui.view].after();
  } catch (e) {
    if (e.code === 'UNAUTHORIZED') return;
    main.innerHTML = `<div class="card alert">${esc(errText(e))}</div>`;
  }
}
const skuOpts = (all = false) => ui.cache.skus.filter((s) => all || s.status === 'ACTIVE').map((s) => [s.id, `${s.code} - ${s.name}`]);
async function loadSkus() { ui.cache.skus = await GET('/api/skus'); return ui.cache.skus; }
function slots() {
  const r = [];
  for (let d = 1; d <= 3; d++) {
    const ds = new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
    ['Sáng', 'Chiều'].forEach((p) => r.push(ds + ' ' + p));
  }
  return r;
}

/* Hành động gắn với nút có data-a. */
const A = {};
const V = {};

/* ====================== POS ====================== */
V.pos = async () => {
  const [skus, vouchers] = await Promise.all([loadSkus(), GET('/api/vouchers')]);
  ui.cache.vouchers = vouchers;
  const q = (ui.q.pos || '').toLowerCase();
  const cat = ui.q.posCat || '';
  const inCart = (id) => (ui.cart.find((c) => c.sku_id === id) || { qty: 0 }).qty;
  const list = skus.filter((s) => s.status === 'ACTIVE' && (!cat || s.cat === cat) && (s.name + s.code).toLowerCase().includes(q));
  const cards = list.map((s) => {
    const left = s.available - inCart(s.id);
    return `<div class="card prod"><div class="ico">${esc(s.icon)}</div><b>${esc(s.name)}</b>
      <span class="mu sm">${esc(s.code)} · ${esc(s.cat)}${s.need_install ? ' · cần lắp đặt' : ''}</span>
      <span class="price">${fmt(s.price)}</span>
      <span class="sm">${left > 0 ? `Còn bán được: <b>${left}</b>` : '<span class="badge er">Hết hàng</span>'}</span>
      ${btn('addCart', s.id, '+ Thêm vào đơn', '', left > 0 ? '' : 'disabled')}</div>`;
  }).join('') || '<div class="empty">Không có sản phẩm phù hợp</div>';
  return `<h2>Bán hàng tại quầy</h2>
  <div class="two"><div>
    <div class="toolbar"><input data-q="pos" placeholder="Tìm tên hoặc mã..." value="${esc(ui.q.pos || '')}">
      <select data-q="posCat"><option value="">Tất cả ngành hàng</option>${opts(META.cats.map((c) => [c, c]), cat)}</select></div>
    <div class="grid">${cards}</div></div>
    <div class="card" id="cartBox">${cartHtml()}</div></div>`;
};
function cartTotals() {
  const lines = ui.cart.map((c) => ({ ...c, sku: ui.cache.skus.find((s) => s.id === c.sku_id) })).filter((l) => l.sku);
  const gross = lines.reduce((a, l) => a + l.sku.price * l.qty, 0);
  let disc = 0, vErr = '';
  const code = (ui.pos.voucher || '').toUpperCase();
  if (code) {
    const v = ui.cache.vouchers.find((x) => x.code === code);
    if (!v || !v.active) vErr = 'Mã không tồn tại hoặc đã tắt';
    else if (gross < v.min_total) vErr = 'Chưa đạt tối thiểu ' + fmt(v.min_total);
    else if (v.used >= v.limit_uses) vErr = 'Mã đã hết lượt';
    else disc = v.type === 'AMT' ? Math.min(v.value, gross) : Math.min(v.max_disc || Infinity, Math.round(gross * v.value / 100));
  }
  const inst = ui.pos.mode === 'DELIVERY' ? lines.filter((l) => l.sku.need_install).reduce((a, l) => a + l.qty, 0) : 0;
  const fee = ui.pos.mode === 'DELIVERY' ? META.feeShip + inst * META.feeInstall : 0;
  return { lines, gross, disc, fee, total: gross - disc + fee, vErr };
}
function cartHtml() {
  const t = cartTotals();
  const p = ui.pos;
  const f = (name, label, input) => `<div><label>${label}</label>${input}</div>`;
  const inp = (name, ph = '') => `<input data-pos="${name}" value="${esc(p[name])}" placeholder="${esc(ph)}">`;
  return `<h3 style="margin-top:0">🛒 Đơn đang lập</h3>
  ${t.lines.map((l) => `<div class="cartl"><span>${esc(l.sku.icon)}</span><span class="n">${esc(l.sku.name)}<br><span class="mu sm">${fmt(l.sku.price)}</span></span>
    <input type="number" min="1" data-cartqty="${l.sku_id}" value="${l.qty}">${btn('rmCart', l.sku_id, '✕', 'd')}</div>`).join('') || '<p class="mu">Chưa có sản phẩm. Bấm "Thêm vào đơn" ở danh sách bên trái.</p>'}
  <div class="row">${f('cust_name', 'Họ tên khách', inp('cust_name', 'Nguyễn Văn A'))}${f('cust_phone', 'Số điện thoại', inp('cust_phone', '09xxxxxxxx'))}</div>
  <div class="row">${f('mode', 'Hình thức nhận', `<select data-pos="mode">${opts([['PICKUP', 'Nhận tại quầy'], ['DELIVERY', 'Giao & lắp tận nhà']], p.mode)}</select>`)}
    ${f('pay_method', 'Thanh toán', `<select data-pos="pay_method">${opts(Object.entries(PAY).filter(([k]) => k !== 'COD' || p.mode === 'DELIVERY'), p.pay_method)}</select>`)}</div>
  ${p.mode === 'DELIVERY' ? `<div class="row">${f('zone', 'Khu vực', `<select data-pos="zone"><option value="">-- chọn --</option>${opts(META.zones.map((z) => [z, z]), p.zone)}</select>`)}
    ${f('slot', 'Ca giao', `<select data-pos="slot"><option value="">-- chọn --</option>${opts(slots().map((s) => [s, s]), p.slot)}</select>`)}</div>
    ${f('addr', 'Địa chỉ', inp('addr', 'Số nhà, đường...'))}` : ''}
  <div class="row">${f('voucher', 'Mã giảm giá', inp('voucher', 'VD: GIAM500K'))}${f('note', 'Ghi chú', inp('note'))}</div>
  ${t.vErr ? `<div class="ferr">${esc(t.vErr)}</div>` : ''}
  <div class="sum" style="margin-top:10px"><div><span>Tạm tính</span><span>${fmt(t.gross)}</span></div>
    <div><span>Giảm giá</span><span>- ${fmt(t.disc)}</span></div>
    <div><span>Phí giao & lắp</span><span>${fmt(t.fee)}</span></div>
    <div class="t"><span>Tổng cộng</span><span>${fmt(t.total)}</span></div></div>
  <p class="mu sm">Số tiền cuối cùng do máy chủ tính lại khi tạo đơn.</p>
  <div class="acts">${btn('createOrder', '', 'Tạo đơn', 'g', ui.cart.length ? '' : 'disabled')}${btn('clearCart', '', 'Xóa giỏ', 's')}</div>`;
}
const refreshCart = () => { const b = $('#cartBox'); if (b) b.innerHTML = cartHtml(); };
A.addCart = (id) => {
  id = Number(id);
  const c = ui.cart.find((x) => x.sku_id === id);
  if (c) c.qty++; else ui.cart.push({ sku_id: id, qty: 1 });
  render();
};
A.rmCart = (id) => { ui.cart = ui.cart.filter((x) => x.sku_id !== Number(id)); render(); };
A.clearCart = () => { ui.cart = []; render(); };
A.createOrder = () => act(async () => {
  const j = await api('POST', '/api/orders', { ...ui.pos, lines: ui.cart });
  ui.cart = [];
  Object.assign(ui.pos, { cust_name: '', cust_phone: '', addr: '', voucher: '', note: '' });
  ui.sel.order = j.data.code;
  setView('orders');
  return j;
});

/* ====================== ĐƠN HÀNG ====================== */
V.orders = async () => {
  const st = ui.q.orderSt || '';
  const rows = await GET(`/api/orders?status=${encodeURIComponent(st)}&q=${encodeURIComponent(ui.q.orders || '')}`);
  const tabs = [['', 'Tất cả'], ...Object.entries(ORDER_ST).map(([k, v]) => [k, v[0]])]
    .map(([k, l]) => `<button type="button" data-tab="orderSt" data-k="${k}" class="${st === k ? 'on' : ''}">${l}</button>`).join('');
  const detail = ui.sel.order ? await orderDetail(ui.sel.order) : '<div class="card mu">Chọn một đơn để xem chi tiết.</div>';
  return `<h2>Đơn hàng</h2><div class="tabs">${tabs}</div>
  <div class="toolbar"><input data-q="orders" placeholder="Tìm mã đơn, tên, SĐT..." value="${esc(ui.q.orders || '')}"><span class="sp"></span>${btn('goPos', '', '+ Tạo đơn mới')}</div>
  <div class="two"><div class="card tw"><table><thead><tr><th>Mã</th><th>Khách</th><th>Nhận hàng</th><th class="r">Tổng</th><th class="r">Đã thu</th><th>Trạng thái</th></tr></thead><tbody>
  ${rows.map((o) => `<tr class="click ${ui.sel.order === o.code ? 'sel' : ''}" data-a="selOrder" data-k="${esc(o.code)}">
    <td><b>${esc(o.code)}</b><br><span class="mu sm">${ts(o.created_at)}</span></td><td>${esc(o.cust_name)}<br><span class="mu sm">${esc(o.cust_phone)}</span></td>
    <td>${o.mode === 'DELIVERY' ? 'Giao hàng' : 'Tại quầy'}<br><span class="mu sm">${esc(DEL_ST[o.del_status] || o.del_status)}</span></td>
    <td class="r">${fmt(o.total)}</td><td class="r">${fmt(o.paid)}</td><td>${badge(ORDER_ST, o.status)}</td></tr>`).join('') || empty(6)}
  </tbody></table></div><div>${detail}</div></div>`;
};
async function orderDetail(code) {
  let o;
  try { o = await GET('/api/orders/' + encodeURIComponent(code)); } catch { ui.sel.order = null; return ''; }
  const a = [];
  if (o.status === 'PENDING') a.push(btn('confirmOrder', o.code, 'Xác nhận', 'g'));
  if (o.status === 'CONFIRMED') a.push(btn('goIssue', o.code, '📤 Xuất kho', 'g'));
  if (['PENDING', 'CONFIRMED'].includes(o.status)) a.push(btn('editOrder', o.code, 'Sửa'), btn('cancelOrder', o.code, 'Hủy đơn', 'd'));
  if (['PENDING', 'CONFIRMED', 'IN_PROGRESS'].includes(o.status) && o.due > 0) a.push(btn('payOrder', o.code, '💰 Thu tiền'));
  if (o.del_status === 'READY_PICKUP') a.push(btn('pickupOrder', o.code, 'Khách nhận hàng', 'g'));
  if (o.job) a.push(btn('goDispatch', o.code, '🚚 Xem giao lắp', 's'));
  if (o.paid > o.refunded && ['DONE', 'IN_PROGRESS', 'CANCELLED'].includes(o.status)) a.push(btn('newRefund', o.code, 'Lập hoàn tiền', 's'));
  if (o.status === 'CANCELLED') a.push(btn('deleteOrder', o.code, 'Xóa đơn', 'd'));
  return `<div class="card"><h3 style="margin-top:0">${esc(o.code)} ${badge(ORDER_ST, o.status)}</h3>
  <div class="sm">${esc(o.cust_name)} · ${esc(o.cust_phone)} · ${PAY[o.pay_method] || esc(o.pay_method)}<br>
  ${o.mode === 'DELIVERY' ? `Giao: ${esc(o.addr)}, ${esc(o.zone)} · ca ${esc(o.slot)}` : 'Nhận tại quầy'} · ${esc(DEL_ST[o.del_status] || '')}
  ${o.voucher ? `<br>Voucher: <b>${esc(o.voucher)}</b>` : ''}${o.note ? `<br>Ghi chú: ${esc(o.note)}` : ''}</div>
  <table style="margin-top:8px"><tbody>${o.lines.map((l) => `<tr><td>${esc(l.icon)} ${esc(l.sku_name)}${l.serials.length ? `<br><span class="mu sm">Serial: ${esc(l.serials.join(', '))}</span>` : ''}</td>
    <td class="r">${l.qty} × ${fmt(l.price)}</td></tr>`).join('')}</tbody></table>
  <div class="sum sm" style="margin-top:6px"><div><span>Tạm tính</span><span>${fmt(o.gross)}</span></div><div><span>Giảm giá</span><span>- ${fmt(o.disc)}</span></div>
  <div><span>Phí giao & lắp</span><span>${fmt(o.fee)}</span></div><div class="t"><span>Tổng</span><span>${fmt(o.total)}</span></div>
  <div><span>Đã thu</span><span>${fmt(o.paid)}</span></div><div><span>Còn phải thu</span><span><b>${fmt(o.due)}</b></span></div>
  ${o.refunded ? `<div><span>Đã hoàn</span><span>${fmt(o.refunded)}</span></div>` : ''}</div>
  <div class="acts" style="margin:10px 0">${a.join('')}</div>
  <h3>Lịch sử</h3><ul class="tl sm">${o.hist.map((h) => `<li><span class="mu">${ts(h.t)}</span> - ${esc(h.txt)}</li>`).join('')}</ul></div>`;
}
A.selOrder = (k) => { ui.sel.order = k; render(); };
A.goPos = () => go('pos');
A.goIssue = (k) => go('issue', { issue: k });
A.goDispatch = () => go('dispatch');
A.confirmOrder = (k) => act(() => api('POST', `/api/orders/${k}/confirm`));
A.pickupOrder = (k) => act(() => api('POST', `/api/orders/${k}/pickup`));
A.cancelOrder = (k) => openForm({
  title: 'Hủy đơn ' + k, submit: 'Hủy đơn', danger: true,
  fields: [{ name: 'reason', label: 'Lý do hủy', type: 'textarea', value: '' }],
  onSubmit: (v) => api('POST', `/api/orders/${k}/cancel`, v),
});
A.deleteOrder = (k) => confirmBox('Xóa đơn ' + k, 'Đơn đã hủy sẽ bị xóa hẳn khỏi hệ thống, không khôi phục được.', async () => {
  const j = await api('DELETE', '/api/orders/' + k);
  ui.sel.order = null;
  return j;
}, 'Xóa');
A.payOrder = async (k) => {
  const o = await GET('/api/orders/' + k);
  openForm({
    title: 'Thu tiền đơn ' + k, submit: 'Ghi nhận',
    fields: [
      { name: 'amount', label: 'Số tiền (còn phải thu ' + fmt(o.due) + ')', type: 'number', value: o.due },
      { name: 'method', label: 'Hình thức', type: 'select', options: Object.entries(PAY), value: o.pay_method },
      { name: 'note', label: 'Ghi chú', value: '' },
    ],
    onSubmit: (v) => api('POST', '/api/payments', { order_code: k, ...v, amount: Number(v.amount) }),
  });
};
A.editOrder = async (k) => {
  const [o] = await Promise.all([GET('/api/orders/' + k), loadSkus()]);
  const pending = o.status === 'PENDING';
  const fields = [
    { name: 'cust_name', label: 'Họ tên khách', value: o.cust_name },
    { name: 'cust_phone', label: 'Số điện thoại', value: o.cust_phone },
    { name: 'mode', label: 'Hình thức nhận', type: 'select', options: [['PICKUP', 'Nhận tại quầy'], ['DELIVERY', 'Giao & lắp tận nhà']], value: o.mode, hint: pending ? '' : 'Đơn đã xác nhận: không đổi được hình thức nhận' },
    { name: 'zone', label: 'Khu vực', type: 'select', options: META.zones.map((z) => [z, z]), value: o.zone, show: (v) => v.mode === 'DELIVERY' },
    { name: 'addr', label: 'Địa chỉ', value: o.addr, show: (v) => v.mode === 'DELIVERY' },
    { name: 'slot', label: 'Ca giao', type: 'select', options: [...new Set([o.slot, ...slots()].filter(Boolean))].map((s) => [s, s]), value: o.slot, show: (v) => v.mode === 'DELIVERY' },
    { name: 'pay_method', label: 'Thanh toán', type: 'select', options: Object.entries(PAY), value: o.pay_method },
    { name: 'note', label: 'Ghi chú', value: o.note },
  ];
  if (pending) {
    fields.push({ name: 'voucher', label: 'Mã giảm giá', value: o.voucher || '' });
    fields.push({ name: 'lines', label: 'Sản phẩm', type: 'lines', value: o.lines.map((l) => ({ sku_id: l.sku_id, qty: l.qty })),
      cols: [{ name: 'sku_id', label: 'Sản phẩm', type: 'select', options: skuOpts() }, { name: 'qty', label: 'SL', type: 'number', default: 1, width: '80px' }] });
  }
  openForm({
    title: 'Sửa đơn ' + k,
    fields,
    onSubmit: (v) => {
      if (v.lines) v.lines = v.lines.map((l) => ({ sku_id: Number(l.sku_id), qty: Number(l.qty) }));
      return api('PUT', '/api/orders/' + k, v);
    },
  });
};

/* ====================== XUẤT KHO ====================== */
V.issue = async () => {
  const rows = await GET('/api/orders?status=CONFIRMED');
  if (ui.sel.issue && !rows.find((o) => o.code === ui.sel.issue)) ui.sel.issue = null;
  if (!ui.sel.issue && rows.length) ui.sel.issue = rows[0].code;
  let form = '<div class="card mu">Không có đơn nào chờ xuất kho. Đơn cần được xác nhận trước.</div>';
  if (ui.sel.issue) {
    const [o, sug] = await Promise.all([GET('/api/orders/' + ui.sel.issue), GET(`/api/orders/${ui.sel.issue}/suggest`)]);
    form = `<div class="card"><h3 style="margin-top:0">Xuất kho đơn ${esc(o.code)}</h3><p class="sm">${esc(o.cust_name)} · ${o.mode === 'DELIVERY' ? 'Giao hàng' : 'Nhận tại quầy'}</p>
    ${o.lines.map((l) => {
      if (!l.has_serial) return `<div class="card"><b>${esc(l.sku_name)}</b> × ${l.qty}<br><span class="mu sm">Không quản lý serial - trừ tồn theo số lượng.</span></div>`;
      const s = sug.find((x) => x.line_id === l.id).serials;
      return `<div class="card"><b>${esc(l.sku_name)}</b> × ${l.qty} <span class="mu sm">(chọn đúng ${l.qty} serial)</span>
        <div class="picks" data-line="${l.id}">${s.map((x, i) => `<label><input type="checkbox" value="${esc(x.sn)}"${i < l.qty ? ' checked' : ''}> ${esc(x.sn)} <span class="mu">(${esc(x.wh)})</span></label>`).join('') || '<span class="badge er">Không còn serial trong kho bán</span>'}</div></div>`;
    }).join('')}
    ${btn('doIssue', o.code, 'Chốt xuất kho', 'g')}</div>`;
  }
  return `<h2>Xuất kho theo đơn</h2><div class="two"><div class="card tw"><table><thead><tr><th>Đơn chờ xuất</th><th>Khách</th><th class="r">Tổng</th></tr></thead><tbody>
  ${rows.map((o) => `<tr class="click ${ui.sel.issue === o.code ? 'sel' : ''}" data-a="selIssue" data-k="${esc(o.code)}"><td><b>${esc(o.code)}</b></td><td>${esc(o.cust_name)}</td><td class="r">${fmt(o.total)}</td></tr>`).join('') || empty(3)}
  </tbody></table></div><div>${form}</div></div>`;
};
A.selIssue = (k) => { ui.sel.issue = k; render(); };
A.doIssue = (k) => {
  const picks = {};
  document.querySelectorAll('.picks[data-line]').forEach((d) => {
    picks[d.dataset.line] = [...d.querySelectorAll('input:checked')].map((i) => i.value);
  });
  act(async () => {
    const j = await api('POST', `/api/orders/${k}/issue`, { picks });
    ui.sel.order = k;
    return j;
  });
};

/* ====================== SẢN PHẨM ====================== */
V.products = async () => {
  const skus = await loadSkus();
  const q = (ui.q.products || '').toLowerCase();
  const list = skus.filter((s) => (s.name + s.code).toLowerCase().includes(q) && (!ui.q.prodCat || s.cat === ui.q.prodCat));
  return `<h2>Danh mục sản phẩm (SKU)</h2>
  <div class="toolbar"><input data-q="products" placeholder="Tìm tên hoặc mã..." value="${esc(ui.q.products || '')}">
  <select data-q="prodCat"><option value="">Tất cả ngành hàng</option>${opts(META.cats.map((c) => [c, c]), ui.q.prodCat)}</select><span class="sp"></span>${btn('newSku', '', '+ Thêm sản phẩm')}</div>
  <div class="card tw"><table><thead><tr><th></th><th>Mã</th><th>Tên</th><th>Ngành</th><th class="r">Giá</th><th>Quản lý</th><th class="r">Tồn</th><th class="r">Đang giữ</th><th class="r">Bán được</th><th>Trạng thái</th><th></th></tr></thead><tbody>
  ${list.map((s) => `<tr><td style="font-size:22px">${esc(s.icon)}</td><td><b>${esc(s.code)}</b></td><td>${esc(s.name)}</td><td>${esc(s.cat)}</td><td class="r">${fmt(s.price)}</td>
    <td class="sm">${s.has_serial ? 'Theo serial' : 'Theo số lượng'}${s.need_install ? '<br>Cần lắp đặt' : ''}<br>BH ${s.warranty_months} tháng</td>
    <td class="r">${s.on_hand}</td><td class="r">${s.reserved}</td><td class="r"><b>${s.available}</b></td><td>${badge(SKU_ST, s.status)}</td>
    <td><div class="acts">${btn('editSku', s.id, 'Sửa', 's')}${btn('delSku', s.id, 'Xóa', 'd')}</div></td></tr>`).join('') || empty(11)}
  </tbody></table></div>`;
};
function skuForm(s) {
  const edit = !!s.id;
  openForm({
    title: edit ? 'Sửa ' + s.code : 'Thêm sản phẩm',
    fields: [
      { name: 'code', label: 'Mã SKU', value: s.code },
      { name: 'name', label: 'Tên sản phẩm', value: s.name },
      { name: 'cat', label: 'Ngành hàng', type: 'select', options: META.cats.map((c) => [c, c]), value: s.cat },
      { name: 'price', label: 'Giá bán (đ)', type: 'number', value: s.price },
      { name: 'icon', label: 'Biểu tượng (emoji)', value: s.icon || '📦' },
      { name: 'warranty_months', label: 'Bảo hành (tháng)', type: 'number', value: s.warranty_months ?? 12 },
      { name: 'has_serial', label: 'Quản lý theo Serial/IMEI', type: 'checkbox', value: s.has_serial ?? true },
      { name: 'stock_qty', label: 'Tồn kho (cho hàng không quản lý serial)', type: 'number', value: s.stock_qty ?? 0, show: (v) => !v.has_serial },
      { name: 'need_install', label: 'Cần lắp đặt khi giao', type: 'checkbox', value: s.need_install },
      { name: 'status', label: 'Trạng thái', type: 'select', options: [['ACTIVE', 'Đang bán'], ['INACTIVE', 'Ngừng kinh doanh']], value: s.status || 'ACTIVE' },
    ],
    onSubmit: (v) => {
      const body = { ...v, price: Number(v.price), warranty_months: Number(v.warranty_months), stock_qty: Number(v.stock_qty || 0) };
      return edit ? api('PUT', '/api/skus/' + s.id, body) : api('POST', '/api/skus', body);
    },
  });
}
A.newSku = () => skuForm({ cat: META.cats[0] });
A.editSku = (id) => skuForm(ui.cache.skus.find((s) => s.id === Number(id)));
A.delSku = (id) => {
  const s = ui.cache.skus.find((x) => x.id === Number(id));
  confirmBox('Xóa ' + s.code, 'Nếu sản phẩm đã có serial, đơn hàng hoặc PO thì chỉ chuyển sang "Ngừng kinh doanh".', () => api('DELETE', '/api/skus/' + id), 'Xóa');
};

/* ====================== KHO & SERIAL ====================== */
V.inventory = async () => {
  const f = ui.q;
  const [skus, rows] = await Promise.all([loadSkus(), GET(`/api/serials?q=${encodeURIComponent(f.inv || '')}&sku=${f.invSku || ''}&wh=${f.invWh || ''}&status=${f.invSt || ''}`)]);
  const serialSkus = skus.filter((s) => s.has_serial);
  return `<h2>Kho & Serial</h2>
  <div class="kpi">${Object.entries(META.wh).map(([k, n]) => `<div><span class="mu sm">${esc(n)}</span><b>${rows.filter((r) => r.wh === k && r.status !== 'SOLD').length}</b><span class="sm">serial đang lọc</span></div>`).join('')}</div>
  <div class="toolbar" style="margin-top:12px"><input data-q="inv" placeholder="Tìm serial..." value="${esc(f.inv || '')}">
  <select data-q="invSku"><option value="">Tất cả SKU</option>${opts(serialSkus.map((s) => [s.id, s.code]), f.invSku)}</select>
  <select data-q="invWh"><option value="">Tất cả kho</option>${opts(Object.entries(META.wh), f.invWh)}</select>
  <select data-q="invSt"><option value="">Mọi trạng thái</option>${opts(Object.entries(SER_ST).map(([k, v]) => [k, v[0]]), f.invSt)}</select>
  <span class="sp"></span>${btn('newSerial', '', '+ Nhập serial')}</div>
  <div class="card tw"><table><thead><tr><th>Serial / IMEI</th><th>Sản phẩm</th><th>Kho</th><th>Trạng thái</th><th>Đơn</th><th>Ngày nhập</th><th></th></tr></thead><tbody>
  ${rows.map((r) => `<tr><td><b>${esc(r.sn)}</b></td><td>${esc(r.sku_code)}<br><span class="mu sm">${esc(r.sku_name)}</span></td><td>${esc(META.wh[r.wh] || r.wh)}</td>
    <td>${badge(SER_ST, r.status)}</td><td>${esc(r.order_code || '')}</td><td>${day(r.created_at)}</td>
    <td><div class="acts">${btn('lookupSn', r.sn, 'Lịch sử', 's')}${r.status !== 'SOLD' ? btn('editSerial', r.sn, 'Sửa', 's') + btn('delSerial', r.sn, 'Xóa', 'd') : ''}</div></td></tr>`).join('') || empty(7)}
  </tbody></table></div>`;
};
A.newSerial = () => openForm({
  title: 'Nhập serial vào kho', submit: 'Nhập',
  fields: [
    { name: 'sku_id', label: 'Sản phẩm', type: 'select', options: ui.cache.skus.filter((s) => s.has_serial).map((s) => [s.id, s.code + ' - ' + s.name]) },
    { name: 'wh', label: 'Kho', type: 'select', options: Object.entries(META.wh) },
    { name: 'status', label: 'Trạng thái', type: 'select', options: [['IN_STOCK', 'Trong kho (bán được)'], ['QUARANTINE', 'Cách ly']] },
    { name: 'serials', label: 'Danh sách serial / IMEI', type: 'textarea', rows: 5, placeholder: 'Mỗi dòng một mã (hoặc cách nhau bởi dấu phẩy)', hint: 'Tự chuyển chữ hoa, bỏ khoảng trắng và dấu gạch. Một mã lỗi thì không nhập mã nào.' },
  ],
  onSubmit: (v) => api('POST', '/api/serials', { ...v, sku_id: Number(v.sku_id) }),
});
A.editSerial = (sn) => {
  openForm({
    title: 'Sửa serial ' + sn,
    fields: [
      { name: 'wh', label: 'Kho', type: 'select', options: Object.entries(META.wh) },
      { name: 'status', label: 'Trạng thái', type: 'select', options: [['IN_STOCK', 'Trong kho'], ['QUARANTINE', 'Cách ly'], ['RETURNED', 'Hàng trả về']] },
    ],
    onSubmit: (v) => api('PUT', '/api/serials/' + encodeURIComponent(sn), v),
  });
  api('GET', '/api/warranty/' + encodeURIComponent(sn)).then((j) => {
    const f = document.querySelector('.modal form');
    if (f) { f.elements.wh.value = j.data.wh; f.elements.status.value = j.data.status; }
  });
};
A.delSerial = (sn) => confirmBox('Xóa serial ' + sn, 'Chỉ nên xóa serial nhập nhầm. Thao tác không khôi phục được.', () => api('DELETE', '/api/serials/' + encodeURIComponent(sn)), 'Xóa');
A.lookupSn = (sn) => { ui.q.qr = sn; go('qr'); };

/* ====================== MUA HÀNG (PO) ====================== */
V.po = async () => {
  const [rows] = await Promise.all([GET('/api/pos'), loadSkus()]);
  return `<h2>Mua hàng & nhận hàng (PO)</h2><div class="toolbar"><span class="sp"></span>${btn('newPo', '', '+ Tạo PO')}</div>
  <div class="card tw"><table><thead><tr><th>Mã</th><th>Nhà cung cấp</th><th>Kho nhận</th><th>Hàng</th><th class="r">Giá trị</th><th>Trạng thái</th><th></th></tr></thead><tbody>
  ${rows.map((p) => {
    const a = [];
    if (p.status === 'DRAFT') a.push(btn('approvePo', p.code, 'Duyệt', 'g'), btn('editPo', p.code, 'Sửa', 's'));
    if (p.status === 'APPROVED') a.push(btn('receivePo', p.code, 'Nhận hàng', 'g'));
    if (['DRAFT', 'APPROVED'].includes(p.status)) a.push(btn('cancelPo', p.code, 'Hủy', 's'));
    if (['DRAFT', 'CANCELLED'].includes(p.status)) a.push(btn('delPo', p.code, 'Xóa', 'd'));
    return `<tr><td><b>${esc(p.code)}</b><br><span class="mu sm">${day(p.created_at)}</span></td><td>${esc(p.supplier)}${p.note ? `<br><span class="mu sm">${esc(p.note)}</span>` : ''}</td>
    <td>${esc(META.wh[p.wh])}</td><td class="sm">${p.lines.map((l) => `${esc(l.sku_code)} × ${l.qty} @ ${fmt(l.cost)}`).join('<br>')}</td>
    <td class="r">${fmt(p.total)}</td><td>${badge(PO_ST, p.status)}${p.received_at ? `<br><span class="mu sm">${day(p.received_at)}</span>` : ''}</td><td><div class="acts">${a.join('')}</div></td></tr>`;
  }).join('') || empty(7)}</tbody></table></div>`;
};
function poForm(p) {
  openForm({
    title: p.code ? 'Sửa ' + p.code : 'Tạo đơn mua hàng',
    fields: [
      { name: 'supplier', label: 'Nhà cung cấp', value: p.supplier },
      { name: 'wh', label: 'Kho nhận', type: 'select', options: META.sellWh.map((w) => [w, META.wh[w]]), value: p.wh },
      { name: 'note', label: 'Ghi chú', value: p.note },
      { name: 'lines', label: 'Hàng hóa', type: 'lines', value: p.lines || [{}],
        cols: [{ name: 'sku_id', label: 'Sản phẩm', type: 'select', options: skuOpts() }, { name: 'qty', label: 'SL', type: 'number', default: 1, width: '70px' }, { name: 'cost', label: 'Giá nhập', type: 'number', default: 0, width: '120px' }] },
    ],
    onSubmit: (v) => {
      const body = { ...v, lines: v.lines.map((l) => ({ sku_id: Number(l.sku_id), qty: Number(l.qty), cost: Number(l.cost) })) };
      return p.code ? api('PUT', '/api/pos/' + p.code, body) : api('POST', '/api/pos', body);
    },
  });
}
A.newPo = () => poForm({ wh: 'W1' });
A.editPo = async (k) => poForm(await GET('/api/pos/' + k));
A.approvePo = (k) => act(() => api('POST', `/api/pos/${k}/approve`));
A.cancelPo = (k) => confirmBox('Hủy ' + k, 'PO sẽ chuyển sang trạng thái đã hủy.', () => api('POST', `/api/pos/${k}/cancel`), 'Hủy PO');
A.delPo = (k) => confirmBox('Xóa ' + k, 'Xóa hẳn PO này khỏi hệ thống.', () => api('DELETE', '/api/pos/' + k), 'Xóa');
A.receivePo = async (k) => {
  const p = await GET('/api/pos/' + k);
  const serialLines = p.lines.filter((l) => l.has_serial);
  openForm({
    title: 'Nhận hàng ' + k, submit: 'Xác nhận nhận hàng',
    fields: [
      { name: 'info', type: 'html', html: `<p class="sm">Nhập vào <b>${esc(META.wh[p.wh])}</b>. Hàng không quản lý serial được cộng thẳng vào tồn.</p>` },
      ...serialLines.map((l) => ({ name: 's' + l.id, label: `Serial cho ${l.sku_code} (cần ${l.qty} mã)`, type: 'textarea', rows: 3, placeholder: 'Bỏ trống để hệ thống tự sinh mã' })),
    ],
    onSubmit: (v) => {
      const serials = {};
      serialLines.forEach((l) => { serials[l.id] = v['s' + l.id]; });
      return api('POST', `/api/pos/${k}/receive`, { serials });
    },
  });
};

/* ====================== GIAO & LẮP ====================== */
V.dispatch = async () => {
  const st = ui.q.jobSt || '';
  const rows = await GET('/api/jobs?status=' + st);
  const tabs = [['', 'Tất cả'], ...Object.entries(JOB_ST).map(([k, v]) => [k, v[0]])]
    .map(([k, l]) => `<button type="button" data-tab="jobSt" data-k="${k}" class="${st === k ? 'on' : ''}">${l}</button>`).join('');
  return `<h2>Điều phối & công việc giao lắp</h2><div class="tabs">${tabs}</div>
  <div class="card tw"><table><thead><tr><th>Việc</th><th>Đơn / khách</th><th>Địa chỉ & ca</th><th>Nhân viên</th><th>Thu tiền</th><th>Trạng thái</th><th></th></tr></thead><tbody>
  ${rows.map((j) => {
    const a = [];
    if (j.status === 'WAITING' || j.status === 'FAILED') a.push(btn('assignJob', j.id, j.status === 'FAILED' ? 'Gán lại' : 'Gán nhân viên'));
    if (j.status === 'ASSIGNED') a.push(btn('jobStep', j.id + '|DELIVERING', 'Bắt đầu giao'), btn('assignJob', j.id, 'Đổi NV', 's'), btn('jobStep', j.id + '|WAITING', 'Bỏ gán', 's'));
    if (j.status === 'DELIVERING') a.push(btn('jobDone', j.id, 'Hoàn tất', 'g'), btn('jobFail', j.id, 'Thất bại', 'd'));
    if (j.pay_method === 'COD' && j.paid < j.total && j.status !== 'DONE') a.push(btn('payOrder', j.order_code, 'Thu COD', 's'));
    return `<tr><td><b>${esc(j.id)}</b></td><td><a href="#" data-a="openOrder" data-k="${esc(j.order_code)}">${esc(j.order_code)}</a><br>${esc(j.cust_name)} · ${esc(j.cust_phone)}</td>
    <td>${esc(j.addr)}, ${esc(j.zone)}<br><span class="mu sm">${esc(j.slot)}</span></td><td>${esc(j.staff || '-')}${j.note ? `<br><span class="mu sm">${esc(j.note)}</span>` : ''}</td>
    <td class="sm">${PAY[j.pay_method]}<br>${j.paid >= j.total ? '<span class="badge ok">Đã thu đủ</span>' : 'Còn ' + fmt(j.total - j.paid)}</td>
    <td>${badge(JOB_ST, j.status)}</td><td><div class="acts">${a.join('')}</div></td></tr>`;
  }).join('') || empty(7, 'Chưa có công việc. Công việc được tạo khi xuất kho đơn giao hàng.')}</tbody></table></div>`;
};
A.openOrder = (k) => go('orders', { order: k });
A.assignJob = (id) => openForm({
  title: 'Gán nhân viên cho ' + id,
  fields: [{ name: 'staff', label: 'Nhân viên giao lắp', type: 'select', options: STAFF.map((s) => [s, s]) }],
  onSubmit: (v) => api('PUT', '/api/jobs/' + id, { status: 'ASSIGNED', staff: v.staff }),
});
A.jobStep = (k) => { const [id, status] = k.split('|'); act(() => api('PUT', '/api/jobs/' + id, { status })); };
A.jobDone = (id) => openForm({
  title: 'Hoàn tất ' + id, submit: 'Hoàn tất',
  fields: [{ name: 'note', label: 'Ghi chú (đã lắp đặt, khách ký nhận...)', value: 'Đã giao và lắp đặt, khách ký nhận' }],
  onSubmit: (v) => api('PUT', '/api/jobs/' + id, { status: 'DONE', note: v.note }),
});
A.jobFail = (id) => openForm({
  title: 'Giao thất bại ' + id, submit: 'Ghi nhận', danger: true,
  fields: [{ name: 'note', label: 'Lý do', type: 'textarea', value: 'Khách hẹn lại' }],
  onSubmit: (v) => api('PUT', '/api/jobs/' + id, { status: 'FAILED', note: v.note }),
});

/* ====================== HẬU MÃI ====================== */
const CASE_NEXT = { OPEN: [['RECEIVED', 'Đã nhận máy'], ['REJECTED', 'Từ chối']], RECEIVED: [['INSPECTING', 'Kiểm tra']], INSPECTING: [['RESOLVED', 'Xử lý xong'], ['REJECTED', 'Từ chối']] };
V.aftersales = async () => {
  const rows = await GET('/api/cases');
  return `<h2>Hậu mãi: đổi trả & bảo hành</h2>
  <div class="note">Đổi trả trong 15 ngày kể từ khi hoàn tất đơn. Khi đổi trả được xử lý xong, serial về kho cách ly và hệ thống tự lập đề nghị hoàn tiền.</div>
  <div class="toolbar"><span class="sp"></span>${btn('newCase', '', '+ Lập phiếu')}</div>
  <div class="card tw"><table><thead><tr><th>Phiếu</th><th>Loại</th><th>Serial / sản phẩm</th><th>Khách / đơn</th><th>Mô tả lỗi</th><th>Kết quả</th><th>Trạng thái</th><th></th></tr></thead><tbody>
  ${rows.map((c) => `<tr><td><b>${esc(c.id)}</b><br><span class="mu sm">${day(c.created_at)}</span></td><td>${KIND[c.kind]}</td>
    <td>${esc(c.sn)}<br><span class="mu sm">${esc(c.sku_name)}</span></td><td>${esc(c.cust_name || '')}<br><span class="mu sm">${esc(c.order_code || '')}</span></td>
    <td class="sm">${esc(c.issue)}</td><td class="sm">${esc(c.resolution)}</td><td>${badge(CASE_ST, c.status)}</td>
    <td><div class="acts">${(CASE_NEXT[c.status] || []).map(([s, l]) => btn('caseStep', c.id + '|' + s, l, s === 'REJECTED' ? 's' : '')).join('')}
    ${btn('editCase', c.id, 'Sửa', 's')}${c.status === 'OPEN' ? btn('delCase', c.id, 'Xóa', 'd') : ''}</div></td></tr>`).join('') || empty(8)}
  </tbody></table></div>`;
};
A.newCase = (sn = '') => openForm({
  title: 'Lập phiếu hậu mãi', submit: 'Lập phiếu',
  fields: [
    { name: 'sn', label: 'Serial / IMEI', value: typeof sn === 'string' ? sn : '' },
    { name: 'kind', label: 'Loại', type: 'select', options: Object.entries(KIND), value: 'WARRANTY' },
    { name: 'issue', label: 'Mô tả lỗi / yêu cầu của khách', type: 'textarea' },
  ],
  onSubmit: async (v) => { const j = await api('POST', '/api/cases', v); setView('aftersales'); return j; },
});
A.caseStep = (k) => {
  const [id, status] = k.split('|');
  if (status === 'RESOLVED' || status === 'REJECTED') {
    return openForm({
      title: (status === 'RESOLVED' ? 'Xử lý xong ' : 'Từ chối ') + id, danger: status === 'REJECTED',
      fields: [{ name: 'resolution', label: 'Kết quả xử lý', type: 'textarea', value: status === 'RESOLVED' ? '' : 'Lỗi do người dùng, không thuộc phạm vi' }],
      onSubmit: (v) => api('PUT', '/api/cases/' + id, { status, resolution: v.resolution }),
    });
  }
  act(() => api('PUT', '/api/cases/' + id, { status }));
};
A.editCase = async (id) => {
  const c = (await GET('/api/cases')).find((x) => x.id === id);
  openForm({
    title: 'Sửa ' + id,
    fields: [{ name: 'issue', label: 'Mô tả lỗi', type: 'textarea', value: c.issue }, { name: 'resolution', label: 'Kết quả xử lý', type: 'textarea', value: c.resolution }],
    onSubmit: (v) => api('PUT', '/api/cases/' + id, v),
  });
};
A.delCase = (id) => confirmBox('Xóa phiếu ' + id, 'Phiếu mới mở sẽ bị xóa hẳn.', () => api('DELETE', '/api/cases/' + id), 'Xóa');

/* ====================== THU TIỀN & HOÀN ====================== */
V.payments = async () => {
  const [pays, refs] = await Promise.all([GET('/api/payments'), GET('/api/refunds')]);
  return `<h2>Thu tiền & hoàn tiền</h2>
  <div class="card"><div class="toolbar"><h3 style="margin:0">Đề nghị hoàn tiền</h3><span class="sp"></span>${btn('newRefund', '', '+ Lập đề nghị hoàn')}</div>
  <div class="tw"><table><thead><tr><th>Mã</th><th>Đơn</th><th>Khách</th><th class="r">Số tiền</th><th>Lý do</th><th>Trạng thái</th><th></th></tr></thead><tbody>
  ${refs.map((r) => `<tr><td><b>${esc(r.id)}</b><br><span class="mu sm">${ts(r.t)}</span></td><td><a href="#" data-a="openOrder" data-k="${esc(r.order_code)}">${esc(r.order_code)}</a></td>
    <td>${esc(r.cust_name)}</td><td class="r">${fmt(r.amount)}</td><td class="sm">${esc(r.reason)}</td><td>${badge(REF_ST, r.status)}</td>
    <td><div class="acts">${r.status === 'REQUESTED' ? btn('refundSet', r.id + '|DONE', 'Duyệt & chi', 'g') + btn('refundSet', r.id + '|REJECTED', 'Từ chối', 's') + btn('delRefund', r.id, 'Xóa', 'd') : ''}</div></td></tr>`).join('') || empty(7)}
  </tbody></table></div></div>
  <div class="card"><h3 style="margin-top:0">Phiếu thu</h3><div class="tw"><table><thead><tr><th>Mã</th><th>Thời gian</th><th>Đơn</th><th>Khách</th><th>Hình thức</th><th class="r">Số tiền</th><th>Ghi chú</th><th></th></tr></thead><tbody>
  ${pays.map((p) => `<tr><td><b>${esc(p.id)}</b></td><td>${ts(p.t)}</td><td><a href="#" data-a="openOrder" data-k="${esc(p.order_code)}">${esc(p.order_code)}</a></td><td>${esc(p.cust_name)}</td>
    <td>${PAY[p.method] || esc(p.method)}</td><td class="r">${fmt(p.amount)}</td><td class="sm">${esc(p.note)}</td><td>${btn('delPay', p.id, 'Hủy phiếu', 'd')}</td></tr>`).join('') || empty(8)}
  </tbody></table></div></div>`;
};
A.newRefund = (code = '') => openForm({
  title: 'Lập đề nghị hoàn tiền', submit: 'Lập đề nghị',
  fields: [
    { name: 'order_code', label: 'Mã đơn', value: typeof code === 'string' ? code : '' },
    { name: 'amount', label: 'Số tiền hoàn', type: 'number' },
    { name: 'reason', label: 'Lý do', type: 'textarea' },
  ],
  onSubmit: (v) => api('POST', '/api/refunds', { ...v, order_code: v.order_code.toUpperCase(), amount: Number(v.amount) }),
});
A.refundSet = (k) => { const [id, status] = k.split('|'); act(() => api('PUT', '/api/refunds/' + id, { status })); };
A.delRefund = (id) => confirmBox('Xóa ' + id, 'Xóa đề nghị hoàn tiền chưa xử lý.', () => api('DELETE', '/api/refunds/' + id), 'Xóa');
A.delPay = (id) => confirmBox('Hủy phiếu thu ' + id, 'Số đã thu của đơn sẽ giảm tương ứng.', () => api('DELETE', '/api/payments/' + id), 'Hủy phiếu');

/* ====================== GIÁ & VOUCHER ====================== */
V.pricing = async () => {
  const [skus, vs] = await Promise.all([loadSkus(), GET('/api/vouchers')]);
  return `<h2>Giá & khuyến mại</h2>
  <div class="card"><div class="toolbar"><h3 style="margin:0">Voucher</h3><span class="sp"></span>${btn('newVoucher', '', '+ Thêm voucher')}</div>
  <div class="tw"><table><thead><tr><th>Mã</th><th>Giảm</th><th>Đơn tối thiểu</th><th>Đã dùng</th><th>Mô tả</th><th>Trạng thái</th><th></th></tr></thead><tbody>
  ${vs.map((v) => `<tr><td><b>${esc(v.code)}</b></td><td>${v.type === 'AMT' ? fmt(v.value) : v.value + '%' + (v.max_disc ? ' (tối đa ' + fmt(v.max_disc) + ')' : '')}</td>
    <td>${fmt(v.min_total)}</td><td>${v.used} / ${v.limit_uses}</td><td class="sm">${esc(v.descr)}</td><td>${v.active ? '<span class="badge ok">Đang bật</span>' : '<span class="badge er">Đã tắt</span>'}</td>
    <td><div class="acts">${btn('editVoucher', v.code, 'Sửa', 's')}${btn('delVoucher', v.code, 'Xóa', 'd')}</div></td></tr>`).join('') || empty(7)}
  </tbody></table></div></div>
  <div class="card"><h3 style="margin-top:0">Bảng giá</h3><p class="mu sm">Đổi giá chỉ áp dụng cho đơn tạo sau đó; đơn đã tạo giữ nguyên giá cũ.</p><div class="tw"><table><thead><tr><th>Mã</th><th>Tên</th><th class="r">Giá hiện tại</th><th>Giá mới</th><th></th></tr></thead><tbody>
  ${skus.map((s) => `<tr><td><b>${esc(s.code)}</b></td><td>${esc(s.name)}</td><td class="r">${fmt(s.price)}</td>
    <td><input type="number" min="0" id="price_${s.id}" value="${s.price}" style="width:140px"></td><td>${btn('savePrice', s.id, 'Lưu giá', 's')}</td></tr>`).join('')}
  </tbody></table></div></div>`;
};
function voucherForm(v) {
  openForm({
    title: v.code ? 'Sửa voucher ' + v.code : 'Thêm voucher',
    fields: [
      { name: 'code', label: 'Mã', value: v.code, readonly: !!v.code },
      { name: 'type', label: 'Loại giảm', type: 'select', options: [['AMT', 'Số tiền cố định'], ['PCT', 'Phần trăm']], value: v.type || 'AMT' },
      { name: 'value', label: 'Giá trị (đ hoặc %)', type: 'number', value: v.value },
      { name: 'max_disc', label: 'Giảm tối đa (đ, cho loại %)', type: 'number', value: v.max_disc ?? 0, show: (x) => x.type === 'PCT' },
      { name: 'min_total', label: 'Đơn tối thiểu (đ)', type: 'number', value: v.min_total ?? 0 },
      { name: 'limit_uses', label: 'Số lượt tối đa', type: 'number', value: v.limit_uses ?? 100 },
      { name: 'descr', label: 'Mô tả', value: v.descr },
      { name: 'active', label: 'Đang bật', type: 'checkbox', value: v.active ?? 1 },
    ],
    onSubmit: (x) => {
      const body = { ...x, value: Number(x.value), max_disc: Number(x.max_disc || 0), min_total: Number(x.min_total), limit_uses: Number(x.limit_uses) };
      return v.code ? api('PUT', '/api/vouchers/' + v.code, body) : api('POST', '/api/vouchers', body);
    },
  });
}
A.newVoucher = () => voucherForm({});
A.editVoucher = async (code) => voucherForm((await GET('/api/vouchers')).find((v) => v.code === code));
A.delVoucher = (code) => confirmBox('Xóa voucher ' + code, 'Nếu voucher đã được dùng trong đơn thì chỉ tắt, không xóa.', () => api('DELETE', '/api/vouchers/' + code), 'Xóa');
A.savePrice = (id) => {
  const s = ui.cache.skus.find((x) => x.id === Number(id));
  const price = Number($('#price_' + id).value);
  act(() => api('PUT', '/api/skus/' + id, { ...s, price }));
};

/* ====================== BÁO CÁO ====================== */
V.reports = async () => {
  const r = await GET('/api/reports');
  const maxSold = Math.max(1, ...r.sold.map((x) => x.qty));
  return `<h2>Báo cáo quản trị</h2>
  <div class="kpi"><div><span class="mu sm">Doanh thu (đơn hoàn tất, trừ hoàn)</span><b>${fmt(r.revenue)}</b></div>
  <div><span class="mu sm">Đơn hoàn tất</span><b>${r.done_orders}</b></div><div><span class="mu sm">Tổng đã thu</span><b>${fmt(r.collected)}</b></div>
  <div><span class="mu sm">Đã hoàn</span><b>${fmt(r.refunded)}</b></div><div><span class="mu sm">Chờ hoàn</span><b>${fmt(r.pending_refund)}</b></div>
  <div><span class="mu sm">Phiếu hậu mãi đang mở</span><b>${r.open_cases}</b></div></div>
  <div class="two" style="margin-top:14px"><div class="card"><h3 style="margin-top:0">Số lượng bán theo SKU</h3>
  <table><tbody>${r.sold.map((x) => `<tr><td style="width:40%">${esc(x.name)}</td><td><div class="bar" style="width:${(x.qty / maxSold) * 100}%"></div></td><td class="r">${x.qty}</td><td class="r">${fmt(x.amount)}</td></tr>`).join('') || empty(4)}</tbody></table></div>
  <div class="card"><h3 style="margin-top:0">Đơn theo trạng thái</h3><table><tbody>${r.by_status.map((x) => `<tr><td>${badge(ORDER_ST, x.status)}</td><td class="r">${x.c}</td></tr>`).join('') || empty(2)}</tbody></table></div></div>
  <div class="card"><h3 style="margin-top:0">Tồn kho theo SKU</h3><div class="tw"><table><thead><tr><th>Mã</th><th>Tên</th><th class="r">Tồn kho bán</th><th class="r">Đang giữ cho đơn</th><th class="r">Cách ly / trả về</th></tr></thead><tbody>
  ${r.stock.map((s) => `<tr><td>${esc(s.code)}</td><td>${esc(s.name)}</td><td class="r">${s.on_hand}</td><td class="r">${s.reserved}</td><td class="r">${s.quarantine}</td></tr>`).join('')}</tbody></table></div></div>`;
};

/* ====================== NHẬT KÝ ====================== */
V.audit = async () => {
  const rows = await GET('/api/audit');
  return `<h2>Nhật ký thao tác</h2><div class="card tw"><table><thead><tr><th>Thời gian</th><th>Người dùng</th><th>Thao tác</th><th>Đối tượng</th><th>Chi tiết</th></tr></thead><tbody>
  ${rows.map((a) => `<tr><td>${ts(a.t)}</td><td>${esc(a.usr)}</td><td><code>${esc(a.act)}</code></td><td>${esc(a.obj)}</td><td class="sm">${esc(a.detail)}</td></tr>`).join('') || empty(5)}</tbody></table></div>`;
};

/* ====================== TRA CỨU BẢO HÀNH ====================== */
V.qr = async () => {
  let result = '';
  if (ui.q.qr) {
    try {
      const w = await GET('/api/warranty/' + encodeURIComponent(ui.q.qr));
      result = `<div class="card"><h3 style="margin-top:0">${esc(w.sku_name)} <span class="mu">(${esc(w.sku_code)})</span></h3>
      <p>Serial: <b>${esc(w.sn)}</b> · ${badge(SER_ST, w.status)} · ${esc(META.wh[w.wh] || w.wh)}${w.order_code ? ` · Đơn <a href="#" data-a="openOrder" data-k="${esc(w.order_code)}">${esc(w.order_code)}</a>` : ''}</p>
      <p>${w.warranty_end ? `Bảo hành ${w.warranty_months} tháng, đến <b>${day(w.warranty_end)}</b> ${w.in_warranty ? '<span class="badge ok">Còn bảo hành</span>' : '<span class="badge er">Hết bảo hành</span>'}` : '<span class="mu">Chưa bán nên chưa kích hoạt bảo hành</span>'}</p>
      ${w.status === 'SOLD' ? btn('caseFromSn', w.sn, '🔧 Lập phiếu hậu mãi') : ''}
      <h3>Lịch sử thiết bị</h3><ul class="tl sm">${w.hist.map((h) => `<li><span class="mu">${ts(h.t)}</span> - ${esc(h.txt)}</li>`).join('')}</ul>
      ${w.cases.length ? `<h3>Phiếu hậu mãi</h3><ul class="tl sm">${w.cases.map((c) => `<li>${esc(c.id)} - ${KIND[c.kind]} - ${badge(CASE_ST, c.status)} - ${esc(c.issue)}</li>`).join('')}</ul>` : ''}</div>`;
    } catch (e) {
      result = `<div class="card alert">${esc(errText(e))}</div>`;
    }
  }
  return `<h2>Tra cứu bảo hành theo Serial / IMEI</h2><p class="mu">Giả lập quét mã QR dán trên sản phẩm. Thử: SNTV0004, 356938030001.</p>
  <form class="toolbar" id="qrForm"><input name="sn" placeholder="Nhập hoặc quét serial..." value="${esc(ui.q.qr || '')}"><button class="b" type="submit">Tra cứu</button></form>${result}`;
};
V.qr.after = () => {
  $('#qrForm').addEventListener('submit', (e) => { e.preventDefault(); ui.q.qr = e.target.elements.sn.value.trim(); render(); });
};
A.caseFromSn = (sn) => A.newCase(sn);

/* ====================== SỰ KIỆN CHUNG ====================== */
document.addEventListener('click', (e) => {
  const g = e.target.closest('[data-go]');
  if (g) return go(g.dataset.go);
  const t = e.target.closest('[data-tab]');
  if (t) { ui.q[t.dataset.tab] = t.dataset.k; return render(); }
  const a = e.target.closest('[data-a]');
  if (a && !a.disabled && A[a.dataset.a]) {
    e.preventDefault();
    A[a.dataset.a](a.dataset.k);
  }
});
let qTimer;
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.q !== undefined) {
    ui.q[el.dataset.q] = el.value;
    clearTimeout(qTimer);
    const pos = el.selectionStart;
    qTimer = setTimeout(async () => {
      await render();
      const again = document.querySelector(`[data-q="${el.dataset.q}"]`);
      if (again && again.tagName === 'INPUT') { again.focus(); again.setSelectionRange(pos, pos); }
    }, el.tagName === 'SELECT' ? 0 : 300);
  }
  if (el.dataset.pos !== undefined) {
    ui.pos[el.dataset.pos] = el.value;
    if (el.dataset.pos === 'mode' && el.value !== 'DELIVERY' && ui.pos.pay_method === 'COD') ui.pos.pay_method = 'CASH';
    if (el.tagName === 'SELECT' || el.dataset.pos === 'voucher') {
      const keep = el.dataset.pos;
      const pos = el.selectionStart;
      refreshCart();
      const again = document.querySelector(`[data-pos="${keep}"]`);
      if (again && again.tagName === 'INPUT') { again.focus(); again.setSelectionRange(pos, pos); }
    }
  }
  if (el.dataset.cartqty !== undefined) {
    const c = ui.cart.find((x) => x.sku_id === Number(el.dataset.cartqty));
    const n = Math.max(1, parseInt(el.value, 10) || 1);
    if (c) c.qty = n;
    clearTimeout(qTimer);
    qTimer = setTimeout(render, 400);
  }
});

/* ====================== ĐĂNG NHẬP & KHỞI ĐỘNG ====================== */
function showLogin() {
  $('#login').classList.remove('hide');
  $('#lu').focus();
}
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  try {
    await api('POST', '/api/auth/login', { username: $('#lu').value.trim(), password: $('#lp').value });
    $('#lp').value = '';
    $('#login').classList.add('hide');
    start();
  } catch (err) {
    $('#loginErr').textContent = err.message;
  }
});
$('#logout').addEventListener('click', async () => {
  await api('POST', '/api/auth/logout').catch(() => {});
  showLogin();
});
async function start() {
  const me = await api('GET', '/api/auth/me');
  $('#who').textContent = '👤 ' + me.data.user;
  META = await GET('/api/meta');
  const h = location.hash.slice(1);
  if (VIEWS[h]) ui.view = h;
  render();
}
window.addEventListener('hashchange', () => {
  const h = location.hash.slice(1);
  if (VIEWS[h] && h !== ui.view) { closeModals(); ui.view = h; render(); }
});
start().catch(() => showLogin());
