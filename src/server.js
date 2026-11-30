const express = require("express");
const session = require("express-session");
const path = require("node:path");
const { db } = require("./db");

const app = express();
const PORT = process.env.PORT || 3000;

// За прокси (Render, NGINX) считать соединение HTTPS — нужно для
// корректной работы сессий и безопасных куки.
app.set("trust proxy", 1);

// Секрет сессий: на проде задаётся переменной окружения SESSION_SECRET.
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) {
  console.warn("⚠️  Не задан SESSION_SECRET — использую временный секрет. На проде обязательно задайте SESSION_SECRET!");
}

app.use(express.json({ limit: "200kb" }));
app.use(express.urlencoded({ extended: true }));
app.use(
  session({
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
app.post("/api/bookings", (req, res) => {
  const { name, phone, date, time, tour = "", guests = 1, comment = "" } = req.body || {};
  if (!name || !phone || !date || !time) {
    return res.status(400).json({ ok: false, error: "Заполните имя, телефон, дату и время" });
  }
  const slot = date + "|" + time;
  const busy = db
    .prepare("SELECT id FROM bookings WHERE date = ? AND time = ? AND status IN ('new','confirmed')")
    .get(date, time);
  if (busy) {
    return res.status(409).json({ ok: false, error: "Этот слот уже занят" });
  }
  const info = db
    .prepare("INSERT INTO bookings (name, phone, date, time, tour, guests, comment) VALUES (?,?,?,?,?,?,?)")
    .run(name, phone, date, time, tour, guests, comment);
  console.log(`Новая бронь #${info.lastInsertRowid}: ${date} ${time} — ${name}`);
  res.json({ ok: true, id: Number(info.lastInsertRowid) });
});

// Создать отзыв (в статусе pending — на модерацию).
app.post("/api/reviews", (req, res) => {
  const { name, route = "", message } = req.body || {};
  if (!name || !message) {
    return res.status(400).json({ ok: false, error: "Заполните имя и отзыв" });
  }
  const info = db
    .prepare("INSERT INTO reviews (name, route, message) VALUES (?,?,?)")
    .run(name.trim(), route.trim(), message.trim());
  res.json({ ok: true, id: Number(info.lastInsertRowid) });
});

// ── Админка: авторизация ───────────────────────────────────────

function requireAuth(req, res, next) {
  if (req.session && req.session.admin) return next();
  return res.status(401).json({ ok: false, error: "Не авторизован" });
}

app.post("/api/admin/login", (req, res) => {
  const { username, password } = req.body || {};
  const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username || "");
  if (!user || !require("./db").verifyPassword(password || "", user.password_hash)) {
    return res.status(401).json({ ok: false, error: "Неверный логин или пароль" });
  }
  req.session.admin = { id: user.id, username: user.username };
  res.json({ ok: true });
});

app.post("/api/admin/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get("/api/admin/me", requireAuth, (req, res) => {
  res.json({ ok: true, admin: req.session.admin });
});

// ── Админка: данные ────────────────────────────────────────────

app.get("/api/admin/bookings", requireAuth, (req, res) => {
  res.json(db.prepare("SELECT * FROM bookings ORDER BY date DESC, time DESC").all());
});

app.post("/api/admin/bookings/:id/status", requireAuth, (req, res) => {
  const { status } = req.body || {};
  if (!["new", "confirmed", "cancelled", "done"].includes(status)) {
    return res.status(400).json({ ok: false, error: "Неверный статус" });
  }
  db.prepare("UPDATE bookings SET status = ? WHERE id = ?").run(status, req.params.id);
  res.json({ ok: true });
});

app.delete("/api/admin/bookings/:id", requireAuth, (req, res) => {
  db.prepare("DELETE FROM bookings WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

app.get("/api/admin/reviews", requireAuth, (req, res) => {
  res.json(db.prepare("SELECT * FROM reviews ORDER BY created_at DESC").all());
});

app.post("/api/admin/reviews/:id/status", requireAuth, (req, res) => {
  const { status } = req.body || {};
  if (!["pending", "published", "hidden"].includes(status)) {
    return res.status(400).json({ ok: false, error: "Неверный статус" });
  }
  db.prepare("UPDATE reviews SET status = ? WHERE id = ?").run(status, req.params.id);
  res.json({ ok: true });
});

app.delete("/api/admin/reviews/:id", requireAuth, (req, res) => {
  db.prepare("DELETE FROM reviews WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

app.get("/api/admin/settings", requireAuth, (req, res) => {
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

app.post("/api/admin/settings", requireAuth, (req, res) => {
  const { key, value } = req.body || {};
  if (!key) return res.status(400).json({ ok: false, error: "Нет ключа" });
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

app.listen(PORT, () => {
  console.log(`KatunTrek запущен: http://localhost:${PORT}`);
  console.log(`Админка: http://localhost:${PORT}/admin`);
});