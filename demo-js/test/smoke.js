'use strict';
/*
 * Kiểm thử nhanh toàn bộ API trên một DB tạm: chạy `npm test`.
 * Đi qua các luồng thêm/sửa/xóa chính và các quy tắc nghiệp vụ.
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const assert = require('assert');

const tmp = path.join(os.tmpdir(), 'dienmay-smoke-' + process.pid + '.sqlite');
process.env.DB_FILE = tmp;
const db = require('../src/db');
const { createApp } = require('../src/server');

let base, cookie = '';
let passed = 0;
async function call(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  return { status: res.status, ...(await res.json()) };
}
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ✓', name);
  } catch (e) {
    console.error('  ✗', name, '\n   ', e.message);
    process.exitCode = 1;
  }
}
const expectOk = (r, status = 200) => assert.strictEqual(r.status, status, `${r.status} ${r.code || ''} ${r.msg}`);
const expectErr = (r, status, code) => {
  assert.strictEqual(r.status, status, `mong đợi ${status} nhưng nhận ${r.status} (${r.msg})`);
  if (code) assert.strictEqual(r.code, code);
};

(async () => {
  await db.init({ reset: true });
  const server = createApp().listen(0);
  base = 'http://127.0.0.1:' + server.address().port;
  const ctx = {};

  console.log('Đăng nhập');
  await step('chưa đăng nhập bị chặn 401', async () => expectErr(await call('GET', '/api/skus'), 401, 'UNAUTHORIZED'));
  await step('sai mật khẩu 401', async () => expectErr(await call('POST', '/api/auth/login', { username: 'admin', password: 'x' }), 401, 'INVALID_CREDENTIALS'));
  await step('đăng nhập đúng', async () => expectOk(await call('POST', '/api/auth/login', { username: 'admin', password: 'admin123' })));

  console.log('Sản phẩm');
  await step('danh sách có 6 SKU mẫu, tồn đúng', async () => {
    const r = await call('GET', '/api/skus');
    expectOk(r);
    assert.strictEqual(r.data.length, 6);
    const tv = r.data.find((s) => s.code === 'TV-SONY-65');
    assert.strictEqual(tv.on_hand, 5); // 6 serial trong kho bán, 1 đã bán (SNTV0004)
    ctx.tv = tv.id;
    ctx.ncd = r.data.find((s) => s.code === 'NCD-PH-4').id;
    ctx.ip = r.data.find((s) => s.code === 'IP15-128').id;
  });
  await step('thêm SKU', async () => {
    const r = await call('POST', '/api/skus', { code: 'loa-jbl-1', name: 'Loa JBL', cat: 'Gia dụng', price: 3000000, has_serial: false, stock_qty: 5 });
    expectOk(r, 201);
    assert.strictEqual(r.data.code, 'LOA-JBL-1');
    ctx.loa = r.data.id;
  });
  await step('trùng mã SKU 409', async () => expectErr(await call('POST', '/api/skus', { code: 'LOA-JBL-1', name: 'x', cat: 'x', price: 1 }), 409, 'CONFLICT'));
  await step('thiếu trường 400 có chi tiết', async () => {
    const r = await call('POST', '/api/skus', { code: 'A' });
    expectErr(r, 400, 'VALIDATION_ERROR');
    assert.ok(r.errors && r.errors.length);
  });
  await step('sửa SKU', async () => {
    const r = await call('PUT', '/api/skus/' + ctx.loa, { code: 'LOA-JBL-1', name: 'Loa JBL Flip', cat: 'Gia dụng', price: 3200000, stock_qty: 5 });
    expectOk(r);
    assert.strictEqual(r.data.price, 3200000);
  });
  await step('xóa SKU chưa dùng → xóa hẳn', async () => {
    expectOk(await call('DELETE', '/api/skus/' + ctx.loa));
    expectErr(await call('GET', '/api/skus/' + ctx.loa), 404);
  });
  await step('xóa SKU đã có serial → chỉ ngừng kinh doanh', async () => {
    const id = (await call('POST', '/api/skus', { code: 'TMP-1', name: 'Tạm', cat: 'Tivi', price: 1, has_serial: true })).data.id;
    expectOk(await call('POST', '/api/serials', { sku_id: id, wh: 'W1', serials: 'TMPSN0001' }), 201);
    expectOk(await call('DELETE', '/api/serials/TMPSN0001'));
    expectOk(await call('POST', '/api/serials', { sku_id: id, wh: 'W1', serials: 'TMPSN0002' }), 201);
    expectOk(await call('DELETE', '/api/skus/' + id));
    assert.strictEqual((await call('GET', '/api/skus/' + id)).data.status, 'INACTIVE');
  });

  console.log('Serial');
  await step('nhập lô có mã trùng → từ chối cả lô', async () => {
    const r = await call('POST', '/api/serials', { sku_id: ctx.tv, wh: 'W1', serials: 'SNTVNEW1\nSNTV0001\nsntv-new1' });
    expectErr(r, 409, 'DUPLICATE_SERIAL');
    assert.strictEqual(r.errors.length, 2);
    expectErr(await call('GET', '/api/warranty/SNTVNEW1'), 404);
  });
  await step('nhập lô hợp lệ (chuẩn hóa chữ hoa, bỏ gạch)', async () => {
    const r = await call('POST', '/api/serials', { sku_id: ctx.tv, wh: 'W2', serials: 'sntv-new1, SNTV NEW2' });
    expectOk(r, 201);
    assert.deepStrictEqual(r.data, ['SNTVNEW1', 'SNTVNEW2']);
  });
  await step('sửa serial sang cách ly làm giảm tồn bán', async () => {
    expectOk(await call('PUT', '/api/serials/SNTVNEW2', { wh: 'W3', status: 'QUARANTINE' }));
    assert.strictEqual((await call('GET', '/api/skus/' + ctx.tv)).data.on_hand, 6);
  });
  await step('không sửa/xóa serial đã bán', async () => {
    expectErr(await call('PUT', '/api/serials/SNTV0004', { wh: 'W1', status: 'IN_STOCK' }), 400);
    expectErr(await call('DELETE', '/api/serials/SNTV0004'), 400);
  });

  console.log('Voucher');
  await step('thêm / sửa / xóa voucher', async () => {
    expectOk(await call('POST', '/api/vouchers', { code: 'test10', type: 'PCT', value: 10, max_disc: 300000, min_total: 0, limit_uses: 5 }), 201);
    expectOk(await call('PUT', '/api/vouchers/TEST10', { type: 'PCT', value: 20, max_disc: 300000, limit_uses: 5 }));
    expectErr(await call('POST', '/api/vouchers', { code: 'TEST10', type: 'AMT', value: 1 }), 409);
    expectOk(await call('DELETE', '/api/vouchers/TEST10'));
  });

  console.log('Đơn tại quầy (nhận tại quầy)');
  await step('tạo đơn có voucher', async () => {
    const r = await call('POST', '/api/orders', {
      cust_name: 'Nguyễn Văn A', cust_phone: '0987654321', mode: 'PICKUP', pay_method: 'CASH', voucher: 'giam500k',
      lines: [{ sku_id: ctx.tv, qty: 1 }, { sku_id: ctx.ncd, qty: 2 }],
    });
    expectOk(r, 201);
    assert.strictEqual(r.data.total, 18900000 + 2 * 2490000 - 500000);
    assert.strictEqual(r.data.status, 'PENDING');
    ctx.o1 = r.data.code;
  });
  await step('số điện thoại sai 400', async () => expectErr(await call('POST', '/api/orders', { cust_name: 'A', cust_phone: '123', lines: [{ sku_id: ctx.tv, qty: 1 }] }), 400));
  await step('đặt quá tồn → OUT_OF_STOCK', async () => expectErr(await call('POST', '/api/orders', { cust_name: 'A', cust_phone: '0900000000', lines: [{ sku_id: ctx.ip, qty: 3 }] }), 409, 'OUT_OF_STOCK'));
  await step('voucher hết lượt', async () => {
    expectOk(await call('POST', '/api/orders', { cust_name: 'B', cust_phone: '0900000001', voucher: 'CUOICUNG', lines: [{ sku_id: ctx.ncd, qty: 1 }] }), 201);
    expectErr(await call('POST', '/api/orders', { cust_name: 'C', cust_phone: '0900000002', voucher: 'CUOICUNG', lines: [{ sku_id: ctx.ncd, qty: 1 }] }), 400, 'VOUCHER_INVALID');
  });
  await step('sửa giỏ hàng đơn chờ xác nhận', async () => {
    const r = await call('PUT', '/api/orders/' + ctx.o1, {
      cust_name: 'Nguyễn Văn An', cust_phone: '0987654321', mode: 'PICKUP', pay_method: 'CASH', voucher: 'GIAM500K',
      lines: [{ sku_id: ctx.tv, qty: 1 }, { sku_id: ctx.ncd, qty: 1 }],
    });
    expectOk(r);
    assert.strictEqual(r.data.total, 18900000 + 2490000 - 500000);
    assert.strictEqual(r.data.cust_name, 'Nguyễn Văn An');
  });
  await step('xác nhận → xuất kho với serial sai SKU bị chặn', async () => {
    expectOk(await call('POST', `/api/orders/${ctx.o1}/confirm`));
    const o = (await call('GET', '/api/orders/' + ctx.o1)).data;
    ctx.o1tvLine = o.lines.find((l) => l.sku_id === ctx.tv).id;
    expectErr(await call('POST', `/api/orders/${ctx.o1}/issue`, { picks: { [ctx.o1tvLine]: ['SNTL0001'] } }), 400, 'BUSINESS_RULE_VIOLATION');
  });
  await step('xuất kho đúng serial, tồn không serial giảm', async () => {
    const sug = (await call('GET', `/api/orders/${ctx.o1}/suggest`)).data;
    assert.ok(sug.find((x) => x.line_id === ctx.o1tvLine).serials.length >= 1);
    const r = await call('POST', `/api/orders/${ctx.o1}/issue`, { picks: { [ctx.o1tvLine]: ['SNTV0001'] } });
    expectOk(r);
    assert.strictEqual(r.data.status, 'IN_PROGRESS');
    assert.strictEqual((await call('GET', '/api/skus/' + ctx.ncd)).data.stock_qty, 29);
  });
  await step('không hủy được đơn đã xuất kho', async () => expectErr(await call('POST', `/api/orders/${ctx.o1}/cancel`), 400));
  await step('chưa thu đủ thì chưa cho khách nhận', async () => expectErr(await call('POST', `/api/orders/${ctx.o1}/pickup`), 400, 'PAYMENT_MISMATCH'));
  await step('thu vượt số phải thu bị chặn; thu đủ → nhận → DONE', async () => {
    const o = (await call('GET', '/api/orders/' + ctx.o1)).data;
    expectErr(await call('POST', '/api/payments', { order_code: o.code, amount: o.total + 1, method: 'CASH' }), 400, 'PAYMENT_MISMATCH');
    expectOk(await call('POST', '/api/payments', { order_code: o.code, amount: o.total, method: 'CASH' }), 201);
    const r = await call('POST', `/api/orders/${ctx.o1}/pickup`);
    expectOk(r);
    assert.strictEqual(r.data.status, 'DONE');
  });

  console.log('Đơn giao hàng + COD');
  await step('tạo đơn giao lắp, phí ship + lắp', async () => {
    const r = await call('POST', '/api/orders', {
      cust_name: 'Trần B', cust_phone: '0912345678', mode: 'DELIVERY', zone: 'Cầu Giấy', addr: '1 Xuân Thủy', slot: '2026-12-12 Sáng', pay_method: 'COD',
      lines: [{ sku_id: ctx.tv, qty: 1 }],
    });
    expectOk(r, 201);
    assert.strictEqual(r.data.fee, 150000 + 200000);
    ctx.o2 = r.data.code;
  });
  await step('xác nhận, xuất kho → sinh công việc giao', async () => {
    expectOk(await call('POST', `/api/orders/${ctx.o2}/confirm`));
    const o = (await call('GET', '/api/orders/' + ctx.o2)).data;
    expectOk(await call('POST', `/api/orders/${ctx.o2}/issue`, { picks: { [o.lines[0].id]: ['SNTW0001'] } }));
    const j = (await call('GET', '/api/jobs')).data.find((x) => x.order_code === ctx.o2);
    assert.strictEqual(j.status, 'WAITING');
    ctx.job = j.id;
  });
  await step('luồng giao: sai bước bị chặn, COD chưa thu không cho DONE', async () => {
    expectErr(await call('PUT', '/api/jobs/' + ctx.job, { status: 'DONE' }), 400);
    expectErr(await call('PUT', '/api/jobs/' + ctx.job, { status: 'ASSIGNED' }), 400, 'VALIDATION_ERROR');
    expectOk(await call('PUT', '/api/jobs/' + ctx.job, { status: 'ASSIGNED', staff: 'Tuấn' }));
    expectOk(await call('PUT', '/api/jobs/' + ctx.job, { status: 'DELIVERING' }));
    expectErr(await call('PUT', '/api/jobs/' + ctx.job, { status: 'DONE' }), 400, 'PAYMENT_MISMATCH');
  });
  await step('thu COD rồi giao xong → đơn DONE', async () => {
    const o = (await call('GET', '/api/orders/' + ctx.o2)).data;
    expectOk(await call('POST', '/api/payments', { order_code: o.code, amount: o.total, method: 'COD' }), 201);
    expectOk(await call('PUT', '/api/jobs/' + ctx.job, { status: 'DONE', note: 'Đã lắp' }));
    assert.strictEqual((await call('GET', '/api/orders/' + ctx.o2)).data.status, 'DONE');
  });

  console.log('Hủy đơn đã thu tiền → hoàn tiền');
  await step('hủy đơn đã thu → tự lập đề nghị hoàn; duyệt; xóa đơn', async () => {
    const o = (await call('POST', '/api/orders', { cust_name: 'C', cust_phone: '0900000003', pay_method: 'TRANSFER', lines: [{ sku_id: ctx.ncd, qty: 1 }] })).data;
    expectErr(await call('POST', `/api/orders/${o.code}/confirm`), 400, 'PAYMENT_MISMATCH');
    const pay = await call('POST', '/api/payments', { order_code: o.code, amount: o.total, method: 'TRANSFER' });
    expectOk(pay, 201);
    expectOk(await call('POST', `/api/orders/${o.code}/cancel`, { reason: 'Khách đổi ý' }));
    expectErr(await call('DELETE', '/api/orders/' + o.code), 400);
    const rf = (await call('GET', '/api/refunds')).data.find((x) => x.order_code === o.code);
    assert.strictEqual(rf.amount, o.total);
    expectErr(await call('POST', '/api/refunds', { order_code: o.code, amount: 1, reason: 'thêm' }), 400);
    expectOk(await call('PUT', '/api/refunds/' + rf.id, { status: 'DONE' }));
    expectOk(await call('DELETE', '/api/orders/' + o.code));
  });

  console.log('Mua hàng (PO)');
  await step('tạo, sửa, duyệt, nhận hàng (tự sinh serial)', async () => {
    const r = await call('POST', '/api/pos', { supplier: 'Sony VN', wh: 'W1', lines: [{ sku_id: ctx.tv, qty: 2, cost: 15000000 }, { sku_id: ctx.ncd, qty: 10, cost: 1800000 }] });
    expectOk(r, 201);
    const code = r.data.code;
    expectOk(await call('PUT', '/api/pos/' + code, { supplier: 'Sony Việt Nam', wh: 'W2', lines: [{ sku_id: ctx.tv, qty: 2, cost: 15500000 }, { sku_id: ctx.ncd, qty: 10, cost: 1800000 }] }));
    expectErr(await call('POST', `/api/pos/${code}/receive`), 400);
    expectOk(await call('POST', `/api/pos/${code}/approve`));
    expectErr(await call('PUT', '/api/pos/' + code, { supplier: 'x', wh: 'W1', lines: [{ sku_id: ctx.tv, qty: 1, cost: 1 }] }), 400);
    const before = (await call('GET', '/api/skus/' + ctx.tv)).data.on_hand;
    expectOk(await call('POST', `/api/pos/${code}/receive`));
    assert.strictEqual((await call('GET', '/api/skus/' + ctx.tv)).data.on_hand, before + 2);
    // 30 ban đầu - 1 đã xuất cho đơn đầu tiên + 10 nhận theo PO (đơn chưa xuất kho không trừ tồn thực)
    assert.strictEqual((await call('GET', '/api/skus/' + ctx.ncd)).data.stock_qty, 29 + 10);
    expectErr(await call('DELETE', '/api/pos/' + code), 400);
  });
  await step('xóa PO nháp', async () => {
    const code = (await call('GET', '/api/pos')).data.find((p) => p.status === 'DRAFT').code;
    expectOk(await call('DELETE', '/api/pos/' + code));
  });

  console.log('Hậu mãi');
  await step('tra cứu bảo hành', async () => {
    const r = await call('GET', '/api/warranty/sntv-0004');
    expectOk(r);
    assert.strictEqual(r.data.in_warranty, true);
  });
  await step('đổi trả quá 15 ngày bị chặn, bảo hành được', async () => {
    expectErr(await call('POST', '/api/cases', { sn: '356938030001', kind: 'RETURN', issue: 'Lỗi màn' }), 400);
    const r = await call('POST', '/api/cases', { sn: '356938030001', kind: 'WARRANTY', issue: 'Lỗi màn' });
    expectOk(r, 201);
    expectErr(await call('POST', '/api/cases', { sn: '356938030001', kind: 'WARRANTY', issue: 'lần 2' }), 409);
    expectOk(await call('DELETE', '/api/cases/' + r.data.id));
  });
  await step('đổi trả được chấp nhận → serial về cách ly + đề nghị hoàn', async () => {
    const c = (await call('POST', '/api/cases', { sn: 'SNTV0001', kind: 'RETURN', issue: 'Sọc màn hình' })).data;
    expectErr(await call('PUT', '/api/cases/' + c.id, { status: 'RESOLVED', resolution: 'x' }), 400);
    expectOk(await call('PUT', '/api/cases/' + c.id, { status: 'RECEIVED' }));
    expectOk(await call('PUT', '/api/cases/' + c.id, { status: 'INSPECTING' }));
    expectErr(await call('PUT', '/api/cases/' + c.id, { status: 'RESOLVED' }), 400, 'VALIDATION_ERROR');
    const r = await call('PUT', '/api/cases/' + c.id, { status: 'RESOLVED', resolution: 'Đồng ý trả hàng' });
    expectOk(r);
    assert.match(r.msg, /hoàn/);
    const w = (await call('GET', '/api/warranty/SNTV0001')).data;
    assert.strictEqual(w.status, 'RETURNED');
  });

  console.log('Báo cáo, nhật ký, lỗi chung');
  await step('báo cáo có doanh thu', async () => {
    const r = await call('GET', '/api/reports');
    expectOk(r);
    assert.ok(r.data.revenue > 0 && r.data.sold.length > 0 && r.data.stock.length > 0);
  });
  await step('nhật ký ghi lại thao tác', async () => assert.ok((await call('GET', '/api/audit')).data.length > 20));
  await step('API không tồn tại 404, JSON hỏng 400', async () => {
    expectErr(await call('GET', '/api/khong-co'), 404, 'ENDPOINT_NOT_FOUND');
    const res = await fetch(base + '/api/skus', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: '{x' });
    assert.strictEqual(res.status, 400);
    assert.strictEqual((await res.json()).code, 'MALFORMED_REQUEST');
  });
  await step('đăng xuất', async () => {
    expectOk(await call('POST', '/api/auth/logout'));
    expectErr(await call('GET', '/api/skus'), 401);
  });

  server.close();
  fs.rmSync(tmp, { force: true });
  console.log(process.exitCode ? '\nCÓ BƯỚC LỖI' : `\nTất cả ${passed} bước đều qua`);
})();
