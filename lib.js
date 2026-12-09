import cal2026 from "./data/cal-2026.json" with { type: "json" };
import cal2027 from "./data/cal-2027.json" with { type: "json" };
import * as OpenCC from "opencc-js";
import { lookupId, searchName, datasetMeta, ATTRIBUTION } from "./dataset.js";

// ---------- Traditional / Simplified Chinese ----------
// Built lazily: constructing the OpenCC dictionaries costs hundreds of ms of CPU, which would count against the
// Worker's 1-second startup limit (a deploy was rejected once for exactly that).
const converterSpecs = { tw: ["cn", "twp"], twchar: ["cn", "tw"], hk: ["cn", "hk"], cn: ["tw", "cn"] };
const converters = {};
const getConverter = (to) => (converters[to] ??= OpenCC.Converter({ from: converterSpecs[to][0], to: converterSpecs[to][1] }));
export function convertZh(text, to) {
  const f = typeof to === "string" && Object.hasOwn(converterSpecs, to) ? getConverter(to) : null;
  if (!f) throw new Error("to must be one of: tw, twchar, hk, cn");
  return f(text);
}

// ---------- Taiwan business ID (統一編號) ----------
export function validTaxId(id) {
  if (!/^\d{8}$/.test(id)) return false;
  const w = [1, 2, 1, 2, 1, 2, 4, 1];
  const sum = [...id].reduce((s, ch, i) => {
    const p = Number(ch) * w[i];
    return s + Math.floor(p / 10) + (p % 10);
  }, 0);
  // Rule since 2023: divisor 5. If 7th digit is 7, either sum or sum+1 may be divisible.
  return sum % 5 === 0 || (id[6] === "7" && (sum + 1) % 5 === 0);
}

// ROC date "0991230" -> "2010-12-30"
export function rocToIso(s) {
  if (!s || !/^\d{6,7}$/.test(s)) return null;
  const p = s.padStart(7, "0");
  return `${Number(p.slice(0, 3)) + 1911}-${p.slice(3, 5)}-${p.slice(5, 7)}`;
}

const GCIS = "https://data.gcis.nat.gov.tw/od/data/api";
const RONNY = "https://company.g0v.ronny.tw/api"; // g0v community mirror of the same GCIS registry data
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.val;
  const val = await fn();
  cache.set(key, { exp: Date.now() + ttlMs, val });
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  return val;
}

// GCIS refuses requests from IPs it has not whitelisted (Cloudflare Workers' egress IPs included): it answers
// HTTP 200 with a plain-text Chinese notice instead of JSON. Detect that, remember it for a while so we do not
// waste a round trip on every request, and fall back to the community mirror.
let gcisBlockedUntil = 0;
export function _resetGcisState() { gcisBlockedUntil = 0; cache.clear(); }
async function gcis(dataset, filter, top = 1, timeout = 8000) {
  const url = `${GCIS}/${dataset}?$format=json&$filter=${encodeURIComponent(filter)}&$skip=0&$top=${top}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!r.ok) throw new Error(`upstream ${r.status}`);
  const t = await r.text();
  if (!t.trim()) return [];
  let j;
  try { j = JSON.parse(t); } catch {
    gcisBlockedUntil = Date.now() + 10 * 60e3;
    throw new Error("GCIS refused this client (non-JSON reply)");
  }
  return Array.isArray(j) ? j : [];
}
async function ronny(path, timeout = 10000) {
  const r = await fetch(`${RONNY}${path}`, { signal: AbortSignal.timeout(timeout), headers: { "user-agent": "tw-x402-api/1.1 (+https://github.com/KartChang/tw-x402-api)" } });
  if (!r.ok) throw new Error(`mirror ${r.status}`);
  const j = JSON.parse(await r.text());
  if (!j || typeof j !== "object" || !("data" in j)) throw new Error("mirror: unexpected reply");
  return j.data;
}
const num = (v) => { if (v == null || v === "") return null; const n = Number(String(v).replace(/,/g, "")); return Number.isFinite(n) ? n : null; };
const ymd = (o) => (o && o.year ? `${o.year}-${String(o.month).padStart(2, "0")}-${String(o.day).padStart(2, "0")}` : null);
// NOTE: Responsible_Name (a natural person) is deliberately NOT returned.
function shape(c) {
  return {
    taxId: c.Business_Accounting_NO,
    name: c.Company_Name,
    status: c.Company_Status_Desc,
    capital: c.Capital_Stock_Amount ?? null,
    paidInCapital: c.Paid_In_Capital_Amount ?? null,
    address: c.Company_Location,
    registrationAuthority: c.Register_Organization_Desc,
    setupDate: rocToIso(c.Company_Setup_Date),
    lastChangeDate: rocToIso(c.Change_Of_Approval_Data),
  };
}
function shapeMirror(d, taxId) {
  const name = d["公司名稱"] ?? d["商業名稱"];
  if (!name) return null; // not a company record (the mirror answers {"財政部":{}} for unknown ids)
  const st = d["公司狀況"] ?? d["登記現況"];
  return {
    taxId: taxId ?? d["統一編號"] ?? null,
    name,
    status: typeof st === "string" ? st : null,
    capital: num(d["資本總額(元)"]),
    paidInCapital: num(d["實收資本額(元)"]),
    address: d["公司所在地"] ?? d["地址"] ?? null,
    registrationAuthority: d["登記機關"] ?? null,
    setupDate: ymd(d["核准設立日期"]),
    lastChangeDate: ymd(d["最後核准變更日期"]),
  };
}
// ---- Our own copy of the official open data (see dataset.js). The Worker installs a reader for its static assets;
// without one (plain Node, legacy server) the lookups go straight to the live government source and the mirror.
let readDataset = null;
export function setDatasetReader(fn) { readDataset = fn; }
export async function datasetInfo() {
  if (!readDataset) return null;
  const m = await datasetMeta(readDataset);
  return m ? { asOf: m.asOf, rows: m.rows } : null;
}
const OWN = "own-copy: MOF 全國營業(稅籍)登記資料集";
async function ownAsOf() { try { return (await datasetInfo())?.asOf ?? null; } catch { return null; } }

async function liveCompanyById(id) {
  if (Date.now() >= gcisBlockedUntil) {
    try {
      const rows = await gcis("5F64D864-61CB-4D0D-8AD9-492047CC1EA6", `Business_Accounting_NO eq ${id}`, 1, 6000);
      return { company: rows[0] ? shape(rows[0]) : null, source: "live: GCIS open data API" };
    } catch { /* fall through to the mirror */ }
  }
  return { company: shapeMirror(await ronny(`/show/${id}`), id), source: "live: g0v mirror of GCIS" };
}
// Order: our own copy -> live government API -> g0v mirror. Resolves {company|null, source, dataAsOf, attribution}.
export async function lookupCompany(id) {
  return cached("id:" + id, 3600e3, async () => {
    let asOf = null, ownOk = false;
    if (readDataset) {
      try {
        const rec = await lookupId(id, readDataset);
        asOf = await ownAsOf(); ownOk = true;
        if (rec) return { company: rec, source: OWN, dataAsOf: asOf, attribution: ATTRIBUTION };
      } catch { /* dataset unreadable: use the live sources */ }
    }
    try {
      const r = await liveCompanyById(id);
      return { company: r.company, source: r.source, dataAsOf: null };
    } catch (e) {
      // Our snapshot says "no such active company" and the live sources are down: answer "not found" (not charged).
      if (ownOk) return { company: null, source: OWN + " (live sources unavailable)", dataAsOf: asOf, attribution: ATTRIBUTION };
      throw e;
    }
  });
}
export async function companyById(id) { return (await lookupCompany(id)).company; }
// Keep only letters, digits and a few name punctuation marks, so user text can never alter the query.
export function cleanName(name) {
  return String(name).replace(/[^\p{L}\p{N}()（）\-.·]/gu, "");
}
async function liveCompanyByName(safe, limit) {
  if (Date.now() >= gcisBlockedUntil) {
    try {
      const rows = await gcis("6BBA2268-1367-4B42-9CCA-BC17499EBE8C", `Company_Name like ${safe} and Company_Status eq 01`, limit, 12000);
      return { companies: rows.map(shape), source: "live: GCIS open data API" };
    } catch { /* fall through to the mirror */ }
  }
  const data = await ronny(`/search?q=${encodeURIComponent(safe)}`);
  if (!Array.isArray(data)) throw new Error("mirror: unexpected reply");
  return {
    companies: data
      .filter((d) => d["公司名稱"] && (d["公司狀況"] ?? d["登記現況"]) === "核准設立")
      .slice(0, limit)
      .map((d) => shapeMirror(d, d["統一編號"])),
    source: "live: g0v mirror of GCIS",
  };
}
// Order: our own copy -> live government API -> g0v mirror. Resolves {companies, source, dataAsOf, attribution}.
export async function searchCompanies(name, limit) {
  const safe = cleanName(name);
  if (safe.length < 2) throw new RangeError("name must contain at least 2 letters or characters");
  return cached(`n:${safe}:${limit}`, 3600e3, async () => {
    let asOf = null, ownOk = false;
    if (readDataset) {
      try {
        const hits = await searchName(safe, limit, readDataset);
        asOf = await ownAsOf();
        if (hits && hits.length) return { companies: hits, source: OWN, dataAsOf: asOf, attribution: ATTRIBUTION };
        ownOk = hits !== null; // null = query too generic for the index, so ask the live sources
      } catch { /* dataset unreadable: use the live sources */ }
    }
    try {
      const r = await liveCompanyByName(safe, limit);
      return { companies: r.companies, source: r.source, dataAsOf: null };
    } catch (e) {
      if (ownOk) return { companies: [], source: OWN + " (live sources unavailable)", dataAsOf: asOf, attribution: ATTRIBUTION };
      throw e;
    }
  });
}
export async function companyByName(name, limit) { return (await searchCompanies(name, limit)).companies; }

// ---------- Taiwan calendar ----------
const cal = Object.create(null);
for (const raw of [cal2026, cal2027]) {
  for (const d of raw) {
    const iso = `${d.date.slice(0, 4)}-${d.date.slice(4, 6)}-${d.date.slice(6, 8)}`;
    cal[iso] = { date: iso, weekday: d.week, isHoliday: d.isHoliday, isWorkday: !d.isHoliday, note: d.description || null };
  }
}
export const calendarYears = [2026, 2027];
export function calendarDay(iso) { return typeof iso === "string" && iso in cal ? cal[iso] : null; }
export function calendarMonth(ym) {
  return Object.values(cal).filter((d) => d.date.startsWith(ym + "-"));
}
