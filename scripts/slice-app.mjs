// Вывести фрагмент минифицированного чанка.
// Использование: node scripts/slice-app.mjs <file> <start> <length>
import * as fs from "node:fs";

const [file, startArg, lenArg] = process.argv.slice(2);
const start = Number(startArg);
const len = Number(lenArg || 4000);
const text = fs.readFileSync(file, "utf8");
console.log(text.slice(start, start + len));
