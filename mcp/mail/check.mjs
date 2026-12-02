#!/usr/bin/env node
// Checks the mail server end to end without an agent: starts server.mjs the way an agent does, lists folders
// and reads the headers of the 5 newest messages. Changes nothing, prints no password, senders or subjects.
//   MAIL_ENV_FILE=<settings file> node --use-system-ca check.mjs
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

if (!process.env.MAIL_ENV_FILE) {
  console.error("Укажите файл настроек: MAIL_ENV_FILE=<путь к mail.env>");
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const transport = new StdioClientTransport({
  command: process.execPath, args: ["--use-system-ca", join(here, "server.mjs")],
  env: { ...process.env }, stderr: "pipe",
});
let stderr = "";
transport.stderr?.on("data", (d) => (stderr += d));
const client = new Client({ name: "check", version: "1.0.0" });

const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content?.[0]?.text ?? "";
  if (r.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
};

try {
  await client.connect(transport);
  const tools = (await client.listTools()).tools.map((t) => t.name);
  console.log(`Инструменты (${tools.length}): ${tools.join(", ")}`);
  const folders = await call("list_folders");
  console.log(`\nПапки (${folders.length}):`);
  for (const f of folders) console.log(`  ${f.path}${f.special ? ` (${f.special})` : ""}: писем ${f.messages ?? "—"}, непрочитанных ${f.unread ?? "—"}`);
  // senders and subjects are not printed: this output is read by the agent and goes to the model
  const { messages } = await call("list_messages", { folder: "INBOX", limit: 5 });
  console.log(`\nЧтение писем работает: во «Входящих» прочитаны заголовки ${messages.length} последних писем (отправителей и темы не показываю).`);
  console.log("\nВход работает.");
  await client.close();
} catch (error) {
  console.error(`\nНе получилось: ${error.message}${stderr ? `\n${stderr.trim()}` : ""}`);
  await client.close().catch(() => {});
  process.exit(1);
}
