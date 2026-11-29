// Тестовый запуск tracker.ps1 так же, как это делает main-процесс мода.
// Использование: node scripts/test-tracker.mjs <путь к tracker.ps1> [мс]
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

const scriptPath = process.argv[2];
const duration = Number(process.argv[3] || 8000);

const userDataDir = path.join(os.tmpdir(), "ymm-tracker-test");
fs.mkdirSync(userDataDir, { recursive: true });
const runtimePath = path.join(userDataDir, "tracker.ps1");
fs.writeFileSync(runtimePath, "\uFEFF" + fs.readFileSync(scriptPath, "utf8"), "utf8");

console.log("spawning:", runtimePath);

const child = spawn(
  "powershell.exe",
  [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-WindowStyle",
    "Hidden",
    "-File",
    runtimePath,
    "-ParentPid",
    String(process.pid),
  ],
  { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
);

let buffer = "";
child.stdout.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line) console.log("STDOUT:", line);
  }
});
child.stderr.on("data", (chunk) => console.log("STDERR:", chunk.toString("utf8").trim()));
child.on("exit", (code) => console.log("exit code:", code));

setTimeout(() => {
  console.log("killing tracker");
  child.kill();
  process.exit(0);
}, duration);
