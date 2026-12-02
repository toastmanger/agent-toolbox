// The mail password lives in the operating system, not in a text file:
//   Windows — encrypted with DPAPI for the current Windows user (MAIL_PASSWORD_DPAPI line in the settings file);
//   macOS   — Keychain item "agent-toolbox-mail";
//   Linux   — Secret Service (secret-tool), item "agent-toolbox-mail".
// The password itself never goes through a command line or a log.
import { spawnSync } from "node:child_process";

export const SERVICE = "agent-toolbox-mail";
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const unb64 = (s) => Buffer.from(s.trim(), "base64").toString("utf8");

// Windows PowerShell 5.1 by full path and with its own modules only. Agents often run under PowerShell 7
// (Codex ships one inside the app) and pass PSModulePath on; 5.1 then loads 7's Microsoft.PowerShell.Security
// and ConvertTo-SecureString fails.
function powershell(script, input) {
  const root = process.env.SystemRoot || "C:\\Windows";
  const exe = root + "\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  const env = { ...process.env, PSModulePath: root + "\\System32\\WindowsPowerShell\\v1.0\\Modules" };
  const run = () => spawnSync(exe, ["-NoProfile", "-NonInteractive", "-Command", script], { input, encoding: "utf8", windowsHide: true, env, timeout: 30000 });
  // one retry: a cold start right after login, or an antivirus check of the first launch, can fail once
  const r = run();
  return r.status === 0 && r.stdout.trim() ? r : run();
}

/** Encrypt and store. Returns the line to keep in the settings file on Windows, or null elsewhere. */
export function storePassword(login, password) {
  if (process.platform === "win32") {
    const r = powershell("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())); ConvertFrom-SecureString (ConvertTo-SecureString -String $p -AsPlainText -Force)", b64(password));
    if (r.status !== 0 || !r.stdout.trim()) throw new Error("Windows не зашифровал пароль");
    return `MAIL_PASSWORD_DPAPI=${r.stdout.trim()}`;
  }
  if (process.platform === "darwin") {
    // -w at the very end makes `security` ask for the password itself, so it never appears in a command line
    const r = spawnSync("security", ["add-generic-password", "-U", "-a", login, "-s", SERVICE, "-w"], { stdio: "inherit" });
    if (r.status !== 0) throw new Error("Связка ключей не сохранила пароль");
    return null;
  }
  const r = spawnSync("secret-tool", ["store", "--label", `${SERVICE} ${login}`, "service", SERVICE, "account", login], { input: password, encoding: "utf8" });
  if (r.status !== 0) throw new Error("не удалось сохранить пароль через secret-tool (пакет libsecret-tools)");
  return null;
}

/** Read the stored password, or null if there is none. */
export function readPassword(login, file) {
  if (process.platform === "win32") {
    if (!file.MAIL_PASSWORD_DPAPI) return null;
    const r = powershell("$s=ConvertTo-SecureString -String ([Console]::In.ReadToEnd().Trim()); $p=[Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)); [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($p))", file.MAIL_PASSWORD_DPAPI);
    if (r.status !== 0 || !r.stdout.trim()) throw new Error("пароль не расшифровался: его может расшифровать только тот пользователь Windows, который его сохранил");
    return unb64(r.stdout);
  }
  if (process.platform === "darwin") {
    const r = spawnSync("security", ["find-generic-password", "-a", login, "-s", SERVICE, "-w"], { encoding: "utf8" });
    return r.status === 0 ? r.stdout.replace(/\r?\n$/, "") : null;
  }
  const r = spawnSync("secret-tool", ["lookup", "service", SERVICE, "account", login], { encoding: "utf8" });
  return r.status === 0 && r.stdout ? r.stdout.replace(/\r?\n$/, "") : null;
}
