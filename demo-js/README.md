# Demo siêu thị điện máy (Node.js)

Bản demo chạy được của [prototype/prototype.html](../prototype/prototype.html), viết lại bằng JavaScript:

- Máy chủ: Node.js + Express.
- Dữ liệu: SQLite qua `sql.js` (WebAssembly), không cần cài cơ sở dữ liệu riêng và không cần biên dịch native.
- Giao diện: HTML/JS thuần, dùng lại CSS của prototype.

Dữ liệu được lưu vào file `data/dienmay.sqlite`, nên tắt server đi bật lại vẫn còn. Chỉ có **một tài khoản quản trị**, dùng được mọi chức năng.

## Chạy

Yêu cầu Node.js 18 trở lên.

```bash
cd demo-js
npm install
npm start          # http://localhost:3000
```

| Lệnh | Tác dụng |
|---|---|
| `npm start` | Chạy server. Lần đầu sẽ tự tạo dữ liệu mẫu. |
| `npm run reset` | Xóa dữ liệu cũ, tạo lại dữ liệu mẫu rồi chạy server. |
| `npm test` | Chạy 39 bước kiểm thử API trên một DB tạm (không đụng tới dữ liệu thật). |

**Tài khoản demo:** `admin` / `admin123`.

Có thể đổi cấu hình qua biến môi trường:

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `PORT` | `3000` | Cổng chạy server |
| `ADMIN_USER` | `admin` | Tên đăng nhập |
| `ADMIN_PASSWORD` | `admin123` | Mật khẩu |
| `SESSION_SECRET` | chuỗi demo | Khóa ký cookie phiên |
| `DB_FILE` | `data/dienmay.sqlite` | Đường dẫn file dữ liệu |

Khi deploy phải đặt lại `ADMIN_PASSWORD` và `SESSION_SECRET`.

## Màn hình và thao tác

| Màn hình | Thao tác |
|---|---|
| 🧾 Bán hàng (POS) | Chọn sản phẩm vào giỏ, nhập thông tin khách, chọn nhận tại quầy hoặc giao & lắp, áp voucher, tạo đơn |
| 📋 Đơn hàng | Lọc và tìm đơn, xem chi tiết. Các thao tác: xác nhận, sửa (đơn chờ xác nhận sửa được cả giỏ hàng), hủy, thu tiền, khách nhận hàng, lập hoàn tiền, xóa đơn đã hủy |
| 📤 Xuất kho | Chọn serial cho từng dòng của đơn đã xác nhận rồi chốt xuất (hàng không có serial thì trừ tồn theo số lượng) |
| 🛍 Sản phẩm | Thêm/sửa/xóa SKU. SKU đã phát sinh dữ liệu thì khi xóa chỉ chuyển sang ngừng kinh doanh |
| 🏭 Kho & Serial | Nhập serial (một mã hoặc cả lô), đổi kho/trạng thái, xóa serial nhập nhầm, xem lịch sử |
| 📥 Mua hàng (PO) | Thêm/sửa/xóa PO nháp, duyệt, hủy, nhận hàng (nhập serial hoặc để hệ thống tự sinh) |
| 🚚 Giao & lắp | Gán nhân viên, bắt đầu giao, hoàn tất hoặc báo thất bại rồi gán lại, thu COD |
| 🔧 Hậu mãi | Lập/sửa/xóa phiếu đổi trả hoặc bảo hành, chuyển trạng thái xử lý |
| 💰 Thu tiền & hoàn | Danh sách phiếu thu (hủy được), đề nghị hoàn tiền (lập, duyệt, từ chối, xóa) |
| 🏷 Giá & voucher | Thêm/sửa/xóa voucher, sửa giá bán |
| 📊 Báo cáo | Doanh thu, số lượng bán, tồn kho, đơn theo trạng thái |
| 🕮 Nhật ký | Mọi thao tác ghi đều được lưu lại |
| 🔳 Tra cứu bảo hành | Nhập serial để xem hạn bảo hành, lịch sử thiết bị, lập phiếu hậu mãi |

## Luồng demo gợi ý

1. **Bán hàng:** thêm tivi, chọn "Giao & lắp tận nhà", khu vực Cầu Giấy, thanh toán COD, voucher `GIAM500K`, rồi **Tạo đơn**.
2. **Đơn hàng:** bấm **Xác nhận**, sau đó **Xuất kho** để chọn serial và chốt.
3. **Giao & lắp:** gán nhân viên → bắt đầu giao. Bấm **Hoàn tất** sẽ bị chặn vì chưa thu COD. Bấm **Thu COD** rồi **Hoàn tất**, đơn chuyển sang Hoàn tất.
4. **Tra cứu bảo hành:** nhập serial vừa bán → **Lập phiếu hậu mãi** loại Đổi trả. Xử lý phiếu đến "Xử lý xong" thì serial về kho cách ly và có đề nghị hoàn tiền ở màn **Thu tiền & hoàn**.
5. **Mua hàng:** duyệt PO0001 → **Nhận hàng**, tồn tủ lạnh tăng thêm 3.

## Quy tắc nghiệp vụ giữ lại từ prototype

- Tồn bán được = tồn trong kho bán (W1, W2) trừ phần đang giữ cho các đơn chưa xuất kho. Không cho đặt quá số này.
- Serial được chuẩn hóa (chữ hoa, bỏ khoảng trắng, `-`, `_`, `.`) và không được trùng. Khi nhập lô, chỉ cần một mã lỗi là cả lô bị từ chối.
- Voucher kiểm tra giá trị đơn tối thiểu và số lượt dùng. Hủy đơn thì trả lại lượt.
- Phí giao 150.000 đ, cộng thêm 200.000 đ cho mỗi sản phẩm cần lắp đặt.
- Đơn chuyển khoản phải thu đủ tiền mới xác nhận được. Đơn COD phải thu đủ mới hoàn tất giao được.
- Đơn đã xuất kho thì không hủy được nữa, phải đi qua quy trình đổi trả.
- Đơn chỉ hoàn tất khi đã giao (hoặc khách đã nhận) **và** đã thu đủ tiền.
- Hủy đơn đã thu tiền thì tự lập đề nghị hoàn. Số tiền hoàn không vượt quá số đã thu.
- Đổi trả trong vòng 15 ngày. Bảo hành tính theo số tháng của SKU, bắt đầu từ ngày hoàn tất đơn.

**Đã lược bỏ so với prototype:** phân quyền nhiều vai trò, chatbot, tra cứu đơn bằng OTP, giả lập callback cổng thanh toán, thời hạn giữ hàng 15 phút, giới hạn số đơn mỗi ca giao.

## Định dạng API

Mọi API nằm dưới `/api` và đều phải đăng nhập, trừ `POST /api/auth/login`.

```json
{ "ok": true,  "msg": "Đã tạo đơn DH0003", "data": { ... } }
{ "ok": false, "code": "OUT_OF_STOCK", "msg": "\"iPhone 15 128GB\" chỉ còn 2 có thể bán", "errors": [{ "field": "...", "message": "..." }] }
```

| HTTP | Các mã lỗi |
|---|---|
| 400 | `VALIDATION_ERROR`, `BUSINESS_RULE_VIOLATION`, `VOUCHER_INVALID`, `PAYMENT_MISMATCH`, `MALFORMED_REQUEST` |
| 401 | `UNAUTHORIZED`, `INVALID_CREDENTIALS` |
| 404 | `NOT_FOUND`, `ENDPOINT_NOT_FOUND` |
| 409 | `CONFLICT`, `OUT_OF_STOCK`, `DUPLICATE_SERIAL`, `DATA_INTEGRITY_VIOLATION` |

## Cấu trúc thư mục

```
demo-js/
├─ src/
│  ├─ server.js          Express, đăng nhập, xử lý lỗi tập trung
│  ├─ db.js              Schema SQLite, truy vấn, transaction, ghi file
│  ├─ seed.js            Dữ liệu mẫu (lấy theo prototype)
│  ├─ domain.js          Hằng số và quy tắc nghiệp vụ dùng chung
│  └─ routes/
│     ├─ catalog.js      SKU, serial, voucher, tra cứu bảo hành
│     ├─ orders.js       Đơn hàng, xuất kho, thu tiền, hoàn tiền
│     └─ operations.js   Giao lắp, PO, hậu mãi, báo cáo, nhật ký
├─ public/               Giao diện (index.html, app.js, app.css)
└─ test/smoke.js         Kiểm thử API
```

**Lưu ý:** `sql.js` giữ toàn bộ DB trong bộ nhớ và ghi ra file sau mỗi request làm thay đổi dữ liệu. Cách này đủ cho demo và một máy chủ đơn lẻ. Nếu dùng thật, nên chuyển sang `better-sqlite3` hoặc PostgreSQL.
