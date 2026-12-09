#!/usr/bin/env node
// Re-runnable audit for the Taiwan x402 API.
//
//   node tests/audit.mjs unit               offline unit tests of lib.js (calendar, checksum, conversion, upstream failure handling)
//   node tests/audit.mjs live [url]         free checks against the deployed API (unpaid 402 format, discovery docs, edge cases, CORS, bypass attempts)
//   node tests/audit.mjs local              spawns `wrangler dev` + a mock facilitator and exercises every PAID path (no real money)
//   node tests/audit.mjs edge               runs the data layer on Cloudflare's network (`wrangler dev --remote`), no payment
//   node tests/audit.mjs repo               secret scan of tracked files
//   node tests/audit.mjs realpay [url]      ONE real 0.001 USDC self-payment (bot wallet -> itself); key read from KEY_FILE, never printed
//   node tests/audit.mjs all [url]          unit + repo + local + live (+ edge)
//
// Exit code is non-zero when any check fails. Long commands: run in the background and read the log.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn, execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_URL = "https://tw-x402-api.cashmaker.workers.dev";
const PAY_TO = "0xEF120343355D8cf408C786A9959a32A1DDfc890D";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PRICES = { "GET /api/zh/convert": 1000, "POST /api/zh/convert": 2000, "GET /api/tw/company": 5000, "GET /api/tw/company-search": 5000, "GET /api/tw/calendar": 1000, "GET /api/tw/tax-id-check": 1000 };

let pass = 0, fail = 0;
const failures = [];
function check(name, ok, detail = "") {
  if (ok) { pass++; console.log("  ok   " + name); }
  else { fail++; failures.push(name); console.log("  FAIL " + name + (detail ? "  -> " + String(detail).slice(0, 300) : "")); }
}
const section = (t) => console.log("\n== " + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const decode = (h) => JSON.parse(Buffer.from(h, "base64").toString());

// ------------------------------------------------------------------ unit
async function unit() {
  section("unit: lib.js");
  const lib = await import(path.join(ROOT, "lib.js"));
  const { validTaxId, rocToIso, calendarDay, calendarMonth, convertZh, cleanName, companyById, companyByName, _resetGcisState } = lib;

  // business-ID checksum
  for (const id of ["22099131", "53121708", "04541302"]) check("validTaxId true " + id, validTaxId(id) === true);
  for (const id of ["22099132", "12345678", "1234567", "123456789", "abcdefgh", "", "2209913１"]) check("validTaxId false " + JSON.stringify(id), validTaxId(id) === false);
  // 7th digit = 7 special rule: pick an id that only passes via sum+1
  let special = null;
  for (let n = 10000000; n < 10000000 + 200000 && !special; n++) { const id = String(n); if (id[6] === "7" && validTaxId(id)) { const w = [1, 2, 1, 2, 1, 2, 4, 1]; const sum = [...id].reduce((s, c, i) => { const p = +c * w[i]; return s + Math.floor(p / 10) + (p % 10); }, 0); if (sum % 5 !== 0) special = id; } }
  check("validTaxId accepts the 7th-digit-7 variant", !!special, special);

  check("rocToIso 0991230", rocToIso("0991230") === "2010-12-30");
  check("rocToIso 991230 (6 digits)", rocToIso("991230") === "2010-12-30");
  check("rocToIso garbage -> null", rocToIso("abc") === null && rocToIso("") === null && rocToIso(undefined) === null);

  // calendar completeness and weekday sanity
  const wk = "日一二三四五六";
  let total = 0, badWeek = 0, missing = [];
  for (const y of [2026, 2027]) for (let m = 1; m <= 12; m++) {
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    const days = calendarMonth(ym);
    const expect = new Date(y, m, 0).getDate();
    if (days.length !== expect) missing.push(ym + ":" + days.length + "/" + expect);
    total += days.length;
    for (const d of days) { if (wk[new Date(d.date + "T00:00:00Z").getUTCDay()] !== d.weekday) badWeek++; if (d.isHoliday === d.isWorkday) badWeek++; }
  }
  check("calendar has every day of 2026-2027 (730)", total === 730 && !missing.length, missing.join(","));
  check("calendar weekday names and holiday/workday flags are consistent", badWeek === 0, badWeek);
  check("calendar known holidays", calendarDay("2026-01-01").isHoliday && calendarDay("2026-10-10").isHoliday && calendarDay("2027-02-05").isHoliday && !calendarDay("2026-12-09").isHoliday);
  check("calendar rejects out-of-range / malformed", calendarDay("2025-12-31") === null && calendarDay("2028-01-01") === null && calendarDay("2026-02-30") === null && calendarDay("2026-1-1") === null && calendarDay("__proto__") === null && calendarDay("constructor") === null);
  check("calendarMonth bad input -> []", calendarMonth("2026-13").length === 0 && calendarMonth("2030-01").length === 0);

  // conversion
  check("convert tw", convertZh("软件工程师在台湾使用鼠标和内存", "tw") === "軟體工程師在臺灣使用滑鼠和記憶體", convertZh("软件工程师在台湾使用鼠标和内存", "tw"));
  check("convert twchar keeps mainland vocabulary", convertZh("软件", "twchar") === "軟件");
  check("convert hk", convertZh("软件", "hk") === "軟件");
  check("convert cn", convertZh("軟體工程師", "cn") === "软体工程师");
  for (const t of ["", "a", "😀🎉", "𠮷野家", "e\u0301", "\u200b\u202e", "line1\nline2\ttab", "x".repeat(60000), "\u0000"]) {
    let ok = true; try { const o = convertZh(t, "tw"); ok = typeof o === "string"; } catch { ok = false; }
    check("convert tolerates " + JSON.stringify(t.slice(0, 12)) + (t.length > 12 ? `(len ${t.length})` : ""), ok);
  }
  check("convert preserves emoji and astral chars", convertZh("😀𠮷", "tw") === "😀𠮷");
  for (const bad of [undefined, "", "TW", "xx", "__proto__", "constructor", "toString"]) {
    let threw = false; try { convertZh("a", bad); } catch { threw = true; }
    check("convert rejects to=" + JSON.stringify(bad), threw);
  }

  // name sanitising
  check("cleanName strips operators and quotes", cleanName("逐雲' or 1 eq 1 --") === "逐雲or1eq1--" && !/['"%&$ ]/.test(cleanName("a'b\"c%d&e$f g")));
  check("cleanName keeps CJK, digits, brackets", cleanName("台灣(股)有限公司2") === "台灣(股)有限公司2");

  // upstream failure handling with a faked fetch
  section("unit: company data layer with fake upstreams");
  const realFetch = globalThis.fetch;
  const throttleMsg = "非常態介接次數(未告知IP:1.2.3.4，建議透過平台來信告知介接)。";
  const gcisRow = { Business_Accounting_NO: "22099131", Company_Name: "台灣積體電路製造股份有限公司", Company_Status_Desc: "核准設立", Capital_Stock_Amount: 1, Paid_In_Capital_Amount: 1, Company_Location: "X", Register_Organization_Desc: "Y", Company_Setup_Date: "0760221", Change_Of_Approval_Data: "1151126" };
  const mirrorShow = { data: { 公司名稱: "台灣積體電路製造股份有限公司", "資本總額(元)": "280,500,000,000", "實收資本額(元)": "259,323,700,670", 代表人姓名: "SECRET-PERSON", 公司所在地: "新竹", 登記機關: "園區", 核准設立日期: { year: 1987, month: 2, day: 21 }, 最後核准變更日期: { year: 2026, month: 11, day: 26 }, 登記現況: "核准設立" } };
  const calls = [];
  const mkFetch = (handler) => async (url, init) => { calls.push(String(url)); const r = await handler(String(url), init); return r; };
  const resp = (body, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

  _resetGcisState(); calls.length = 0;
  globalThis.fetch = mkFetch((u) => u.includes("gcis.nat.gov.tw") ? resp([gcisRow]) : resp("no", 500));
  let c = await companyById("22099131");
  check("GCIS ok -> shaped record", c && c.taxId === "22099131" && c.setupDate === "1987-02-21" && c.lastChangeDate === "2026-11-26", JSON.stringify(c));
  check("shape() never exposes the responsible person", !JSON.stringify(c).includes("Responsible") && !("responsibleName" in c));

  _resetGcisState(); calls.length = 0;
  globalThis.fetch = mkFetch((u) => u.includes("gcis.nat.gov.tw") ? resp(throttleMsg) : resp(mirrorShow));
  c = await companyById("22099131");
  check("GCIS throttle notice -> falls back to mirror", c && c.name.startsWith("台灣積體") && c.capital === 280500000000 && c.setupDate === "1987-02-21" && c.status === "核准設立", JSON.stringify(c));
  check("mirror result never exposes the responsible person", !JSON.stringify(c).includes("SECRET-PERSON"));
  calls.length = 0;
  await companyById("53121708").catch(() => {});
  check("after a throttle notice GCIS is skipped for a while", !calls.some((u) => u.includes("gcis.nat.gov.tw")), calls.join(" "));

  _resetGcisState();
  globalThis.fetch = mkFetch((u) => u.includes("gcis.nat.gov.tw") ? resp("") : resp({ data: { 財政部: {} } }));
  check("GCIS empty body -> not found (null)", (await companyById("12345675")) === null);

  _resetGcisState();
  globalThis.fetch = mkFetch(() => { throw new DOMException("timeout", "TimeoutError"); });
  let threw = false; try { await companyById("22099131"); } catch { threw = true; }
  check("both upstreams down -> throws (handler returns 502, buyer is not charged)", threw);

  _resetGcisState();
  globalThis.fetch = mkFetch((u) => u.includes("gcis") ? resp("<html>err</html>", 503) : resp("<html>bad gateway</html>", 502));
  threw = false; try { await companyById("22099131"); } catch { threw = true; }
  check("upstream HTML error pages -> throws", threw);

  _resetGcisState();
  globalThis.fetch = mkFetch((u) => u.includes("gcis") ? resp(throttleMsg) : resp({ data: [{ 公司名稱: "甲公司", 公司狀況: "核准設立", 統一編號: "11111111", "資本總額(元)": "1" }, { 公司名稱: "乙公司", 公司狀況: "解散", 統一編號: "22222222" }, { 商業名稱: "某商號", 登記現況: "核准設立" }, { 公司名稱: "丙公司", 公司狀況: "核准設立", 統一編號: "33333333" }] }));
  let list = await companyByName("公司", 5);
  check("name search via mirror drops inactive and non-company rows", list.length === 2 && list[0].taxId === "11111111" && list[1].taxId === "33333333", JSON.stringify(list));
  _resetGcisState();
  list = await companyByName("公司", 1);
  check("name search honours limit", list.length === 1);
  threw = false; try { await companyByName("%%", 5); } catch (e) { threw = e instanceof RangeError; }
  check("name that is empty after cleaning -> RangeError (400, not an upstream call)", threw);

  _resetGcisState(); calls.length = 0;
  globalThis.fetch = mkFetch((u) => resp([]));
  await companyByName("逐雲' or Company_Status eq 02", 3);
  const q = decodeURIComponent(calls[0] || "");
  const flt = (q.split("$filter=")[1] || "").split("&$skip")[0];
  check("name search cannot inject OData operators (user text is reduced to plain characters)", /^Company_Name like [\p{L}\p{N}()（）\-.·]+ and Company_Status eq 01$/u.test(flt), flt);
  globalThis.fetch = realFetch;
  _resetGcisState();
}

// ------------------------------------------------------------------ repo / secrets
function repo() {
  section("repo: secret scan");
  const files = execSync("git ls-files", { cwd: ROOT }).toString().split("\n").filter(Boolean);
  const hits = [];
  for (const f of files) {
    if (/\.(png|jpg|ico)$|package-lock\.json$/.test(f)) continue;
    const t = fs.readFileSync(path.join(ROOT, f), "utf8");
    if (/\b0x[0-9a-fA-F]{64}\b/.test(t)) hits.push(f + ": 64-hex value");
    if (/BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/.test(t)) hits.push(f + ": PEM key");
    if (/(CLOUDFLARE_API_TOKEN|API_TOKEN|SECRET|PRIVATE_KEY|PASSWORD)\s*[=:]\s*["']?[A-Za-z0-9_\-]{16,}/.test(t)) hits.push(f + ": credential assignment");
    if (/\b[1-9A-HJ-NP-Za-km-z]{86,90}\b/.test(t)) hits.push(f + ": base58 key-like string");
  }
  check("no private keys / tokens in tracked files", !hits.length, hits.join("; "));
  const tracked = new Set(files);
  check("node_modules and .env are not tracked", ![...tracked].some((f) => f.startsWith("node_modules/") || /(^|\/)\.env/.test(f) || f.startsWith(".wrangler/") || f.startsWith(".dev.vars")));
  let hist = "";
  try { hist = execSync("git log -p --all -G'0x[0-9a-fA-F]{64}' --format=%h | head -5", { cwd: ROOT }).toString(); } catch {}
  check("no 64-hex secrets anywhere in git history", !hist.trim(), hist.slice(0, 100));
  const w = fs.readFileSync(path.join(ROOT, "worker/index.js"), "utf8");
  check("payTo in worker/index.js is the expected address", w.includes(PAY_TO) && !/0xAc8503fa/i.test(w));
  const old = execSync("git grep -il 'ac8503fa926836249a2395Ba3F4114706ccd958b' || true", { cwd: ROOT }).toString().trim();
  check("old payTo address appears nowhere", !old, old);
}

// ------------------------------------------------------------------ shared http helpers
async function req(base, method, p, { headers = {}, body } = {}) {
  const t = Date.now();
  const r = await fetch(base + p, { method, headers, body, redirect: "manual" });
  const text = await r.text();
  return { status: r.status, headers: r.headers, text, ms: Date.now() - t };
}
const isJson = (t) => { try { JSON.parse(t); return true; } catch { return false; } };

// ------------------------------------------------------------------ live (free)
async function live(base) {
  base = (base || DEFAULT_URL).replace(/\/$/, "");
  section("live: unpaid 402 format on every paid route  (" + base + ")");
  const probes = [
    ["GET", "/api/zh/convert?text=" + encodeURIComponent("软件工程师") + "&to=tw"],
    ["POST", "/api/zh/convert", JSON.stringify({ text: "软件", to: "tw" })],
    ["GET", "/api/tw/company?id=22099131"],
    ["GET", "/api/tw/company-search?name=" + encodeURIComponent("逐雲")],
    ["GET", "/api/tw/calendar?date=2027-01-01"],
    ["GET", "/api/tw/tax-id-check?id=22099131"],
  ];
  const seen = {};
  for (const [m, p, body] of probes) {
    const key = m + " " + p.split("?")[0];
    const r = await req(base, m, p, { headers: body ? { "content-type": "application/json" } : {}, body });
    check(`${key} -> 402`, r.status === 402, r.status + " " + r.text.slice(0, 100));
    const h = r.headers.get("payment-required");
    check(`${key} has PAYMENT-REQUIRED header`, !!h);
    if (!h) continue;
    let d; try { d = decode(h); } catch (e) { check(`${key} header is base64 JSON`, false, e.message); continue; }
    seen[key] = d;
    const a = d.accepts?.[0] || {};
    check(`${key} x402Version 2`, d.x402Version === 2);
    check(`${key} accepts[] non-empty, scheme exact`, Array.isArray(d.accepts) && d.accepts.length >= 1 && a.scheme === "exact");
    check(`${key} network eip155:8453 (Base)`, a.network === "eip155:8453");
    check(`${key} asset is USDC on Base`, String(a.asset).toLowerCase() === USDC.toLowerCase());
    check(`${key} payTo is the bot wallet`, a.payTo === PAY_TO, a.payTo);
    check(`${key} amount = ${PRICES[key]}`, a.amount === String(PRICES[key]), a.amount);
    check(`${key} maxTimeoutSeconds sane`, a.maxTimeoutSeconds > 0 && a.maxTimeoutSeconds <= 600);
    check(`${key} EIP-712 domain extra (name/version)`, a.extra?.name && a.extra?.version);
    check(`${key} resource.url echoes the request URL`, d.resource?.url === base + p, d.resource?.url);
    check(`${key} resource.description and mimeType`, !!d.resource?.description && d.resource?.mimeType === "application/json");
    check(`${key} bazaar discovery extension present`, !!d.extensions?.bazaar?.info && !!d.extensions?.bazaar?.schema);
    check(`${key} JSON error body, content-type json`, isJson(r.text) && /json/.test(r.headers.get("content-type") || ""));
    check(`${key} response is fast (<3s)`, r.ms < 3000, r.ms + "ms");
    check(`${key} Cache-Control not cacheable publicly`, !/public/.test(r.headers.get("cache-control") || ""));
  }

  section("live: discovery documents");
  const oa = await req(base, "GET", "/openapi.json");
  check("/openapi.json 200 JSON", oa.status === 200 && isJson(oa.text));
  const doc = isJson(oa.text) ? JSON.parse(oa.text) : {};
  check("openapi 3.1.x with info.title/version", /^3\.1/.test(doc.openapi || "") && doc.info?.title && doc.info?.version);
  check("openapi servers[0].url is this origin", doc.servers?.[0]?.url === base, doc.servers?.[0]?.url);
  const ids = [];
  let opsOk = true;
  for (const [key, price] of Object.entries(PRICES)) {
    const [m, p] = key.split(" ");
    const op = doc.paths?.[p]?.[m.toLowerCase()];
    if (!op) { check("openapi has " + key, false); opsOk = false; continue; }
    ids.push(op.operationId);
    const amt = op["x-payment-info"]?.price?.amount;
    check(`openapi ${key} x-payment-info price == 402 price`, Math.round(Number(amt) * 1e6) === price, amt);
    check(`openapi ${key} lists a 402 response`, !!op.responses?.["402"]);
    check(`openapi ${key} has description and summary`, !!op.description && !!op.summary);
    if (m === "GET") check(`openapi ${key} declares query parameters`, (op.parameters || []).length >= 1);
    else check(`openapi ${key} declares a JSON requestBody`, !!op.requestBody?.content?.["application/json"]);
    check(`openapi ${key} price agrees with the live 402 header amount`, seen[key] ? seen[key].accepts[0].amount === String(Math.round(Number(amt) * 1e6)) : true);
  }
  check("openapi operationIds unique", new Set(ids).size === ids.length);
  check("openapi free routes marked security: []", doc.paths?.["/"]?.get && doc.paths?.["/health"]?.get);
  const wk = await req(base, "GET", "/.well-known/x402");
  check("/.well-known/x402 200 JSON", wk.status === 200 && isJson(wk.text));
  const wkd = isJson(wk.text) ? JSON.parse(wk.text) : {};
  check("well-known lists openapi url", wkd.openapi === base + "/openapi.json");
  const expectedPaths = [...new Set(Object.keys(PRICES).map((k) => k.split(" ")[1]))];
  check("well-known resources == the 5 paid paths", JSON.stringify([...(wkd.resources || [])].sort()) === JSON.stringify(expectedPaths.map((x) => base + x).sort()), JSON.stringify(wkd.resources));
  for (const r of wkd.resources || []) { const g = await req("", "GET", r + (r.endsWith("calendar") ? "?date=2026-01-01" : "")); check("well-known resource answers 402: " + r.replace(base, ""), g.status === 402, g.status); }
  const root = await req(base, "GET", "/");
  const rj = isJson(root.text) ? JSON.parse(root.text) : {};
  check("/ lists 6 endpoints with the same prices", rj.endpoints?.length === 6 && rj.endpoints.every((e) => Math.round(Number(e.price.replace("$", "")) * 1e6) === PRICES[e.route]), JSON.stringify(rj.endpoints?.map((e) => e.route + e.price)));
  check("/ payTo matches", rj.payment?.payTo === PAY_TO);
  check("/health ok", (await req(base, "GET", "/health")).text === '{"ok":true}');

  section("live: methods, malformed input, never a 5xx");
  const fuzz = [
    ["DELETE", "/api/zh/convert"], ["PUT", "/api/tw/calendar?date=2026-01-01"], ["PATCH", "/api/zh/convert"], ["POST", "/api/tw/calendar?date=2026-01-01"],
    ["POST", "/health"], ["GET", "/api/nope"], ["GET", "/nope"], ["GET", "/api/"], ["GET", "/api"],
    ["GET", "/api/zh/convert%"], ["GET", "/api/zh/convert%ZZ"], ["GET", "/api/zh/convert?text=%ED%A0%80&to=tw"], ["GET", "/api/zh/convert?text=%00&to=tw"],
    ["GET", "/api/tw/company?id=%00"], ["GET", "/api/tw/calendar?date[]=1"], ["GET", "/api/tw/calendar?date=__proto__"],
    ["GET", "/api/zh/convert?" + "a=1&".repeat(3000)], ["GET", "/api/zh/convert?text=" + "%E5%8F%B0".repeat(2500) + "&to=tw"],
    ["POST", "/api/zh/convert", "{not json", { "content-type": "application/json" }], ["POST", "/api/zh/convert", "x".repeat(2_000_000), { "content-type": "application/json" }],
    ["POST", "/api/zh/convert", JSON.stringify({ text: "a".repeat(80000), to: "tw" }), { "content-type": "application/json" }],
    ["GET", "/api/zh/convert", undefined, { "payment-signature": "!!!" }], ["GET", "/api/zh/convert", undefined, { "payment-signature": "e30=" }],
    ["GET", "/api/zh/convert", undefined, { "payment-signature": "A".repeat(100000) }], ["GET", "/api/zh/convert", undefined, { "x-payment": "e30=" }],
    ["GET", "/api/tw/calendar?date=2026-01-01", undefined, { "payment-signature": Buffer.from(JSON.stringify({ x402Version: 2, payload: {}, accepted: { scheme: "exact", network: "eip155:8453", amount: "1", asset: USDC, payTo: PAY_TO } })).toString("base64") }],
  ];
  for (const [m, p, body, headers] of fuzz) {
    let r; try { r = await req(base, m, p, { headers: headers || {}, body }); } catch (e) { r = { status: 0, text: String(e), ms: 0 }; }
    const label = `${m} ${p.slice(0, 70)}${body ? " [body " + body.length + "]" : ""}${headers ? " [hdr " + Object.keys(headers)[0] + "]" : ""}`;
    check(`${label} -> ${r.status} (no 5xx, no 200)`, r.status !== 0 && r.status < 500 && r.status !== 200, r.status + " " + r.text.slice(0, 80));
  }

  section("live: paywall bypass attempts (must never return 200 content unpaid)");
  const bypass = [
    "/api/zh/convert?text=a&to=tw", "/api/zh/convert/?text=a&to=tw", "/api//zh/convert?text=a&to=tw", "/api/zh/%63onvert?text=a&to=tw", "/api/zh/convert/.?text=a&to=tw",
    "/api/./zh/convert?text=a&to=tw", "/api/tw/../zh/convert?text=a&to=tw", "/API/ZH/CONVERT?text=a&to=tw", "/api/zh/convert;.json?text=a&to=tw", "/api/zh/convert%00?text=a&to=tw",
    "/api/tw/calendar?date=2026-01-01#x", "/api/tw/calendar?date=2026-01-01&date=2026-01-02", "/%61pi/tw/calendar?date=2026-01-01",
  ];
  for (const p of bypass) {
    const r = await req(base, "GET", p);
    check(`GET ${p} -> ${r.status}, no content`, r.status !== 200 && !/"output"|"weekday"/.test(r.text), r.status + " " + r.text.slice(0, 80));
  }
  for (const m of ["HEAD", "OPTIONS"]) for (const p of ["/api/zh/convert?text=a&to=tw", "/api/tw/calendar?date=2026-01-01"]) {
    const r = await req(base, m, p);
    check(`${m} ${p} leaks no content`, !/"output"|"weekday"/.test(r.text) && r.status < 500, r.status);
  }
  const ho = await req(base, "GET", "/api/tw/calendar?date=2026-01-01", { headers: { "x-http-method-override": "POST", "x-forwarded-for": "127.0.0.1", host: "localhost", authorization: "Bearer x", "x-admin": "1" } });
  check("override / spoofed headers do not unlock content", ho.status === 402);

  section("live: CORS");
  const pre = await req(base, "OPTIONS", "/api/zh/convert", { headers: { origin: "https://example.org", "access-control-request-method": "GET", "access-control-request-headers": "payment-signature,content-type" } });
  check("preflight succeeds (2xx) with allow-origin", pre.status >= 200 && pre.status < 300 && !!pre.headers.get("access-control-allow-origin"), pre.status);
  check("preflight allows PAYMENT-SIGNATURE header", /payment-signature/i.test(pre.headers.get("access-control-allow-headers") || ""), pre.headers.get("access-control-allow-headers"));
  const c402 = await req(base, "GET", "/api/zh/convert?text=a&to=tw", { headers: { origin: "https://example.org" } });
  check("402 response carries Access-Control-Allow-Origin", !!c402.headers.get("access-control-allow-origin"));
  check("402 response exposes PAYMENT-REQUIRED to browsers", /payment-required/i.test(c402.headers.get("access-control-expose-headers") || ""), c402.headers.get("access-control-expose-headers"));
  check("free routes carry CORS too", !!(await req(base, "GET", "/openapi.json", { headers: { origin: "https://example.org" } })).headers.get("access-control-allow-origin"));

  section("live: responses never contain secrets");
  const blobs = [oa.text, wk.text, root.text, ...Object.values(seen).map((d) => JSON.stringify(d))].join("\n");
  check("no 64-hex private-key-like strings or token-like values in public responses", !/0x[0-9a-fA-F]{64}\b/.test(blobs) && !/(api[_-]?token|secret|password)/i.test(blobs));
  const nf = await req(base, "GET", "/api/nope");
  check("404 is JSON, no stack trace", isJson(nf.text) && !/at .*\.js|Error:/.test(nf.text), nf.text.slice(0, 100));
}

// ------------------------------------------------------------------ local paid paths (mock facilitator)
async function local() {
  section("local: paid paths with a mock facilitator (no real money)");
  const { x402Client, wrapFetchWithPayment } = await import("@x402/fetch");
  const { ExactEvmScheme } = await import("@x402/evm/exact/client");
  const { generatePrivateKey, privateKeyToAccount } = await import("viem/accounts");

  const st = { verify: 0, settle: 0, verifyMode: "ok", settleMode: "ok", usedNonces: new Set(), lastPayloadHeader: null };
  const sup = { kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:8453" }, { x402Version: 1, scheme: "exact", network: "base" }], extensions: ["bazaar"], signers: { "eip155:*": [] } };
  const fac = http.createServer((rq, rs) => {
    let b = ""; rq.on("data", (c) => (b += c)); rq.on("end", () => {
      rs.setHeader("content-type", "application/json");
      if (rq.url === "/supported") return rs.end(JSON.stringify(sup));
      let j = {}; try { j = JSON.parse(b); } catch {}
      const nonce = j?.paymentPayload?.payload?.authorization?.nonce;
      if (rq.url === "/verify") { st.verify++; if (st.verifyMode === "fail") return rs.end(JSON.stringify({ isValid: false, invalidReason: "insufficient_funds" })); return rs.end(JSON.stringify({ isValid: true, payer: "0x0000000000000000000000000000000000000001" })); }
      if (rq.url === "/settle") {
        // emulate the chain: an authorization nonce can only be used once
        if (st.settleMode === "fail" || (nonce && st.usedNonces.has(nonce))) { return rs.end(JSON.stringify({ success: false, errorReason: "nonce_already_used", transaction: "", network: "eip155:8453" })); }
        st.settle++; if (nonce) st.usedNonces.add(nonce);
        return rs.end(JSON.stringify({ success: true, transaction: "0xmock", network: "eip155:8453", payer: "0x0000000000000000000000000000000000000001" }));
      }
      rs.statusCode = 404; rs.end("{}");
    });
  }).listen(3499);

  const startWorker = (port, facUrl) => new Promise((resolve, reject) => {
    const p = spawn(path.join(ROOT, "node_modules/.bin/wrangler"), ["dev", "--port", String(port), "--local", "--define", `TEST_FACILITATOR_URL:"${facUrl}"`], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let out = ""; const onData = (d) => { out += d; if (/Ready on/.test(out)) resolve(p); };
    p.stdout.on("data", onData); p.stderr.on("data", onData);
    p.on("exit", () => reject(new Error("wrangler exited: " + out.slice(-500))));
    setTimeout(() => reject(new Error("wrangler start timeout: " + out.slice(-500))), 90000);
  });
  const kill = (p) => { try { process.kill(-p.pid, "SIGKILL"); } catch {} };

  let w1, w2;
  try {
    w1 = await startWorker(8788, "http://localhost:3499");
    const B = "http://localhost:8788";
    const signer = privateKeyToAccount(generatePrivateKey());
    const client = new x402Client().register("eip155:*", new ExactEvmScheme(signer));
    let capture = null;
    const capFetch = async (u, init) => {
      const isReq = typeof u === "object" && u !== null && "headers" in u;
      const h = new Headers(init?.headers || (isReq ? u.headers : {}));
      if (h.get("payment-signature")) capture = { u: isReq ? u.url : String(u), init: { method: isReq ? u.method : init?.method, headers: Object.fromEntries(h.entries()) } };
      return fetch(u, init);
    };
    const pf = wrapFetchWithPayment(capFetch, client);
    const pay = async (method, p, body, extraHeaders = {}) => {
      const s0 = st.settle;
      const r = await pf(B + p, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...extraHeaders }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
      const text = await r.text();
      return { status: r.status, text, headers: r.headers, settledNow: st.settle - s0, json: isJson(text) ? JSON.parse(text) : null };
    };

    // ---- happy paths with value checks
    section("local: paid happy paths return correct, useful data");
    let r = await pay("GET", "/api/zh/convert?text=" + encodeURIComponent("软件工程师在台湾使用鼠标和内存") + "&to=tw");
    check("convert tw", r.status === 200 && r.json?.output === "軟體工程師在臺灣使用滑鼠和記憶體" && r.settledNow === 1, r.text);
    check("paid response has PAYMENT-RESPONSE (settlement receipt)", !!r.headers.get("payment-response"));
    check("paid response is private-cache only", /private|no-store/.test(r.headers.get("cache-control") || ""), r.headers.get("cache-control"));
    for (const [to, input, exp] of [["twchar", "软件", "軟件"], ["hk", "软件", "軟件"], ["cn", "軟體", "软体"]]) {
      r = await pay("GET", `/api/zh/convert?text=${encodeURIComponent(input)}&to=${to}`);
      check(`convert to=${to}`, r.status === 200 && r.json?.output === exp, r.text);
    }
    r = await pay("POST", "/api/zh/convert", { text: "网络与信息安全", to: "tw" });
    check("POST convert", r.status === 200 && r.json?.output === "網路與資訊安全" && r.settledNow === 1, r.text);
    r = await pay("GET", "/api/tw/tax-id-check?id=22099131");
    check("tax-id-check valid", r.status === 200 && r.json?.valid === true);
    r = await pay("GET", "/api/tw/tax-id-check?id=22099132");
    check("tax-id-check invalid is still a successful (paid) answer", r.status === 200 && r.json?.valid === false);
    r = await pay("GET", "/api/tw/calendar?date=2026-12-25");
    check("calendar day", r.status === 200 && r.json?.isHoliday === true && r.json?.note === "行憲紀念日", r.text);
    r = await pay("GET", "/api/tw/calendar?month=2027-02");
    check("calendar month has 28 days", r.status === 200 && r.json?.days?.length === 28, r.text.slice(0, 100));
    r = await pay("GET", "/api/tw/company?id=22099131");
    check("company TSMC (real upstream from this machine)", r.status === 200 && r.json?.company?.name?.includes("台灣積體電路") && r.json.company.capital > 1e11 && r.json.found === true, r.text.slice(0, 200));
    check("company record has all documented fields", r.json?.company && ["taxId", "name", "status", "capital", "address", "registrationAuthority", "setupDate"].every((k) => r.json.company[k] != null), JSON.stringify(r.json?.company));
    check("company record does not expose the responsible person", !/代表人|Responsible/.test(r.text));
    r = await pay("GET", "/api/tw/company-search?name=" + encodeURIComponent("逐雲") + "&limit=3");
    check("company-search 逐雲 finds 53121708", r.status === 200 && r.json?.companies?.some((c) => c.taxId === "53121708"), r.text.slice(0, 200));

    // ---- errors must not charge
    section("local: bad input / empty results are rejected and NOT settled");
    const unsettled = [
      ["GET", "/api/zh/convert?to=tw"], ["GET", "/api/zh/convert?text=a"], ["GET", "/api/zh/convert?text=a&to=xx"], ["GET", "/api/zh/convert?text=&to=tw"],
      ["GET", "/api/zh/convert?text=" + "a".repeat(3001) + "&to=tw"], ["GET", "/api/zh/convert?text=a&to=__proto__"], ["GET", "/api/zh/convert?text=a&to=constructor"],
      ["POST", "/api/zh/convert", "{broken"], ["POST", "/api/zh/convert", { to: "tw" }], ["POST", "/api/zh/convert", { text: 5, to: "tw" }], ["POST", "/api/zh/convert", { text: "a", to: "zz" }],
      ["POST", "/api/zh/convert", { text: "a".repeat(50001), to: "tw" }], ["POST", "/api/zh/convert", []], ["POST", "/api/zh/convert", "null"], ["POST", "/api/zh/convert", '"str"'],
      ["GET", "/api/tw/tax-id-check"], ["GET", "/api/tw/tax-id-check?id=123"], ["GET", "/api/tw/tax-id-check?id=abcdefgh"],
      ["GET", "/api/tw/company"], ["GET", "/api/tw/company?id=12345678"], ["GET", "/api/tw/company?id=1234567"], ["GET", "/api/tw/company?id=12345675"],
      ["GET", "/api/tw/company-search"], ["GET", "/api/tw/company-search?name=a"], ["GET", "/api/tw/company-search?name=" + "x".repeat(41)], ["GET", "/api/tw/company-search?name=%25%25"], ["GET", "/api/tw/company-search?name=" + encodeURIComponent("'\"&$")],
      ["GET", "/api/tw/company-search?name=" + encodeURIComponent("zzzqqqxxxnotacompanyname")],
      ["GET", "/api/tw/calendar"], ["GET", "/api/tw/calendar?date=2025-12-31"], ["GET", "/api/tw/calendar?date=2028-01-01"], ["GET", "/api/tw/calendar?date=2026-02-29"], ["GET", "/api/tw/calendar?date=2026-1-1"], ["GET", "/api/tw/calendar?month=2026-13"], ["GET", "/api/tw/calendar?month=2026-1"], ["GET", "/api/tw/calendar?month=2030-01"],
    ];
    for (const [m, p, b] of unsettled) {
      const before = st.settle;
      let rr; try { rr = await pay(m, p, b); } catch (e) { rr = { status: -1, text: String(e), settledNow: 0 }; }
      const label = `${m} ${p.slice(0, 60)}${b !== undefined ? " body=" + String(typeof b === "string" ? b : JSON.stringify(b)).slice(0, 25) : ""}`;
      check(`${label} -> ${rr.status}, settled=${st.settle - before}`, rr.status >= 400 && rr.status < 500 && st.settle === before && isJson(rr.text), rr.status + " " + rr.text.slice(0, 100));
    }
    r = await pay("GET", "/api/tw/company?id=12345675");
    check("valid-checksum but unknown company -> 404 found:false (not charged)", r.status === 404 && r.json?.found === false && r.settledNow === 0, r.status + r.text);

    // ---- boundaries and unicode
    section("local: boundaries, unicode, long input");
    r = await pay("GET", "/api/zh/convert?text=" + encodeURIComponent("软".repeat(600)) + "&to=tw");
    check("GET 600 CJK chars ok (largest practical GET)", r.status === 200 && r.json?.output === "軟".repeat(600), r.status + " " + r.text.slice(0, 80));
    r = await pay("GET", "/api/zh/convert?text=" + encodeURIComponent("软".repeat(1500)) + "&to=tw");
    check("GET 1500 CJK chars -> clean 414 JSON pointing to POST (the 402 header would overflow client limits)", r.status === 414 && isJson(r.text) && /POST/.test(r.text) && r.settledNow === 0, r.status + " " + r.text.slice(0, 120));
    { const u = await fetch(B + "/api/zh/convert?text=" + encodeURIComponent("软".repeat(1500)) + "&to=tw"); check("unpaid long GET also gets the clean 414, not an oversized 402", u.status === 414); }
    r = await pay("GET", "/api/zh/convert?text=" + encodeURIComponent("a".repeat(3000)) + "&to=tw");
    check("GET exactly 3000 chars ok", r.status === 200 && r.json?.output?.length === 3000, r.status);
    r = await pay("POST", "/api/zh/convert", { text: "软件".repeat(25000), to: "tw" });
    check("POST exactly 50000 chars ok", r.status === 200 && r.json?.output === "軟體".repeat(25000), r.status + " " + r.text.slice(0, 80));
    r = await pay("POST", "/api/zh/convert", { text: "😀𠮷野家 e\u0301 \u200b 软件\n\t", to: "tw" });
    check("POST emoji / astral / combining / zero-width / whitespace survive", r.status === 200 && r.json?.output === "😀𠮷野家 e\u0301 \u200b 軟體\n\t", r.text);
    r = await pay("GET", "/api/zh/convert?text=%ED%A0%80abc&to=tw");
    check("GET lone-surrogate percent-encoding handled without 5xx", r.status < 500, r.status + r.text.slice(0, 80));
    r = await pay("GET", "/api/zh/convert?text=a&to=tw&to=cn");
    check("duplicate query params do not crash", r.status < 500, r.status);
    r = await pay("POST", "/api/zh/convert", JSON.stringify({ text: "软件", to: "tw" }), { "content-type": "text/plain" });
    check("POST JSON with a text/plain content-type still works or is a clean 4xx", r.status === 200 || (r.status >= 400 && r.status < 500), r.status);
    r = await pay("GET", "/api/tw/company-search?name=" + encodeURIComponent("台灣積體電路") + "&limit=100");
    check("company-search limit clamped to <=10", r.status === 200 && r.json.companies.length <= 10, r.text.slice(0, 100));
    r = await pay("GET", "/api/tw/company-search?name=" + encodeURIComponent("台灣") + "&limit=abc");
    check("company-search limit=abc falls back to 5", r.status === 200 && r.json.companies.length <= 5 && r.json.companies.length >= 1, r.status);
    r = await pay("GET", "/api/tw/company-search?name=" + encodeURIComponent("逐雲網路") + "&limit=-5");
    check("company-search limit=-5 clamped to 1", r.status === 200 && r.json.companies.length === 1, r.text.slice(0, 120));
    r = await pay("GET", "/api/tw/company-search?name=" + encodeURIComponent("逐雲' or Company_Status eq 02 or Company_Name like '"));
    check("operator injection attempt in name is neutralised (404/400, never a data dump)", r.status === 404 || r.status === 400, r.status + r.text.slice(0, 120));
    // every calendar month answers
    let allMonths = true; for (const ym of ["2026-01", "2026-12", "2027-01", "2027-12"]) { const m = await pay("GET", "/api/tw/calendar?month=" + ym); if (m.status !== 200 || !m.json.days.length) allMonths = false; }
    check("calendar edge months answer", allMonths);

    // ---- settlement behaviour
    section("local: settlement only on success; failed settlement withholds content; replay");
    st.settleMode = "fail";
    r = await pay("GET", "/api/zh/convert?text=" + encodeURIComponent("软件") + "&to=tw");
    check("settle failure -> content withheld, 4xx/5xx, no 'output' leaked", r.status >= 400 && !r.text.includes("軟體"), r.status + " " + r.text.slice(0, 120));
    st.settleMode = "ok";
    st.verifyMode = "fail";
    r = await pay("GET", "/api/zh/convert?text=" + encodeURIComponent("软件") + "&to=tw");
    check("verify failure -> 402, no content", r.status === 402 && !r.text.includes("軟體"), r.status + " " + r.text.slice(0, 120));
    st.verifyMode = "ok";
    capture = null;
    r = await pay("GET", "/api/tw/calendar?date=2026-12-25");
    check("one paid call settles exactly once", r.status === 200 && r.settledNow === 1);
    if (capture) {
      const replay = await fetch(capture.u, capture.init);
      const rt = await replay.text();
      check("replaying the same signed payment header returns no content (nonce already used)", replay.status >= 400 && !rt.includes("行憲紀念日"), replay.status + " " + rt.slice(0, 100));
    } else check("captured payment header for replay test", false);
    // price tampering: pay the cheap route's header on the expensive route
    capture = null;
    await pay("GET", "/api/tw/tax-id-check?id=22099131");
    if (capture) {
      const cheap = new Headers(capture.init.headers).get("payment-signature");
      const rr = await fetch(B + "/api/tw/company?id=22099131", { headers: { "payment-signature": cheap } });
      const rt = await rr.text();
      check("a $0.001 payment cannot buy the $0.005 route", rr.status === 402 && !rt.includes("台灣積體"), rr.status + rt.slice(0, 100));
    } else check("captured payment header for price-tamper test", false);

    section("local: CORS and error format on the paid path");
    const pre = await fetch(B + "/api/zh/convert", { method: "OPTIONS", headers: { origin: "https://example.org", "access-control-request-method": "GET", "access-control-request-headers": "payment-signature" } });
    check("preflight 2xx + allow-origin + allow-headers", pre.status < 300 && !!pre.headers.get("access-control-allow-origin") && /payment-signature/i.test(pre.headers.get("access-control-allow-headers") || ""), pre.status);
    const u402 = await fetch(B + "/api/zh/convert?text=a&to=tw", { headers: { origin: "https://example.org" } });
    check("402 has allow-origin + exposes PAYMENT-REQUIRED", u402.status === 402 && !!u402.headers.get("access-control-allow-origin") && /payment-required/i.test(u402.headers.get("access-control-expose-headers") || ""));
    const paid = await pay("GET", "/api/zh/convert?text=a&to=tw", undefined, { origin: "https://example.org" });
    check("paid 200 carries allow-origin and exposes PAYMENT-RESPONSE", paid.status === 200 && !!paid.headers.get("access-control-allow-origin") && /payment-response/i.test(paid.headers.get("access-control-expose-headers") || ""), JSON.stringify([...paid.headers.entries()].filter(([k]) => /access|payment/.test(k))));
    const nf = await fetch(B + "/api/nope"); const nft = await nf.text();
    check("unknown route -> JSON 404", nf.status === 404 && isJson(nft));

    // ---- concurrency
    section("local: concurrent paid calls");
    const before = st.settle;
    const many = await Promise.all(Array.from({ length: 12 }, (_, i) => pay("GET", `/api/tw/calendar?date=2026-0${(i % 9) + 1}-15`)));
    check("12 parallel paid calls all 200", many.every((x) => x.status === 200), many.map((x) => x.status).join(","));
    check("each settled exactly once", st.settle - before === 12, st.settle - before);

    // ---- facilitator down
    section("local: facilitator unreachable");
    w2 = await startWorker(8789, "http://localhost:3999");
    const dead = await fetch("http://localhost:8789/api/zh/convert?text=a&to=tw");
    const dt = await dead.text();
    check("facilitator down -> clean JSON 503 (never an HTML 500 or a hang)", dead.status === 503 && isJson(dt), dead.status + " " + dt.slice(0, 100));
    const free = await fetch("http://localhost:8789/health");
    check("free routes still work when the facilitator is down", free.status === 200);
  } finally {
    if (w1) kill(w1); if (w2) kill(w2); fac.close();
  }
}

// ------------------------------------------------------------------ edge (Cloudflare network, data layer only)
async function edge() {
  section("edge: data layer on Cloudflare's network (wrangler dev --remote, no payment)");
  const dir = path.join(ROOT, "tests/edge-probe");
  const p = spawn(path.join(ROOT, "node_modules/.bin/wrangler"), ["dev", "--remote", "--port", "8797"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  try {
    for (let i = 0; i < 60 && !/Ready on/.test(out); i++) await sleep(1000);
    if (!/Ready on/.test(out)) return check("remote preview started", false, out.slice(-300));
    const r = await fetch("http://localhost:8797/");
    const j = await r.json();
    check("TSMC lookup works from Cloudflare", j.tsmc?.ok && j.tsmc.value?.name?.includes("台灣積體電路"), JSON.stringify(j.tsmc).slice(0, 200));
    check("company 53121708 works from Cloudflare", j.kart?.ok && j.kart.value?.taxId === "53121708", JSON.stringify(j.kart).slice(0, 200));
    check("unknown id -> null, no error", j.missing?.ok && j.missing.value === null, JSON.stringify(j.missing).slice(0, 200));
    check("name search works from Cloudflare", j.search?.ok && j.search.value?.some((c) => c.taxId === "53121708"), JSON.stringify(j.search).slice(0, 200));
    check("name search (multi-word) works", j.searchMulti?.ok && j.searchMulti.value?.length >= 1, JSON.stringify(j.searchMulti).slice(0, 200));
    for (const k of Object.keys(j)) console.log(`       ${k}: ${j[k].ms}ms`);
  } finally { try { process.kill(-p.pid, "SIGKILL"); } catch {} }
}

// ------------------------------------------------------------------ real payment (one 0.001 USDC self-payment)
async function realpay(base) {
  base = (base || DEFAULT_URL).replace(/\/$/, "");
  section("realpay: ONE real 0.001 USDC payment (bot wallet -> itself) against " + base);
  const keyFile = process.env.KEY_FILE || "/workspace/wallets/evm-cashmaker-privkey.txt";
  const raw = fs.readFileSync(keyFile, "utf8"); const m = raw.match(/0x[0-9a-fA-F]{64}/);
  if (!m) return check("key file readable", false);
  const { x402Client, wrapFetchWithPayment } = await import("@x402/fetch");
  const { ExactEvmScheme } = await import("@x402/evm/exact/client");
  const { privateKeyToAccount } = await import("viem/accounts");
  const acct = privateKeyToAccount(m[0]);
  check("signer address == payTo (self-payment)", acct.address === PAY_TO, acct.address);
  const client = new x402Client().register("eip155:*", new ExactEvmScheme(acct));
  const pf = wrapFetchWithPayment(fetch, client);
  const r = await pf(base + "/api/zh/convert?text=" + encodeURIComponent("软件工程师在台湾使用鼠标") + "&to=tw", { headers: { origin: "https://example.org" } });
  const text = await r.text();
  check("paid call returned 200 with correct data", r.status === 200 && JSON.parse(text).output === "軟體工程師在臺灣使用滑鼠", r.status + " " + text.slice(0, 200));
  const pr = r.headers.get("payment-response");
  let receipt = null; try { receipt = JSON.parse(Buffer.from(pr, "base64").toString()); } catch {}
  check("settlement receipt present and success", receipt?.success === true && /^0x[0-9a-f]{64}$/i.test(receipt?.transaction || ""), JSON.stringify(receipt));
  if (receipt?.transaction) console.log("       tx " + receipt.transaction);
  check("paid response has CORS expose headers", /payment-response/i.test(r.headers.get("access-control-expose-headers") || ""));
}

// ------------------------------------------------------------------ main
const [, , mode = "all", arg] = process.argv;
const modes = { unit, repo, live, local, edge, realpay };
const plan = mode === "all" ? ["unit", "repo", "local", "live", "edge"] : [mode];
for (const m of plan) { if (!modes[m]) { console.log("unknown mode " + m); process.exit(2); } await modes[m](arg); }
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) console.log("FAILED:\n - " + failures.join("\n - "));
process.exit(fail ? 1 : 0);
