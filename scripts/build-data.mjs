#!/usr/bin/env node
// Builds the static data files for the Worker from the MOF 全國營業(稅籍)登記資料集 (BGMOPEN1).
//   node scripts/build-data.mjs [--csv path/to/BGMOPEN1.csv] [--out public/_d] [--download]
// Idempotent: output is fully determined by the input CSV, only changed files are rewritten, stale files are removed.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { execFileSync } from "node:child_process";
import { recordLine, normalizeName, bigrams, indexPath, recordPath, tierOf, encodePostings, STOP_DF, ATTRIBUTION } from "../dataset.js";

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const out = path.resolve(arg("--out", path.join(root, "public/_d")));
let csv = path.resolve(arg("--csv", path.join(root, "data-build/BGMOPEN1.csv")));

if (process.argv.includes("--download")) {
  const dir = path.dirname(csv);
  fs.mkdirSync(dir, { recursive: true });
  console.log("downloading BGMOPEN1.zip ...");
  execFileSync("curl", ["-fsSL", "--retry", "3", "-o", path.join(dir, "BGMOPEN1.zip"), "https://eip.fia.gov.tw/data/BGMOPEN1.zip"], { stdio: "inherit" });
  execFileSync("unzip", ["-o", "-q", path.join(dir, "BGMOPEN1.zip"), "-d", dir], { stdio: "inherit" });
}

function parseCsvLine(line) {
  const f = []; let i = 0;
  while (i <= line.length) {
    if (line[i] === '"') {
      let v = ""; i++;
      while (i < line.length) { if (line[i] === '"') { if (line[i + 1] === '"') { v += '"'; i += 2; continue; } i++; break; } v += line[i++]; }
      f.push(v); i++;           // skip the comma
    } else { const j = line.indexOf(",", i); const e = j < 0 ? line.length : j; f.push(line.slice(i, e)); i = e + 1; }
  }
  return f;
}
const MON = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };

const shards = new Map();           // "r/2209.txt" -> lines[]
const post = new Map();             // bigram -> [id*10+tier]
let asOf = null, total = 0, kept = 0, header = true;
const rl = readline.createInterface({ input: fs.createReadStream(csv, { encoding: "utf8" }), crlfDelay: Infinity });
for await (const raw of rl) {
  const line = raw.replace(/^\uFEFF/, "");
  if (header) { header = false; if (!line.startsWith("營業地址")) throw new Error("unexpected CSV header: " + line.slice(0, 60)); continue; }
  const c = parseCsvLine(line);
  if (!asOf) { const m = /^(\d{2})-([A-Z]{3})-(\d{2})$/.exec(c[0]); if (m) { asOf = `20${m[3]}-${String(MON[m[2]]).padStart(2, "0")}-${m[1]}`; continue; } }
  total++;
  const rec = recordLine(c);
  if (!rec) continue;
  kept++;
  const id = c[1], cap = Number(c[4]) || 0;
  const p = recordPath(id);
  (shards.get(p) ?? shards.set(p, []).get(p)).push(rec);
  const tier = tierOf(cap), idn = Number(id);
  for (const bg of new Set(bigrams(normalizeName(c[3])))) (post.get(bg) ?? post.set(bg, []).get(bg)).push(idn * 10 + tier);
}
if (!asOf) throw new Error("could not find the as-of date row at the top of the CSV");

const files = new Map();
for (const [p, lines] of shards) files.set(p, lines.sort().join("\n") + "\n");
const idx = new Map();             // index shard path -> [[bigram, text]]
let stop = 0;
for (const [bg, arr] of post) {
  let text;
  if (arr.length > STOP_DF) { text = "*"; stop++; }
  else { arr.sort((a, b) => a - b); text = encodePostings(arr.map((v) => [Math.floor(v / 10), v % 10])); }
  const p = indexPath(bg);
  (idx.get(p) ?? idx.set(p, []).get(p)).push([bg, text]);
}
for (const [p, ents] of idx) files.set(p, "\n" + ents.sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([b, t]) => `${b}\t${t}`).join("\n") + "\n");
files.set("meta.json", JSON.stringify({
  asOf, rows: kept, sourceRows: total, bigrams: post.size, stopBigrams: stop,
  source: "財政部財政資訊中心 全國營業(稅籍)登記資料集 https://data.gov.tw/dataset/9400",
  attribution: ATTRIBUTION, scope: "company-type entities only (有限公司, 股份有限公司, 分公司, 外國公司 ...)",
}) + "\n");

// write only what changed, drop what is no longer produced
fs.mkdirSync(out, { recursive: true });
let written = 0, same = 0, removed = 0;
for (const [p, text] of files) {
  const f = path.join(out, p);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (fs.existsSync(f) && fs.readFileSync(f, "utf8") === text) { same++; continue; }
  fs.writeFileSync(f, text); written++;
}
for (const sub of ["r", "i"]) {
  const d = path.join(out, sub);
  if (!fs.existsSync(d)) continue;
  for (const n of fs.readdirSync(d)) if (!files.has(`${sub}/${n}`)) { fs.unlinkSync(path.join(d, n)); removed++; }
}
console.log(JSON.stringify({ asOf, sourceRows: total, companies: kept, files: files.size, written, unchanged: same, removed, bigrams: post.size, stopBigrams: stop }));
