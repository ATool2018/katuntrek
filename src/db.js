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
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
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

// Первый запуск: создать администратора admin / admin123 (сменить при входе).
function ensureAdmin() {
  const row = db.prepare("SELECT COUNT(*) AS n FROM users").get();
  if (row.n === 0) {
    db.prepare("INSERT INTO users (username, password_hash) VALUES (?, ?)").run(
      "admin",
      hashPassword("admin123")
    );
    console.log("Создан администратор по умолчанию: admin / admin123");
  }
}
ensureAdmin();

// Стартовые данные: тарифы и контакты (если пусто).
function seedContent() {
  const get = db.prepare("SELECT value FROM settings WHERE key = ?");
  const set = db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  );

  if (!get.get("tours")) {
    set.run(
      "tours",
      JSON.stringify([
        { id: "standard", title: "Стандарт", duration: "60 минут", price: "2 500 ₽", seats: "до 4 человек", desc: "Классическая прогулка по Катуни — основные виды и брызги." },
        { id: "prime", title: "Прайм", duration: "90 минут", price: "4 500 ₽", seats: "до 4 человек", desc: "Больше маршрут, дальше вверх по реке, лучше виды." },
        { id: "fishing", title: "Рыбалка", duration: "120 минут", price: "6 500 ₽", seats: "до 3 человек", desc: "Прогулка с рыбалкой в тихих местах Катуни." }
      ])
    );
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

module.exports = { db, hashPassword, verifyPassword };