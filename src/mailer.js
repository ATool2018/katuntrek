// Отправка email через Resend API (https://resend.com).
// Ключ задаётся переменной окружения RESEND_API_KEY; отправитель — RESEND_FROM
// (по умолчанию onboarding@resend.dev). Если ключ не задан, письма не отправляются.

const RESEND_API_KEY = process.env.RESEND_API_KEY || "";
const RESEND_FROM = process.env.RESEND_FROM || "KatunTrek <onboarding@resend.dev>";

function sendEmail({ to, subject, text, html }) {
  if (!RESEND_API_KEY) {
    console.log("Resend не настроен (нет RESEND_API_KEY) — письмо не отправлено:", subject);
    return Promise.resolve({ skipped: true });
  }
  const body = { from: RESEND_FROM, to, subject, text };
  if (html) body.html = html;
  return fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + RESEND_API_KEY
    },
    body: JSON.stringify(body)
  }).then(async (res) => {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error("Resend: " + (data.message || res.status));
    }
    return data;
  });
}

// Письмо-подтверждение о приёмe брони.
function sendBookingConfirmation(b) {
  const text = [
    `Здравствуйте, ${b.name}!`,
    "",
    "Мы получили вашу заявку на прогулку на аэролодке.",
    "",
    `• Дата: ${b.date}`,
    `• Время: ${b.time}`,
    b.tour ? `• Формат: ${b.tour}` : "",
    b.guests ? `• Гостей: ${b.guests}` : "",
    "",
    "Мы свяжемся с вами в ближайшее время для подтверждения брони. Если появятся вопросы — просто ответьте на это письмо.",
    "",
    "С уважением, команда Alligator"
  ].filter(Boolean).join("\n");

  const esc = (s) => String(s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  const html = [
    "<div style=\"font-family:Arial,sans-serif;max-width:520px;margin:0 auto;color:#0b1622;line-height:1.45;\">",
    "<h2 style=\"color:#0b1622;\">Заявка на прогулку принята</h2>",
    `<p>Здравствуйте, <b>${esc(b.name)}</b>!</p>`,
    "<p>Мы получили вашу заявку на прогулку на аэролодке.</p>",
    "<table style=\"border-collapse:collapse;\">",
    `<tr><td style=\"padding:4px 12px 4px 0;color:#5a6b7a;\">Дата</td><td style=\"padding:4px 0;\"><b>${esc(b.date)}</b></td></tr>`,
    `<tr><td style=\"padding:4px 12px 4px 0;color:#5a6b7a;\">Время</td><td style=\"padding:4px 0;\"><b>${esc(b.time)}</b></td></tr>`,
    b.tour ? `<tr><td style=\"padding:4px 12px 4px 0;color:#5a6b7a;\">Формат</td><td style=\"padding:4px 0;\"><b>${esc(b.tour)}</b></td></tr>` : "",
    b.guests ? `<tr><td style=\"padding:4px 12px 4px 0;color:#5a6b7a;\">Гостей</td><td style=\"padding:4px 0;\"><b>${esc(b.guests)}</b></td></tr>` : "",
    "</table>",
    "<p>Мы свяжемся с вами в ближайшее время для подтверждения брони.</p>",
    "<p style=\"color:#5a6b7a;\">С уважением, команда <b>Alligator</b></p>",
    "</div>"
  ].filter(Boolean).join("");

  return sendEmail({
    to: b.email,
    subject: "Заявка на прогулку — Alligator (" + b.date + " " + b.time + ")",
    text,
    html
  });
}

module.exports = { sendEmail, sendBookingConfirmation };