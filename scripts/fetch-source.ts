// Вспомогательный скрипт: скачивает стабильную сборку Яндекс Музыки и распаковывает её
// в .versions/<version>/inspect для изучения селекторов плеера и внутреннего состояния.
// Запуск: bun ./scripts/fetch-source.ts
import * as fs from "node:fs";
import * as path from "node:path";
import asar from "asar";
import { getStableBuild, downloadBuild } from "../src/patcher/api";

const _7z = require("7zip-min");

const projectRoot = path.resolve(import.meta.dir, "..");

const build = await getStableBuild();
if (build.isErr()) {
  console.error(build.error);
  process.exit(1);
}

const target = build.value[0];
if (!target) {
  console.error("Не удалось получить информацию о сборке");
  process.exit(1);
}
const versionDir = path.join(projectRoot, ".versions", target.version);
const inspectDir = path.join(versionDir, "inspect");
const tempDir = path.join(versionDir, "inspect-temp");

fs.mkdirSync(inspectDir, { recursive: true });
fs.mkdirSync(tempDir, { recursive: true });

const binPath = path.join(tempDir, "build.bin");
console.log("downloading", target.path, "->", binPath);
const downloaded = await downloadBuild(target, binPath);
if (downloaded.isErr()) {
  console.error(downloaded.error);
  process.exit(1);
}

console.log("unpacking...");
await _7z.unpack(binPath, inspectDir);

const asarPath = path.join(inspectDir, "resources", "app.asar");
if (!fs.existsSync(asarPath)) {
  console.error("app.asar not found at", asarPath);
  process.exit(1);
}

console.log("extracting app.asar...");
asar.extractAll(asarPath, path.join(versionDir, "src"));

fs.rmSync(tempDir, { recursive: true, force: true });
console.log("done:", path.join(versionDir, "src"));
