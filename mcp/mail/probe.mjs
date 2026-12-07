#!/usr/bin/env node
// Finds the mail servers for an address without a password: known mail services, DNS records of the domain,
// imap.<domain> and mail.<domain>. Every candidate is checked with a strict certificate check.
//   node --use-system-ca probe.mjs you@company.com           IMAP (reading)
//   node --use-system-ca probe.mjs you@company.com --smtp    IMAP and SMTP (sending)
import { promises as dns } from "node:dns";
import net from "node:net";
import tls from "node:tls";

const address = (process.argv[2] ?? "").trim().toLowerCase();
const wantSmtp = process.argv.includes("--smtp");
const domain = address.split("@")[1];
if (!domain) {
  console.error("Укажите адрес: node probe.mjs you@company.com [--smtp]");
  process.exit(2);
}

// Public services: servers and what the user has to do once.
const SERVICES = [
  { match: /(^|\.)(yandex\.(ru|com|by|kz)|ya\.ru|narod\.ru)$|yandex\.net$/, host: "imap.yandex.ru", smtp: ["smtp.yandex.ru", 465], note: "Яндекс: включите IMAP (Почта → Все настройки → Почтовые программы) и создайте пароль приложения (Яндекс ID → Безопасность → Пароли приложений → Почта)." },
  { match: /(^|\.)(mail\.ru|inbox\.ru|list\.ru|bk\.ru|internet\.ru)$|mxs\.mail\.ru$/, host: "imap.mail.ru", smtp: ["smtp.mail.ru", 465], note: "Mail.ru: создайте пароль для внешнего приложения (Настройки → Безопасность → Пароли для внешних приложений)." },
  { match: /(^|\.)(gmail\.com|googlemail\.com)$|google\.com$|googlemail\.com$/, host: "imap.gmail.com", smtp: ["smtp.gmail.com", 465], note: "Gmail: нужна двухэтапная проверка и пароль приложения (myaccount.google.com/apppasswords). Копию отправленного Gmail сохраняет сам: поставьте MAIL_SAVE_SENT=off." },
  { match: /(^|\.)(outlook\.com|hotmail\.com|live\.com)$|protection\.outlook\.com$/, host: "outlook.office365.com", smtp: ["smtp.office365.com", 587], note: "Outlook: по паролю сторонние программы он обычно не пускает (у личных ящиков это закрыла Microsoft, у рабочих решает администратор); если не пустит — этот ящик через IMAP не подключить." },
  { match: /(^|\.)(icloud\.com|me\.com|mac\.com)$/, host: "imap.mail.me.com", smtp: ["smtp.mail.me.com", 587], note: "iCloud: нужен пароль приложения (appleid.apple.com)." },
  { match: /(^|\.)rambler\.ru$/, host: "imap.rambler.ru", smtp: ["smtp.rambler.ru", 465], note: "Рамблер: включите доступ почтовым программам в настройках." },
];
const service = (name) => SERVICES.find((s) => s.match.test(name));

const REASONS = {
  ENOTFOUND: "такого имени нет", ECONNREFUSED: "порт закрыт", ECONNRESET: "сбрасывает соединение", CERT_HAS_EXPIRED: "сертификат просрочен",
  DEPTH_ZERO_SELF_SIGNED_CERT: "самоподписанный сертификат", SELF_SIGNED_CERT_IN_CHAIN: "сертификат не из доверенных",
  ERR_TLS_CERT_ALTNAME_INVALID: "сертификат выписан на другое имя",
};
// the greeting may name the caller's IP address: never print it
const greeting = (d) => d.toString("utf8").split("\r\n")[0].replace(/\b\d{1,3}(\.\d{1,3}){3}\b|\b[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7}\b/gi, "…").replace(/ from …/, "").slice(0, 60);

/** Strict TLS from the first byte (IMAP 993, SMTP 465). IMAP: ok once the server greets. SMTP servers often
 *  hold the greeting for 15–30 s against spam, so for SMTP a verified certificate is enough. */
function tlsGreeting(host, port) {
  return new Promise((resolve) => {
    const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: true });
    const done = (r) => { clearTimeout(timer); socket.destroy(); resolve({ host, port, ...r }); };
    const timer = setTimeout(() => done({ ok: false, why: "не ответил за 6 с", code: "TIMEOUT" }), 6000);
    if (port === 465) socket.once("secureConnect", () => done({ ok: true, why: "TLS, сертификат в порядке" }));
    socket.once("data", (d) => done({ ok: true, why: greeting(d) }));
    socket.once("error", (e) => done({ ok: false, why: REASONS[e.code] ?? e.code ?? e.message, code: e.code }));
  });
}

/** SMTP on 587: plain greeting, EHLO, STARTTLS, then a strict certificate check. */
function smtpStarttls(host, port = 587) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let stage = "greet", buf = "", secure = null;
    const done = (r) => { clearTimeout(timer); socket.destroy(); secure?.destroy(); resolve({ host, port, ...r }); };
    const timer = setTimeout(() => done({ ok: false, why: "не ответил за 20 с", code: "TIMEOUT" }), 20000);
    socket.on("error", (e) => done({ ok: false, why: REASONS[e.code] ?? e.code ?? e.message, code: e.code }));
    socket.on("data", (d) => {
      buf += d.toString("utf8");
      const lines = buf.split("\r\n"); buf = lines.pop();
      for (const line of lines) {
        if (stage === "greet" && /^220 /.test(line)) { stage = "ehlo"; socket.write("EHLO probe.local\r\n"); }
        else if (stage === "ehlo" && /^250 /.test(line)) { stage = "starttls"; socket.write("STARTTLS\r\n"); }
        else if (stage === "starttls" && /^220/.test(line)) {
          stage = "tls";
          socket.removeAllListeners("data");
          secure = tls.connect({ socket, servername: host, rejectUnauthorized: true });
          secure.once("secureConnect", () => done({ ok: true, why: "STARTTLS, сертификат в порядке" }));
          secure.once("error", (e) => done({ ok: false, why: REASONS[e.code] ?? e.code ?? e.message, code: e.code }));
        } else if (/^[45]\d\d /.test(line)) done({ ok: false, why: `сервер ответил: ${line.slice(0, 50)}` });
      }
    });
  });
}

/** Read the certificate without trusting it, only to name why the strict check failed. Never used to connect. */
function inspect(host, port) {
  return new Promise((resolve) => {
    const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: false });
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
async function checkTls(host, port) {
  let r = await tlsGreeting(host, port);
  if (!r.ok && r.code === "ECONNRESET") r = await tlsGreeting(host, port);
  if (!r.ok && !["ENOTFOUND", "ECONNREFUSED", "TIMEOUT", undefined].includes(r.code)) {
    const reason = await inspect(host, port);
    if (reason) r = { ...r, why: reason };
  }
  return r;
}

function candidatesFrom(list) {
  const out = [];
  for (const [host, source] of list) if (host && !out.some((c) => c.host === host)) out.push({ host, source });
  return out;
}

const known = service(domain);
const srv = await dns.resolveSrv(`_imaps._tcp.${domain}`).catch(() => []);
const mx = (await dns.resolveMx(domain).catch(() => [])).sort((a, b) => a.priority - b.priority);
const mxRows = mx.map((r) => {
  const viaService = service(r.exchange);
  return viaService ? [viaService.host, `почта домена у службы (MX ${r.exchange})`] : [r.exchange, "почтовый сервер домена (MX)"];
});
const imapCandidates = candidatesFrom([
  ...(known ? [[known.host, "известная почтовая служба"]] : []),
  ...srv.sort((a, b) => a.priority - b.priority).map((r) => [r.name, "запись SRV домена"]),
  ...mxRows,
  ...(known ? [] : [[`imap.${domain}`, "обычное имя"], [`mail.${domain}`, "обычное имя"]]),
]);

console.log(`Адрес ${address}. Чтение (IMAP, порт 993), строгая проверка сертификата:\n`);
const results = [];
for (const c of imapCandidates) {
  const r = await checkTls(c.host, 993);
  results.push({ ...c, ...r });
  console.log(`  ${r.ok ? "ok  " : "нет "} ${c.host.padEnd(28)} ${c.source.padEnd(40)} ${r.why}`);
}
const best = results.find((r) => r.ok);
console.log(best ? `\nСервер чтения: ${best.host} (порт 993, TLS).` : "\nНи один сервер не подошёл. Спросите у администратора почты имя IMAP-сервера.");

let smtpBest = null;
if (wantSmtp) {
  const viaService = known ?? (best && service(best.host));
  const smtpCandidates = viaService
    ? [{ host: viaService.smtp[0], source: "известная почтовая служба", ports: [viaService.smtp[1]] }]
    : candidatesFrom([[best?.host, "тот же сервер, что для чтения"], [`smtp.${domain}`, "обычное имя"], [`mail.${domain}`, "обычное имя"], ...mxRows]).map((c) => ({ ...c, ports: [465, 587] }));
  console.log("\nОтправка (SMTP), строгая проверка сертификата:\n");
  for (const c of smtpCandidates) {
    for (const port of c.ports) {
      const r = port === 465 ? await checkTls(c.host, 465) : await smtpStarttls(c.host, port);
      console.log(`  ${r.ok ? "ok  " : "нет "} ${`${c.host}:${port}`.padEnd(28)} ${c.source.padEnd(40)} ${r.why}`);
      if (r.ok) { smtpBest = { host: c.host, port }; break; }
    }
    if (smtpBest) break;
  }
  console.log(smtpBest ? `\nСервер отправки: ${smtpBest.host}, порт ${smtpBest.port} (${smtpBest.port === 465 ? "TLS" : "STARTTLS"}).` : "\nСервер отправки не нашёлся. Спросите у администратора почты имя SMTP-сервера.");
}

const hint = known ?? (best && service(best.host)) ?? null;
if (hint) console.log(hint.note);
else if (best) console.log("Пароль — обычный от почты или пароль приложения, если администратор их выдаёт.");
process.exit(best && (!wantSmtp || smtpBest) ? 0 : 1);
