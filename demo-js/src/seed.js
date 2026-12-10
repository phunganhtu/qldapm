'use strict';
/* Dữ liệu mẫu, lấy theo hàm seed() của prototype/prototype.html. */
const DAY = 864e5;

function seed({ run, get, nextCode }) {
  const now = Date.now();
  const skus = [
    ['TV-SONY-65', 'Tivi Sony 65" 4K X90L', 'Tivi', 18900000, 1, 1, '📺', 24, 0],
    ['TL-SS-380', 'Tủ lạnh Samsung Inverter 380L', 'Tủ lạnh', 12500000, 1, 1, '🧊', 24, 0],
    ['IP15-128', 'iPhone 15 128GB', 'Điện thoại', 19990000, 1, 0, '📱', 12, 0],
    ['MG-LG-9', 'Máy giặt LG 9kg', 'Máy giặt', 9800000, 1, 1, '🧺', 24, 0],
    ['NCD-PH-4', 'Nồi chiên không dầu Philips', 'Gia dụng', 2490000, 0, 0, '🍟', 12, 30],
    ['DH-DK-1', 'Điều hòa Daikin 1HP', 'Điều hòa', 10900000, 1, 1, '❄️', 24, 0],
  ];
  const id = {};
  for (const [code, name, cat, price, ser, inst, icon, wm, qty] of skus) {
    run(`INSERT INTO sku(code,name,cat,price,has_serial,need_install,icon,warranty_months,stock_qty)
         VALUES(?,?,?,?,?,?,?,?,?)`, [code, name, cat, price, ser, inst, icon, wm, qty]);
    id[code] = get('SELECT id FROM sku WHERE code = ?', [code]).id;
  }

  const addSerial = (sn, sku, wh, status, days, txt) => {
    run('INSERT INTO serial(sn,sku_id,wh,status,created_at) VALUES(?,?,?,?,?)', [sn, id[sku], wh, status, now - days * DAY]);
    run('INSERT INTO serial_hist(sn,t,txt) VALUES(?,?,?)', [sn, now - days * DAY, txt]);
  };
  const batch = (sku, pre, n, wh) => {
    for (let i = 1; i <= n; i++) addSerial(pre + String(i).padStart(4, '0'), sku, wh, 'IN_STOCK', 20, 'Nhập kho ' + wh);
  };
  batch('TV-SONY-65', 'SNTV', 4, 'W1');
  batch('TV-SONY-65', 'SNTW', 2, 'W2');
  batch('TL-SS-380', 'SNTL', 3, 'W1');
  batch('IP15-128', '35693803', 3, 'W1');
  batch('MG-LG-9', 'SNMG', 2, 'W1');
  batch('DH-DK-1', 'SNDH', 2, 'W2');
  addSerial('SNTV9999', 'TV-SONY-65', 'W3', 'QUARANTINE', 5, 'Nhập lỗi - cách ly');

  const vouchers = [
    ['GIAM500K', 'AMT', 500000, 0, 10000000, 100, 'Giảm 500.000đ cho đơn từ 10 triệu'],
    ['GIAM5', 'PCT', 5, 1000000, 2000000, 100, 'Giảm 5% tối đa 1 triệu, đơn từ 2 triệu'],
    ['CUOICUNG', 'AMT', 200000, 0, 1000000, 1, 'Chỉ còn 1 lượt'],
  ];
  for (const v of vouchers) {
    run('INSERT INTO voucher(code,type,value,max_disc,min_total,limit_uses,descr) VALUES(?,?,?,?,?,?,?)', v);
  }

  /* Hai đơn đã hoàn tất để có dữ liệu cho hậu mãi và báo cáo. */
  const doneOrder = (sn, sku, price, days) => {
    const code = nextCode('DH');
    const t = now - days * DAY;
    run(`INSERT INTO orders(code,channel,cust_name,cust_phone,mode,pay_method,gross,disc,fee,total,paid,status,del_status,created_at,done_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [code, 'POS', 'Khách lẻ', '0911111111', 'PICKUP', 'CASH', price, 0, 0, price, price, 'DONE', 'PICKED_UP', t, t]);
    run('INSERT INTO order_line(order_code,sku_id,qty,price,serials) VALUES(?,?,?,?,?)', [code, id[sku], 1, price, sn]);
    run('INSERT INTO order_hist(order_code,t,txt) VALUES(?,?,?)', [code, t, 'Bán tại quầy (dữ liệu mẫu)']);
    run('INSERT INTO payment(id,order_code,amount,method,t) VALUES(?,?,?,?,?)', [nextCode('TT'), code, price, 'CASH', t]);
    run("UPDATE serial SET status='SOLD', order_code=? WHERE sn=?", [code, sn]);
    run('INSERT INTO serial_hist(sn,t,txt) VALUES(?,?,?)', [sn, t, 'Bán theo đơn ' + code]);
  };
  doneOrder('SNTV0004', 'TV-SONY-65', 18900000, 3);
  doneOrder('356938030001', 'IP15-128', 19990000, 40);

  const po = nextCode('PO');
  run('INSERT INTO po(code,supplier,wh,status,note,created_at) VALUES(?,?,?,?,?,?)', [po, 'Samsung VN', 'W1', 'DRAFT', 'Bổ sung tủ lạnh', now - DAY]);
  run('INSERT INTO po_line(po_code,sku_id,qty,cost) VALUES(?,?,?,?)', [po, id['TL-SS-380'], 3, 10500000]);

  run("INSERT INTO audit(t,usr,act,obj,detail) VALUES(?,?,?,?,?)", [now, 'Hệ thống', 'seed', 'db', 'Khởi tạo dữ liệu mẫu']);
}

module.exports = { seed };
