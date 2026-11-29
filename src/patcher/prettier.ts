import * as fs from "node:fs";
import * as path from "node:path";
import prettier from "prettier";

// Каталоги, которые нет смысла (и очень долго) форматировать:
// - node_modules;
// - _next — минифицированные чанки рендерера Яндекс Музыки (десятки мегабайт).
const SKIPPED_DIRECTORIES = new Set(["node_modules", "_next", "dist", ".git"]);

// Слишком большие файлы (минифицированный код) prettier обрабатывает крайне долго.
const MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024;

export async function prettifyDirectory(directory: string): Promise<void> {
  const files = fs.readdirSync(directory, { withFileTypes: true });

  for (const file of files) {
    const fullPath = path.join(directory, file.name);

    if (file.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(file.name)) {
        continue;
      }
      await prettifyDirectory(fullPath);
    } else {
      const extension = path.extname(fullPath);
      if ([".html", ".js", ".css", ".ts", ".tsx", ".jsx", ".json"].includes(extension)) {
        try {
          const stats = fs.statSync(fullPath);
          if (stats.size > MAX_FILE_SIZE_BYTES) {
            continue;
          }
        } catch {
          continue;
        }

        const fileInfo = await prettier.getFileInfo(fullPath);
        if (fileInfo.ignored) {
          continue;
        }

        const options = (await prettier.resolveConfig(fullPath)) || {};
        const content = fs.readFileSync(fullPath, "utf8");

        try {
          const formatted = await prettier.format(content, {
            ...options,
            filepath: fullPath,
          });

          fs.writeFileSync(fullPath, formatted, "utf8");
        } catch (ex) {
          console.warn("Failed to prettify file", fullPath, ex);
          continue;
        }
      }
    }
  }
}
