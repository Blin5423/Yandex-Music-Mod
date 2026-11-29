// Поиск по минифицированным чанкам распакованного приложения.
// Использование: node scripts/search-app.mjs <rootDir> <regex> [contextChars] [maxMatches]
import * as fs from "node:fs";
import * as path from "node:path";

const [root, pattern, ctxArg, maxArg] = process.argv.slice(2);
const re = new RegExp(pattern, "gi");
const ctx = Number(ctxArg || 160);
const max = Number(maxArg || 20);

const files = [];
if (fs.statSync(root).isFile()) {
  files.push(root);
} else {
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|html|txt)$/.test(entry.name)) files.push(full);
    }
  })(root);
}

let total = 0;
for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  let m;
  re.lastIndex = 0;
  let count = 0;
  while ((m = re.exec(text)) && count < max && total < max) {
    count++;
    total++;
    const start = Math.max(0, m.index - ctx);
    const end = Math.min(text.length, m.index + m[0].length + ctx);
    console.log(`\n=== ${path.relative(root, file)} @${m.index} ===`);
    console.log(text.slice(start, end).replace(/\s+/g, " "));
  }
  if (total >= max) break;
}
console.log(`\n[total matches printed: ${total}]`);
