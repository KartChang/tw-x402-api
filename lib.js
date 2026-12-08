import cal2026 from "./data/cal-2026.json" with { type: "json" };
import cal2027 from "./data/cal-2027.json" with { type: "json" };
import * as OpenCC from "opencc-js";

// ---------- Traditional / Simplified Chinese ----------
const converters = {
  tw: OpenCC.Converter({ from: "cn", to: "twp" }),   // Simplified -> Traditional (Taiwan phrases)
  twchar: OpenCC.Converter({ from: "cn", to: "tw" }),// Simplified -> Traditional (Taiwan chars only)
  hk: OpenCC.Converter({ from: "cn", to: "hk" }),
  cn: OpenCC.Converter({ from: "tw", to: "cn" }),    // Traditional (any) -> Simplified
};
export function convertZh(text, to) {
  const f = converters[to];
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
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.val;
  const val = await fn();
  cache.set(key, { exp: Date.now() + ttlMs, val });
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  return val;
}
async function gcis(dataset, filter, top = 1, timeout = 8000) {
  const url = `${GCIS}/${dataset}?$format=json&$filter=${encodeURIComponent(filter)}&$skip=0&$top=${top}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!r.ok) throw new Error(`upstream ${r.status}`);
  const t = await r.text();
  if (!t.trim()) return [];
  const j = JSON.parse(t);
  return Array.isArray(j) ? j : [];
}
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
export async function companyById(id) {
  return cached("id:" + id, 3600e3, async () => {
    const rows = await gcis("5F64D864-61CB-4D0D-8AD9-492047CC1EA6", `Business_Accounting_NO eq ${id}`);
    return rows[0] ? shape(rows[0]) : null;
  });
}
export async function companyByName(name, limit) {
  return cached(`n:${name}:${limit}`, 3600e3, async () => {
    const safe = name.replace(/['"%&$]/g, "");
    const rows = await gcis("6BBA2268-1367-4B42-9CCA-BC17499EBE8C", `Company_Name like ${safe} and Company_Status eq 01`, limit, 20000);
    return rows.map(shape);
  });
}

// ---------- Taiwan calendar ----------
const cal = {};
for (const raw of [cal2026, cal2027]) {
  for (const d of raw) {
    const iso = `${d.date.slice(0, 4)}-${d.date.slice(4, 6)}-${d.date.slice(6, 8)}`;
    cal[iso] = { date: iso, weekday: d.week, isHoliday: d.isHoliday, isWorkday: !d.isHoliday, note: d.description || null };
  }
}
export const calendarYears = [2026, 2027];
export function calendarDay(iso) { return cal[iso] ?? null; }
export function calendarMonth(ym) {
  return Object.values(cal).filter((d) => d.date.startsWith(ym + "-"));
}
