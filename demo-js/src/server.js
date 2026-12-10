'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const db = require('./db');
const { AppError } = require('./domain');

const PORT = Number(process.env.PORT || 3000);
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123'; // giá trị demo, đổi khi deploy
const SESSION_SECRET = process.env.SESSION_SECRET || 'demo-session-secret-doi-khi-deploy';

function createApp() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', maxAge: 8 * 3600e3 },
  }));

  /* Định dạng trả về thống nhất cho mọi API. */
  app.use((req, res, next) => {
    res.ok = (data, msg = 'Thành công', status = 200) => res.status(status).json({ ok: true, msg, data });
    next();
  });

  /* Ghi DB ra file sau mỗi request làm thay đổi dữ liệu. */
  app.use((req, res, next) => {
    if (req.method !== 'GET') res.on('finish', () => db.persist());
    next();
  });

  /* ---------- Đăng nhập (một tài khoản quản trị) ---------- */
  const same = (a, b) => {
    const x = Buffer.from(String(a)), y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  app.post('/api/auth/login', (req, res) => {
    const { username, password } = req.body || {};
    if (!same(username || '', ADMIN_USER) || !same(password || '', ADMIN_PASSWORD)) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Sai tên đăng nhập hoặc mật khẩu');
    }
    req.session.regenerate((err) => {
      if (err) return res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', msg: 'Không tạo được phiên đăng nhập' });
      req.session.user = 'Quản trị';
      res.ok({ user: req.session.user }, 'Đăng nhập thành công');
    });
  });
  app.post('/api/auth/logout', (req, res) => req.session.destroy(() => res.ok(null, 'Đã đăng xuất')));
  app.get('/api/auth/me', (req, res) => {
    if (!req.session.user) throw new AppError(401, 'UNAUTHORIZED', 'Chưa đăng nhập');
    res.ok({ user: req.session.user });
  });

  /* Mọi API còn lại bắt buộc đăng nhập. */
  app.use('/api', (req, res, next) => {
    if (!req.session.user) throw new AppError(401, 'UNAUTHORIZED', 'Chưa đăng nhập hoặc phiên đã hết hạn');
    req.user = req.session.user;
    next();
  });
  app.use('/api', require('./routes/catalog'));
  app.use('/api', require('./routes/orders'));
  app.use('/api', require('./routes/operations'));
  app.use('/api', (req, res) => {
    throw new AppError(404, 'ENDPOINT_NOT_FOUND', `Không có API ${req.method} ${req.originalUrl}`);
  });

  app.use(express.static(path.join(__dirname, '..', 'public')));

  /* ---------- Xử lý lỗi tập trung ---------- */
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof AppError) {
      return res.status(err.status).json({ ok: false, code: err.code, msg: err.message, errors: err.errors });
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ ok: false, code: 'MALFORMED_REQUEST', msg: 'Body JSON sai định dạng' });
    }
    if (/constraint/i.test(err.message || '')) {
      return res.status(409).json({ ok: false, code: 'DATA_INTEGRITY_VIOLATION', msg: 'Dữ liệu vi phạm ràng buộc (trùng mã hoặc đang được tham chiếu)' });
    }
    console.error(err);
    res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', msg: 'Lỗi hệ thống, vui lòng thử lại sau' });
  });
  return app;
}

if (require.main === module) {
  const reset = process.argv.includes('--reset');
  db.init({ reset }).then(() => {
    createApp().listen(PORT, () => {
      console.log(`Demo siêu thị điện máy: http://localhost:${PORT}`);
      console.log(`Dữ liệu: ${db.DB_FILE}${reset ? ' (đã tạo lại dữ liệu mẫu)' : ''}`);
    });
  });
}

module.exports = { createApp };
