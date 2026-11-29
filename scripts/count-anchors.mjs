// Подсчёт вхождений ключевых строк в бандл (для проверки патчей).
// Использование: node scripts/count-anchors.mjs <file> <string1> [string2 ...]
import * as fs from "node:fs";

const [file, ...patterns] = process.argv.slice(2);
const text = fs.readFileSync(file, "utf8");
for (const pattern of patterns) {
  const count = text.split(pattern).length - 1;
  console.log(JSON.stringify(pattern), "->", count);
}
