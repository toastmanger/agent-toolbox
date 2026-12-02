#!/usr/bin/env node
// Asks for the mail password in this terminal without showing it, stores it in the operating system
// (see secret.mjs) and checks the login. Run it yourself, in a terminal window:
//   node --use-system-ca set-password.mjs --env <path to mail.env>
import { readFileSync, writeFileSync } from "node:fs";
import { ImapFlow } from "imapflow";
import { readPassword, storePassword } from "./secret.mjs";

const at = process.argv.indexOf("--env");
const envFile = at > 0 ? process.argv[at + 1] : process.env.MAIL_ENV_FILE;
if (!envFile) {
  console.error("Укажите файл настроек: --env <путь к mail.env>");
  process.exit(2);
}
const lines = readFileSync(envFile, "utf8").split(/\r?\n/);
const file = Object.fromEntries(lines.map((l) => /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]));
if (!file.MAIL_SERVER || !file.MAIL_LOGIN) {
  console.error(`В ${envFile} нужны строки MAIL_SERVER и MAIL_LOGIN.`);
  process.exit(2);
}

function askHidden(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      console.error("Запустите эту команду в окне терминала: пароль вводится с клавиатуры.");
      process.exit(2);
    }
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    let value = "";
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === "\r" || c === "\n") {
          stdin.setRawMode(false); stdin.pause(); stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(value);
        }
        if (c === "\u0003") { process.stdout.write("\n"); process.exit(130); }
        if (c === "\u007f" || c === "\b") { if (value) { value = value.slice(0, -1); process.stdout.write("\b \b"); } continue; }
        value += c;
        process.stdout.write("•");
      }
    };
    stdin.on("data", onData);
  });
}

console.log(`Ящик ${file.MAIL_LOGIN}, сервер ${file.MAIL_SERVER}.`);
let password = null;
if (process.platform === "darwin") {
  console.log("Сейчас macOS попросит пароль от почты (символы не видны) и сохранит его в Связку ключей.");
  storePassword(file.MAIL_LOGIN, "");
  password = readPassword(file.MAIL_LOGIN, file);
} else {
  password = await askHidden("Пароль от почты (символы не видны, можно вставить): ");
  if (!password) { console.error("Пароль пустой, ничего не сохранил."); process.exit(1); }
  const line = storePassword(file.MAIL_LOGIN, password);
  if (line) {
    const kept = lines.filter((l) => !/^\s*MAIL_PASSWORD(_DPAPI)?\s*=/.test(l));
    while (kept.length && kept.at(-1) === "") kept.pop();
    writeFileSync(envFile, [...kept, line, ""].join("\n"), "utf8");
  }
}
if (!password) { console.error("Пароль не сохранился."); process.exit(1); }

const client = new ImapFlow({
  host: file.MAIL_SERVER, port: Number(file.MAIL_IMAP_PORT || 993), secure: (file.MAIL_IMAP_TLS || "tls") === "tls",
  auth: { user: file.MAIL_LOGIN, pass: password }, logger: false,
});
client.on("error", () => {});
try {
  await client.connect();
  await client.logout();
  if ((file.MAIL_TOOLS || "").toLowerCase() === "send" && file.MAIL_SMTP_SERVER) {
    console.log("Чтение работает. Проверяю вход на сервер отправки (бывает до 30 секунд)…");
    const { default: nodemailer } = await import("nodemailer");
    const port = Number(file.MAIL_SMTP_PORT || 465);
    const smtp = nodemailer.createTransport({ host: file.MAIL_SMTP_SERVER, port, secure: (file.MAIL_SMTP_TLS || (port === 465 ? "tls" : "starttls")) === "tls", requireTLS: true, auth: { user: file.MAIL_LOGIN, pass: password } });
    await smtp.verify();
  }
  console.log("Пароль сохранён в системе, вход в почту работает. Окно можно закрыть и вернуться к агенту.");
} catch (error) {
  console.error(error.authenticationFailed
    ? "Пароль сохранён, но сервер его не принял. Часто нужен пароль приложения или включённый IMAP. Запустите команду ещё раз."
    : `Пароль сохранён, но подключиться не вышло: ${error.message}`);
  process.exit(1);
}
