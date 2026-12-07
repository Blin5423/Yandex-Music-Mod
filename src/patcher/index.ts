import { getStableBuild, resolveBuild } from "./api";
import { processBuild } from "./patcher";

// Пин базы клиента: аргумент командной строки приоритетнее переменной окружения
// YMM_BASE_VERSION. Если ни то, ни другое не задано — прежнее поведение:
// последняя стабильная сборка из stable/latest.yml.
const pinnedVersion = process.argv[2]?.trim() || process.env.YMM_BASE_VERSION?.trim() || "";

let files;
if (pinnedVersion) {
  const resolved = await resolveBuild(pinnedVersion);
  if (resolved.isErr()) {
    console.error(resolved.error);
    process.exit(1);
  }
  const source =
    resolved.value.source === "manifest"
      ? "найдена в манифесте latest.yml"
      : "прямая ссылка с update-хоста, SHA-512 не проверен";
  console.log(`[pin] База клиента закреплена: ${pinnedVersion} (${source})`);
  files = [resolved.value.build];
} else {
  const stableBuild = await getStableBuild();
  if (stableBuild.isErr()) {
    console.error(stableBuild.error);
    process.exit(1);
  }
  files = stableBuild.value;
}

for (const file of files) {
  await processBuild(file);
}