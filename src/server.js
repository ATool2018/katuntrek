const express = require("express");
const session = require("express-session");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { db, hashPassword, verifyPassword, SessionStore } = require("./db");
const { sendBookingConfirmation } = require("./mailer");

const app = express();
const PORT = process.env.PORT || 3000;

// ── Хелперы безопасности ───────────────────────────────────────

// Простейший in-memory rate limiter: не больше `limit` вызовов с одного IP
// за окно `windowMs`. Не подходит для нескольких воркеров, но для этого
// проекта (один процесс Node) достаточно.
function rateLimit({ windowMs = 60000, max = 20 }) {
  const hits = new Map();
  return (req, res, next) => {
    const key = (req.ip || "unknown") + ":" + req.path;
    const now = Date.now();
    const bucket = hits.get(key) || [];
    const fresh = bucket.filter((t) => now - t < windowMs);
    if (fresh.length >= max) {
      res.set("Retry-After", Math.ceil(windowMs / 1000));
      return res.status(429).json({ ok: false, error: "Слишком много запросов. Подождите минутку и попробуйте снова." });
    }
    fresh.push(now);
    hits.set(key, fresh);
    next();
  };
}

// Санитизация и проверка строк: отбрасываем NUL-байты, ограничиваем длину.
function cleanString(value, maxLen) {
  if (typeof value !== "string") return "";
  return value.replace(/\u0000/g, "").trim().slice(0, maxLen);
}

// Валидация формата даты YYYY-MM-DD и времени HH:MM.
function isDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
}
function isTime(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}
function isPhone(value) {
  return /^\+?\d{10,15}$/.test(value.replace(/[\s()-]/g, ""));
}
function isEmail(value) {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim());
}
// Начало текущего дня в UTC+0 (для сравнения дат брони). Серверная дата;
// бронь на сегодня и позже допустима.
function todayISO() {
  const t = new Date();
  return t.getFullYear() + "-" + String(t.getMonth() + 1).padStart(2, "0") + "-" + String(t.getDate()).padStart(2, "0");
}
function isPositiveInt(value, max) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= (max || 100);
}

// Security-заголовки: защита от clickjacking, MIME-sniffing, XSS.
function securityHeaders(req, res, next) {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer"
  });
  // CSP включаем только при явном флаге: на проде отключить инлайн-скрипты непросто.
  if (process.env.CSP === "1") {
    res.set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; script-src 'self'");
  }
  next();
}

// За прокси (Render, NGINX) считать соединение HTTPS — нужно для
// корректной работы сессий и безопасных куки.
app.set("trust proxy", 1);

// Секрет сессий: на проде задаётся переменной окружения SESSION_SECRET.
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) {
  console.warn("⚠️  Не задан SESSION_SECRET — использую временный секрет. На проде обязательно задайте SESSION_SECRET!");
}

app.use(express.json({ limit: "6mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(
  session({
    store: new SessionStore(),
    secret: SESSION_SECRET || "katuntrek-dev-secret",
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: "auto",
      sameSite: "lax",
      maxAge: 1000 * 60 * 60 * 8
    }
  })
);

// Security-заголовки для всех ответов.
app.use(securityHeaders);

// Статика (публичные файлы фронта).
app.use(express.static(path.join(__dirname, "..", "public")));

// ── Публичные API ──────────────────────────────────────────────

// Готовые данные сайта: тарифы, контакты, опубликованные отзывы, брони.
const settingsOf = (key) => {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  try {
    return row ? JSON.parse(row.value) : null;
  } catch {
    return row ? row.value : null;
  }
};

app.get("/api/site", (req, res) => {
  res.json({
    tours: settingsOf("tours"),
    contacts: settingsOf("contacts"),
    pageTexts: settingsOf("pageTexts"),
    routes: settingsOf("routes"),
    gallery: settingsOf("gallery"),
    reviews: db
      .prepare("SELECT name, route, message FROM reviews WHERE status = 'published' ORDER BY created_at DESC")
      .all()
  });
});

// Свободные слоты: все даты+время, занятые — только подтверждённые брони.
app.get("/api/slots", (req, res) => {
  const busy = db
    .prepare("SELECT date, time FROM bookings WHERE status IN ('new','confirmed')")
    .all()
    .map((b) => b.date + "|" + b.time);
  res.json({ busy });
});

// Создать бронь.
app.post("/api/bookings", rateLimit({ windowMs: 60000, max: 10 }), (req, res) => {
  const name = cleanString(req.body && req.body.name, 100);
  const phone = cleanString(req.body && req.body.phone, 30);
  const email = cleanString(req.body && req.body.email, 100);
  const date = cleanString(req.body && req.body.date, 10);
  const time = cleanString(req.body && req.body.time, 5);
  const tour = cleanString(req.body && req.body.tour, 100);
  const comment = cleanString(req.body && req.body.comment, 1000);
  const guests = isPositiveInt(req.body && req.body.guests, 20)
    ? Number(req.body.guests)
    : 1;

  if (!name) return res.status(400).json({ ok: false, error: "Укажите имя" });
  if (!isPhone(phone)) return res.status(400).json({ ok: false, error: "Укажите корректный телефон" });
  if (!date || !isDate(date)) return res.status(400).json({ ok: false, error: "Укажите корректную дату" });
  if (date < todayISO()) return res.status(400).json({ ok: false, error: "Дата не может быть раньше сегодняшнего дня" });
  if (!time || !isTime(time)) return res.status(400).json({ ok: false, error: "Укажите корректное время" });
  if (email && !isEmail(email)) return res.status(400).json({ ok: false, error: "Укажите корректный email" });

  const slot = date + "|" + time;
  const busy = db
    .prepare("SELECT id FROM bookings WHERE date = ? AND time = ? AND status IN ('new','confirmed')")
    .get(date, time);
  if (busy) {
    return res.status(409).json({ ok: false, error: "Этот слот уже занят" });
  }
  const info = db
    .prepare("INSERT INTO bookings (name, phone, email, date, time, tour, guests, comment) VALUES (?,?,?,?,?,?,?,?)")
    .run(name, phone, email, date, time, tour, guests, comment);
  console.log(`Новая бронь #${info.lastInsertRowid}: ${date} ${time} — ${name}${email ? " (" + email + ")" : ""}`);
  // Email-подтверждение клиенту (если указан и настроено отправка).
  if (email) {
    sendBookingConfirmation({ id: Number(info.lastInsertRowid), name, email, phone, date, time, tour, guests })
      .catch((err) => console.error("Ошибка отправки подтверждения:", err.message || err));
  }
  res.json({ ok: true, id: Number(info.lastInsertRowid) });
});

// Создать отзыв (в статусе pending — на модерацию).
app.post("/api/reviews", rateLimit({ windowMs: 60000, max: 5 }), (req, res) => {
  const name = cleanString(req.body && req.body.name, 100);
  const route = cleanString(req.body && req.body.route, 100);
  const message = cleanString(req.body && req.body.message, 2000);
  if (!name) return res.status(400).json({ ok: false, error: "Укажите имя" });
  if (!message) return res.status(400).json({ ok: false, error: "Напишите отзыв" });
  const info = db
    .prepare("INSERT INTO reviews (name, route, message) VALUES (?,?,?)")
    .run(name, route, message);
  res.json({ ok: true, id: Number(info.lastInsertRowid) });
});

// ── Админка: авторизация ───────────────────────────────────────

function requireAuth(req, res, next) {
  if (req.session && req.session.admin) return next();
  return res.status(401).json({ ok: false, error: "Не авторизован" });
}

// Авторизация, требующая уже сменённого пароля (не по умолчанию).
function requireAuthAndChanged(req, res, next) {
  if (!(req.session && req.session.admin)) {
    return res.status(401).json({ ok: false, error: "Не авторизован" });
  }
  const user = db.prepare("SELECT must_change_password FROM users WHERE id = ?").get(req.session.admin.id);
  if (user && user.must_change_password) {
    return res.status(403).json({ ok: false, error: "Требуется смена пароля", mustChangePassword: true });
  }
  next();
}

app.post("/api/admin/login", rateLimit({ windowMs: 60000, max: 8 }), (req, res) => {
  const username = cleanString(req.body && req.body.username, 50);
  const password = String((req.body && req.body.password) || "");
  if (!username || !password) {
    return res.status(400).json({ ok: false, error: "Укажите логин и пароль" });
  }
  const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ ok: false, error: "Неверный логин или пароль" });
  }
  // Защита от фиксации сессии: новый sid при входе.
  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ ok: false, error: "Ошибка входа" });
    req.session.admin = { id: user.id, username: user.username };
    res.json({ ok: true, mustChangePassword: !!user.must_change_password });
  });
});

app.post("/api/admin/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get("/api/admin/me", requireAuth, (req, res) => {
  res.json({ ok: true, admin: req.session.admin });
});

// Смена пароля (доступно сразу после входа, проверяет текущий пароль).
app.post("/api/admin/password", requireAuth, rateLimit({ windowMs: 60000, max: 5 }), (req, res) => {
  const current = String((req.body && req.body.current) || "");
  const nextPass = String((req.body && req.body.password) || "");
  if (nextPass.length < 8) {
    return res.status(400).json({ ok: false, error: "Новый пароль должен быть не короче 8 символов" });
  }
  if (!req.session.admin) return res.status(401).json({ ok: false, error: "Не авторизован" });
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.session.admin.id);
  if (!user) return res.status(401).json({ ok: false, error: "Пользователь не найден" });
  if (!verifyPassword(current, user.password_hash)) {
    return res.status(403).json({ ok: false, error: "Неверный текущий пароль" });
  }
  db.prepare("UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?")
    .run(hashPassword(nextPass), user.id);
  res.json({ ok: true });
});

// ── Админка: данные (требуется сменённый пароль) ────────────────

app.get("/api/admin/bookings", requireAuthAndChanged, (req, res) => {
  res.json(db.prepare("SELECT * FROM bookings ORDER BY date DESC, time DESC").all());
});

// Создать бронь вручную из админки (например, по звонку).
app.post("/api/admin/bookings", requireAuthAndChanged, (req, res) => {
  const name = cleanString(req.body && req.body.name, 100);
  const phone = cleanString(req.body && req.body.phone, 30);
  const email = cleanString(req.body && req.body.email, 100);
  const date = cleanString(req.body && req.body.date, 10);
  const time = cleanString(req.body && req.body.time, 5);
  const tour = cleanString(req.body && req.body.tour, 100);
  const comment = cleanString(req.body && req.body.comment, 1000);
  const guests = isPositiveInt(req.body && req.body.guests, 20) ? Number(req.body.guests) : 1;
  const status = ["new", "confirmed", "done", "cancelled"].includes(req.body && req.body.status) ? req.body.status : "new";

  if (!name) return res.status(400).json({ ok: false, error: "Укажите имя" });
  if (!isPhone(phone)) return res.status(400).json({ ok: false, error: "Укажите корректный телефон" });
  if (!date || !isDate(date)) return res.status(400).json({ ok: false, error: "Укажите корректную дату" });
  if (date < todayISO()) return res.status(400).json({ ok: false, error: "Дата не может быть раньше сегодняшнего дня" });
  if (!time || !isTime(time)) return res.status(400).json({ ok: false, error: "Укажите корректное время" });
  if (email && !isEmail(email)) return res.status(400).json({ ok: false, error: "Укажите корректный email" });

  const busy = db
    .prepare("SELECT id FROM bookings WHERE date = ? AND time = ? AND status IN ('new','confirmed')")
    .get(date, time);
  if (busy) return res.status(409).json({ ok: false, error: "Этот слот уже занят" });

  const info = db
    .prepare("INSERT INTO bookings (name, phone, email, date, time, tour, guests, comment, status) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(name, phone, email, date, time, tour, guests, comment, status);
  console.log(`Бронь #${info.lastInsertRowid} создана из админки: ${date} ${time} — ${name}`);
  res.json({ ok: true, id: Number(info.lastInsertRowid) });
});

app.post("/api/admin/bookings/:id/status", requireAuthAndChanged, (req, res) => {
  const { status } = req.body || {};
  if (!["new", "confirmed", "cancelled", "done"].includes(status)) {
    return res.status(400).json({ ok: false, error: "Неверный статус" });
  }
  db.prepare("UPDATE bookings SET status = ? WHERE id = ?").run(status, req.params.id);
  res.json({ ok: true });
});

app.delete("/api/admin/bookings/:id", requireAuthAndChanged, (req, res) => {
  db.prepare("DELETE FROM bookings WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

app.get("/api/admin/reviews", requireAuthAndChanged, (req, res) => {
  res.json(db.prepare("SELECT * FROM reviews ORDER BY created_at DESC").all());
});

app.post("/api/admin/reviews/:id/status", requireAuthAndChanged, (req, res) => {
  const { status } = req.body || {};
  if (!["pending", "published", "hidden"].includes(status)) {
    return res.status(400).json({ ok: false, error: "Неверный статус" });
  }
  db.prepare("UPDATE reviews SET status = ? WHERE id = ?").run(status, req.params.id);
  res.json({ ok: true });
});

app.delete("/api/admin/reviews/:id", requireAuthAndChanged, (req, res) => {
  db.prepare("DELETE FROM reviews WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

app.get("/api/admin/settings", requireAuthAndChanged, (req, res) => {
  const rows = db.prepare("SELECT key, value FROM settings").all();
  const out = {};
  rows.forEach((r) => {
    try {
      out[r.key] = JSON.parse(r.value);
    } catch {
      out[r.key] = r.value;
    }
  });
  res.json(out);
});

app.post("/api/admin/settings", requireAuthAndChanged, (req, res) => {
  const { key, value } = req.body || {};
  if (!key || !["tours", "contacts", "pageTexts", "routes", "gallery"].includes(key)) {
    return res.status(400).json({ ok: false, error: "Неизвестный ключ настроек" });
  }
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(key, JSON.stringify(value));
  res.json({ ok: true });
});

// Флаг «админ» для фронта страницы админки (не API).
app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "..", "public", "admin.html"));
});

app.get("/admin/check", (req, res) => {
  res.json({ ok: true, admin: !!(req.session && req.session.admin) });
});

// ── Загрузка фото в галерею ───────────────────────────────────
// Принимает { dataUrl, alt }. Декодирует base64 и сохраняет файл
// в public/img/uploaded/, возвращает относительный src. Доступно админу.
function uploadImage(req, res) {
  const { dataUrl, alt = "" } = req.body || {};
  if (!dataUrl || typeof dataUrl !== "string" || dataUrl.indexOf("data:") !== 0) {
    return res.status(400).json({ ok: false, error: "Некорректное изображение" });
  }
  const m = dataUrl.match(/^data:([a-zA-Z0-9/+-]+);base64,(.+)$/s);
  if (!m) return res.status(400).json({ ok: false, error: "Поддерживаются только base64-изображения" });
  const extMap = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp" };
  const ext = extMap[m[1]];
  if (!ext) return res.status(400).json({ ok: false, error: "Формат изображения не поддерживается" });
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > 5 * 1024 * 1024) return res.status(400).json({ ok: false, error: "Файл больше 5 МБ" });

  const uploadDir = path.join(__dirname, "..", "public", "img", "uploaded");
  fs.mkdirSync(uploadDir, { recursive: true });
  const filename = "img_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8) + "." + ext;
  fs.writeFileSync(path.join(uploadDir, filename), buf);
  const src = "img/uploaded/" + filename;
  res.json({ ok: true, src: src, alt: alt });
}
app.post("/api/admin/upload", requireAuthAndChanged, uploadImage);

app.listen(PORT, () => {
  console.log(`KatunTrek запущен: http://localhost:${PORT}`);
  console.log(`Админка: http://localhost:${PORT}/admin`);
});