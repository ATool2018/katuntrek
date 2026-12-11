const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");

// На Amvera постоянное хранилище монтируется в /data; локально — папка data/.
// Если /data существует или задана переменная DATA_DIR — используем её.
const DATA_DIR = process.env.DATA_DIR || (fs.existsSync("/data") ? "/data" : path.join(__dirname, "..", "data"));
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, "katuntrek.db"));

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT DEFAULT '',
    date TEXT NOT NULL,
    time TEXT NOT NULL,
    tour TEXT DEFAULT '',
    guests INTEGER DEFAULT 1,
    comment TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    route TEXT DEFAULT '',
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- Сессии (в БД вместо MemoryStore: переживают перезапуск, не текут по памяти).
  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    expires INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires);
`);

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return salt + ":" + hash;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(":");
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(password, salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(test, "hex"));
}

// Миграции схемы: добавляет недостающие колонки в существующие таблицы.
function migrateSchema() {
  const tableCols = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  // bookings.email — для email-подтверждений клиенту.
  const bc = tableCols("bookings");
  if (!bc.includes("email")) {
    db.exec("ALTER TABLE bookings ADD COLUMN email TEXT DEFAULT ''");
  }
}

// Первый запуск: создать администратора admin / admin123 (сменить при входе).
// Админу, созданному с паролем по умолчанию, ставим флаг принудительной смены.
function ensureAdmin() {
  const row = db.prepare("SELECT COUNT(*) AS n FROM users").get();
  if (row.n === 0) {
    db.prepare("INSERT INTO users (username, password_hash, must_change_password) VALUES (?, ?, 1)").run(
      "admin",
      hashPassword("admin123")
    );
    console.log("Создан администратор по умолчанию: admin / admin123 (требуется смена пароля при входе)");
  } else {
    // Миграция существующей БД: добавить колонку, если её не было, и пометить
    // админа с паролем по умолчанию для смены.
    const cols = db.prepare("PRAGMA table_info(users)").all().map((c) => c.name);
    if (!cols.includes("must_change_password")) {
      db.exec("ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0");
    }
    const def = db
      .prepare("SELECT id FROM users WHERE username = 'admin' AND password_hash = ?")
      .get(hashPassword("admin123"));
    if (def) {
      db.prepare("UPDATE users SET must_change_password = 1 WHERE id = ?").run(def.id);
      console.log("⚠️  Админ использует пароль по умолчанию admin123 — требуется смена при входе");
    }
  }
}
ensureAdmin();
migrateSchema();

// Стартовые данные: тарифы и контакты (если пусто).
function seedContent() {
  const get = db.prepare("SELECT value FROM settings WHERE key = ?");
  const set = db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  );

  // Стартовый набор тарифов. Если тарифы ещё не созданы — задаём список;
  // если созданы (в т.ч. старый набор) — не перетираем, но добавляем
  // отсутствующие услуги (например, Трансфер), чтобы они появились на сайте.
  const DEFAULT_TOURS = [
    { id: "express", title: "Экспресс", duration: "30 минут", price: "2 500 ₽", seats: "до 4 человек", desc: "Размяться и почувствовать скорость: быстрый выезд вдоль берега." },
    { id: "standard", title: "Стандарт", duration: "60 минут", price: "4 500 ₽", seats: "до 6 человек", desc: "Закатный рейс или прогулка по воде с остановками — самый популярный формат." },
    { id: "prime", title: "Прайм", duration: "90 минут", price: "6 500 ₽", seats: "до 6 человек", desc: "Выход к островам с высадкой и пикником — полноценное приключение." },
    { id: "transfer", title: "Трансфер", duration: "по маршруту", price: "от 1 500 ₽", seats: "до 4 человек", desc: "Встреча и доставка до точки старта на аэролодке — разместим по вашему маршруту." }
  ];
  const existingTours = get.get("tours");
  if (!existingTours) {
    set.run("tours", JSON.stringify(DEFAULT_TOURS));
  } else {
    try {
      const current = JSON.parse(existingTours.value);
      if (Array.isArray(current)) {
        const ids = current.map((t) => t.id);
        DEFAULT_TOURS.forEach((t) => {
          if (ids.indexOf(t.id) === -1) current.push(t);
        });
        // Обновляем, только если добавили что-то новое.
        if (current.length > ids.length) set.run("tours", JSON.stringify(current));
      }
    } catch {
      // Повреждённое значение — перезаписываем стартовым набором.
      set.run("tours", JSON.stringify(DEFAULT_TOURS));
    }
  }
  if (!get.get("contacts")) {
    set.run(
      "contacts",
      JSON.stringify({
        phoneDisplay: "+7 (983) 583-48-97",
        phoneHref: "tel:+79835834897"
      })
    );
  }
}
seedContent();

// Стартовые отзывы: реальные, уже прошедшие модерацию на старом сайте.
// Добавляем только если этих имён ещё нет (чтобы не дублировать).
function seedReviews() {
  const ins = db.prepare("INSERT INTO reviews (name, route, message, status) VALUES (?,?,?,?)");
  const has = db.prepare("SELECT COUNT(*) AS n FROM reviews WHERE name = ?");
  const seeds = [
    ["Аркадий", "Стандарт — 60 минут", "Было очень здорово!", "published"],
    ["Анатолий Александрович", "Прайм — 90 минут", "Очень понравилось!", "published"],
    ["Афанасий", "Рыбалка", "Рыбалка была шикарная!!!", "published"]
  ];
  seeds.forEach(function (s) {
    if (has.get(s[0]).n === 0) ins.run(s[0], s[1], s[2], s[3]);
  });
}
seedReviews();

// SQLite-хранилище сессий для express-session.
// Таблица sessions уже создана выше; здесь реализуем методы store.
class SessionStore extends require("express-session").Store {
  get(sid, cb) {
    try {
      const row = db.prepare("SELECT data, expires FROM sessions WHERE sid = ?").get(sid);
      if (!row) return cb(null, null);
      if (row.expires && row.expires < Date.now()) {
        db.prepare("DELETE FROM sessions WHERE sid = ?").run(sid);
        return cb(null, null);
      }
      cb(null, JSON.parse(row.data));
    } catch (err) {
      cb(err);
    }
  }
  set(sid, sess, cb) {
    const expires = sess && sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : (Date.now() + 1000 * 60 * 60 * 24);
    try {
      db.prepare(
        "INSERT INTO sessions (sid, data, expires) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET data = excluded.data, expires = excluded.expires"
      ).run(sid, JSON.stringify(sess), expires);
      cb && cb(null);
    } catch (err) {
      cb && cb(err);
    }
  }
  destroy(sid, cb) {
    try {
      db.prepare("DELETE FROM sessions WHERE sid = ?").run(sid);
      cb && cb(null);
    } catch (err) {
      cb && cb(err);
    }
  }
  touch(sid, sess, cb) {
    // Обновляем только время жизни, чтобы сессия не истекала при активности.
    const expires = sess && sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : null;
    if (!expires) { cb && cb(null); return; }
    try {
      db.prepare("UPDATE sessions SET expires = ? WHERE sid = ?").run(expires, sid);
      cb && cb(null);
    } catch (err) {
      cb && cb(err);
    }
  }
}

module.exports = { db, hashPassword, verifyPassword, SessionStore };