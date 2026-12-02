#!/usr/bin/env node
// Finds the IMAP server for an address without a password: known mail services, DNS records of the domain,
// imap.<domain> and mail.<domain>. Each candidate is checked on port 993 with a strict certificate check.
//   node --use-system-ca probe.mjs you@company.com
import { promises as dns } from "node:dns";
import tls from "node:tls";

const address = (process.argv[2] ?? "").trim().toLowerCase();
const domain = address.split("@")[1];
if (!domain) {
  console.error("Укажите адрес: node probe.mjs you@company.com");
  process.exit(2);
}

// Public services: server and what the user has to do once.
const SERVICES = [
  { match: /(^|\.)(yandex\.(ru|com|by|kz)|ya\.ru|narod\.ru)$|yandex\.net$/, host: "imap.yandex.ru", note: "Яндекс: включите IMAP (Почта → Все настройки → Почтовые программы) и создайте пароль приложения (Яндекс ID → Безопасность → Пароли приложений → Почта)." },
  { match: /(^|\.)(mail\.ru|inbox\.ru|list\.ru|bk\.ru|internet\.ru)$|mxs\.mail\.ru$/, host: "imap.mail.ru", note: "Mail.ru: создайте пароль для внешнего приложения (Настройки → Безопасность → Пароли для внешних приложений)." },
  { match: /(^|\.)(gmail\.com|googlemail\.com)$|google\.com$|googlemail\.com$/, host: "imap.gmail.com", note: "Gmail: нужна двухэтапная проверка и пароль приложения (myaccount.google.com/apppasswords)." },
  { match: /(^|\.)(outlook\.com|hotmail\.com|live\.com)$|protection\.outlook\.com$/, host: "outlook.office365.com", note: "Outlook: вход по паролю часто выключен администратором; если не пустит — этот ящик через IMAP не подключить." },
  { match: /(^|\.)(icloud\.com|me\.com|mac\.com)$/, host: "imap.mail.me.com", note: "iCloud: нужен пароль приложения (appleid.apple.com)." },
  { match: /(^|\.)rambler\.ru$/, host: "imap.rambler.ru", note: "Рамблер: включите доступ почтовым программам в настройках." },
];
const service = (name) => SERVICES.find((s) => s.match.test(name));

function probe(host) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const socket = tls.connect({ host, port: 993, servername: host, rejectUnauthorized: true });
    const done = (r) => { clearTimeout(timer); socket.destroy(); resolve({ host, ms: Date.now() - t0, ...r }); };
    const timer = setTimeout(() => done({ ok: false, why: "не ответил за 6 с" }), 6000);
    // the greeting may name the caller's IP address: never print it
    const greeting = (d) => d.toString("utf8").split("\r\n")[0].replace(/\b\d{1,3}(\.\d{1,3}){3}\b|\b[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7}\b/gi, "…").replace(/ from …/, "").slice(0, 60);
    socket.once("data", (d) => done({ ok: true, why: greeting(d) }));
    socket.once("error", (e) => {
      const why = {
        ENOTFOUND: "такого имени нет", ECONNREFUSED: "порт 993 закрыт", CERT_HAS_EXPIRED: "сертификат просрочен",
        DEPTH_ZERO_SELF_SIGNED_CERT: "самоподписанный сертификат", SELF_SIGNED_CERT_IN_CHAIN: "сертификат не из доверенных",
        ERR_TLS_CERT_ALTNAME_INVALID: "сертификат выписан на другое имя",
      }[e.code] ?? e.code ?? e.message;
      done({ ok: false, why, code: e.code });
    });
  });
}

/** Read the certificate without trusting it, only to name why the strict check failed. Never used to connect. */
function inspect(host) {
  return new Promise((resolve) => {
    const socket = tls.connect({ host, port: 993, servername: host, rejectUnauthorized: false });
    const timer = setTimeout(() => { socket.destroy(); resolve(null); }, 6000);
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      const cert = socket.getPeerCertificate();
      const chain = socket.authorizationError ? String(socket.authorizationError) : "";
      const name = tls.checkServerIdentity(host, cert);
      socket.destroy();
      const until = cert?.valid_to ? ` (до ${new Date(cert.valid_to).toISOString().slice(0, 10)})` : "";
      if (/EXPIRED/.test(chain)) resolve(`сертификат просрочен${until}`);
      else if (/SELF_SIGNED/.test(chain)) resolve("самоподписанный сертификат");
      else if (name) resolve("сертификат выписан на другое имя");
      else if (chain) resolve(`сертификат не прошёл проверку: ${chain}`);
      else resolve(null);
    });
    socket.once("error", () => { clearTimeout(timer); resolve(null); });
  });
}

/** Strict check; a reset connection gets one retry, then the certificate is read to name the reason. */
async function check(host) {
  let r = await probe(host);
  if (!r.ok && r.code === "ECONNRESET") r = await probe(host);
  if (!r.ok && !["ENOTFOUND", "ECONNREFUSED", undefined].includes(r.code)) {
    const reason = await inspect(host);
    if (reason) r = { ...r, why: reason };
  }
  return r;
}

const candidates = [];
const add = (host, source) => { if (host && !candidates.some((c) => c.host === host)) candidates.push({ host, source }); };

const known = service(domain);
if (known) add(known.host, "известная почтовая служба");
const srv = await dns.resolveSrv(`_imaps._tcp.${domain}`).catch(() => []);
for (const r of srv.sort((a, b) => a.priority - b.priority)) add(r.name, "запись SRV домена");
const mx = (await dns.resolveMx(domain).catch(() => [])).sort((a, b) => a.priority - b.priority);
for (const r of mx) {
  const viaService = service(r.exchange);
  if (viaService) add(viaService.host, `почта домена у службы (MX ${r.exchange})`);
  else add(r.exchange, "почтовый сервер домена (MX)");
}
if (!known) {
  add(`imap.${domain}`, "обычное имя");
  add(`mail.${domain}`, "обычное имя");
}

console.log(`Адрес ${address}. Проверяю серверы на порту 993 со строгой проверкой сертификата:\n`);
const results = [];
for (const c of candidates) {
  const r = await check(c.host);
  results.push({ ...c, ...r });
  console.log(`  ${r.ok ? "ok  " : "нет "} ${c.host.padEnd(28)} ${c.source.padEnd(40)} ${r.why}`);
}
const best = results.find((r) => r.ok);
console.log(best ? `\nСервер: ${best.host} (порт 993, TLS).` : "\nНи один сервер не подошёл. Спросите у администратора почты имя IMAP-сервера.");
const hint = known ?? (best && service(best.host)) ?? null;
if (hint) console.log(hint.note);
else if (best) console.log("Пароль — обычный от почты или пароль приложения, если администратор их выдаёт.");
process.exit(best ? 0 : 1);
