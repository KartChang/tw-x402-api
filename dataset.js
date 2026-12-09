// Our own copy of the official open data, served from Workers static assets (free, no per-read cost).
//
// Source: 財政部財政資訊中心「全國營業(稅籍)登記資料集」 (data.gov.tw/dataset/9400, BGMOPEN1.zip, refreshed daily),
// licensed under 政府資料開放授權條款－第1版 (commercial use allowed, attribution required).
// We keep only company-type entities (see ORGS). Layout (all under <assets>/_d/, never served publicly):
//   meta.json        {asOf, rows, ...}
//   r/<first 4 digits of 統編>.txt   one TSV line per company:  id, name, capital, setup(ROC), org, invoice, hq, address, industries
//   i/<hash 000-fff>.txt             inverted index of name bi-grams:  "<bigram>\t<posting list>"   (see encodePostings)
// Shared by the build script (scripts/build-data.mjs) and the Worker, so both sides agree on normalisation and hashing.

export const ORGS = ["股份有限公司", "有限公司", "本國公司設立之分公司", "外國公司在台之分公司", "外國公司在台之辦事處", "無限公司", "兩合公司"];
export const INDEX_SHARDS = 4096;
export const STOP_DF = 20000;       // bigrams in more names than this are not indexed ("*"): too generic to narrow anything
export const ATTRIBUTION = "財政部財政資訊中心 全國營業(稅籍)登記資料集，依政府資料開放授權條款－第1版釋出 (https://data.gov.tw/license)";

// Matching key: Unicode-normalised, lower-case, 臺→台, letters and digits only.
export function normalizeName(s) {
  return String(s).normalize("NFKC").toLowerCase().replace(/臺/g, "台").replace(/[^\p{L}\p{N}]/gu, "");
}
export function bigrams(norm) {
  const cs = Array.from(norm);
  const out = [];
  for (let i = 0; i + 1 < cs.length; i++) out.push(cs[i] + cs[i + 1]);
  return out;
}
export function shardOf(bg) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bg.length; i++) { h ^= bg.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h % INDEX_SHARDS;
}
export const indexPath = (bg) => `i/${shardOf(bg).toString(16).padStart(3, "0")}.txt`;
export const recordPath = (id) => `r/${id.slice(0, 4)}.txt`;
export const tierOf = (capital) => Math.max(0, Math.min(9, String(Math.trunc(capital) || 0).length - 3));

// posting list: entries "<base36 delta of tax id><tier letter A-J>" concatenated, ids ascending
export function encodePostings(entries /* [[idInt, tier], ...] sorted by id */) {
  let prev = 0, s = "";
  for (const [id, t] of entries) { s += (id - prev).toString(36) + String.fromCharCode(65 + t); prev = id; }
  return s;
}
export function decodePostings(s) {
  const ids = [], tiers = [];
  let prev = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 65 && c <= 74) { prev += parseInt(s.slice(start, i), 36); ids.push(prev); tiers.push(c - 65); start = i + 1; }
  }
  return { ids, tiers };
}

// Addresses come with full-width digits/letters and ideographic spaces; make them plain.
const plainAddress = (v) => String(v ?? "").replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, "");
const clean = (v) => String(v ?? "").replace(/[\t\r\n]+/g, " ").trim();
// CSV columns of BGMOPEN1.csv:
// 營業地址,統一編號,總機構統一編號,營業人名稱,資本額,設立日期,組織別名稱,使用統一發票,行業代號,名稱,行業代號1,名稱1,行業代號2,名稱2,行業代號3,名稱3
export function recordLine(c) {
  const org = ORGS.indexOf(c[6]);
  if (org < 0 || !/^\d{8}$/.test(c[1]) || !c[3]) return null;
  const inds = [];
  for (let k = 8; k + 1 < 16; k += 2) if (c[k]) inds.push(`${clean(c[k])}:${clean(c[k + 1])}`);
  return [c[1], clean(c[3]), String(Number(c[4]) || 0), clean(c[5]), org, c[7] === "Y" ? "Y" : "N", clean(c[2]), clean(plainAddress(c[0])), inds.join("|")].join("\t");
}

const rocIso = (s) => {
  if (!/^\d{6,7}$/.test(s)) return null;
  const p = s.padStart(7, "0");
  return `${Number(p.slice(0, 3)) + 1911}-${p.slice(3, 5)}-${p.slice(5, 7)}`;
};
export function parseRecord(line) {
  const f = line.split("\t");
  return {
    taxId: f[0],
    name: f[1],
    status: "營業中",
    organizationType: ORGS[Number(f[4])] ?? null,
    capital: null,                       // 資本總額 is not in this dataset
    paidInCapital: Number(f[2]) || 0,    // the dataset's 資本額 equals the registered paid-in capital
    address: f[7] || null,
    registrationAuthority: null,
    setupDate: rocIso(f[3]),
    lastChangeDate: null,
    usesInvoice: f[5] === "Y",
    headOfficeTaxId: f[6] || null,
    industries: f[8] ? f[8].split("|").map((x) => { const i = x.indexOf(":"); return { code: x.slice(0, i), name: x.slice(i + 1) }; }) : [],
  };
}

// ---- reading (Worker side). `get(path)` returns the file text, or null when it does not exist.
const lineIn = (text, key) => {
  if (!text) return null;
  const at = ("\n" + text).indexOf("\n" + key);
  if (at < 0) return null;
  const from = at; // index into text (the "\n" prefix shifts by one, which cancels the leading newline)
  const end = text.indexOf("\n", from);
  return text.slice(from, end < 0 ? text.length : end);
};
export async function datasetMeta(get) {
  const t = await get("meta.json");
  try { return t ? JSON.parse(t) : null; } catch { return null; }
}
export async function lookupId(id, get) {
  const line = lineIn(await get(recordPath(id)), id + "\t");
  return line ? parseRecord(line) : null;
}
// Returns an array (possibly empty), or null when the query is too generic for the index to narrow down.
export async function searchName(query, limit, get, { batch = 16, batches = 2 } = {}) {
  const q = normalizeName(query);
  const bgs = [...new Set(bigrams(q))].slice(0, 6);
  if (!bgs.length) return [];
  const texts = await Promise.all(bgs.map((b) => get(indexPath(b))));
  const lists = [];
  for (let i = 0; i < bgs.length; i++) {
    const line = lineIn(texts[i], bgs[i] + "\t");
    if (line === null) return [];                     // this bigram appears in no company name
    const post = line.slice(bgs[i].length + 1);
    if (post === "*") continue;                       // too common to index, rely on the verification step
    lists.push(decodePostings(post));
  }
  if (!lists.length) return null;
  lists.sort((a, b) => a.ids.length - b.ids.length);
  const rest = lists.slice(1).map((l) => new Set(l.ids));
  const cands = [];
  lists[0].ids.forEach((id, k) => { if (rest.every((s) => s.has(id))) cands.push([id, lists[0].tiers[k]]); });
  cands.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const out = [];
  for (let b = 0, i = 0; b < batches && i < cands.length; b++, i += batch) {
    const ids = cands.slice(i, i + batch).map(([id]) => String(id).padStart(8, "0"));
    const shards = new Map();
    await Promise.all([...new Set(ids.map((x) => x.slice(0, 4)))].map(async (p) => shards.set(p, await get(`r/${p}.txt`))));
    for (const id of ids) {
      const line = lineIn(shards.get(id.slice(0, 4)), id + "\t");
      if (!line) continue;
      const rec = parseRecord(line);
      const n = normalizeName(rec.name);
      if (n.includes(q)) out.push({ rec, rank: n === q ? 0 : n.startsWith(q) ? 1 : 2 });
    }
    if (out.length >= limit) break;
  }
  out.sort((a, b) => a.rank - b.rank); // stable: keeps the capital-tier order within a rank
  return out.slice(0, limit).map((x) => x.rec);
}
