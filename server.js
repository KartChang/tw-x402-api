import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { bazaarResourceServerExtension, declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { convertZh, validTaxId, companyById, companyByName, calendarDay, calendarMonth, calendarYears } from "./lib.js";

const PAY_TO = process.env.PAY_TO || "0xAc8503fa926836249a2395Ba3F4114706ccd958b";
const NETWORK = process.env.NETWORK || "eip155:8453"; // Base mainnet
const FACILITATOR = process.env.FACILITATOR_URL || "https://facilitator.payai.network";
const PORT = process.env.PORT || 3000;

const app = express();
app.set("trust proxy", true);
app.use(express.json({ limit: "100kb" }));

const accepts = (price) => [{ scheme: "exact", price, network: NETWORK, payTo: PAY_TO, maxTimeoutSeconds: 60 }];
const str = (description, example) => ({ type: "string", description, example });

const routes = {
  "GET /api/zh/convert": {
    accepts: accepts("$0.001"),
    description: "Convert Chinese text between Simplified and Traditional. to=tw gives Taiwan-standard Traditional with Taiwan vocabulary (软件→軟體); to=cn gives Simplified. Max 3000 chars.",
    mimeType: "application/json",
    extensions: declareDiscoveryExtension({
      input: { text: "软件工程师在台湾使用鼠标", to: "tw" },
      inputSchema: { properties: { text: str("Text to convert, max 3000 chars", "软件工程师"), to: { type: "string", enum: ["tw", "twchar", "hk", "cn"], description: "tw: Taiwan Traditional + Taiwan phrases; twchar: Taiwan characters only; hk: Hong Kong Traditional; cn: Simplified" } }, required: ["text", "to"] },
      output: { example: { to: "tw", input: "软件工程师", output: "軟體工程師" } },
    }),
  },
  "POST /api/zh/convert": {
    accepts: accepts("$0.002"),
    description: "Convert long Chinese text (up to 50,000 chars) between Simplified and Traditional. JSON body {text, to}. to=tw gives Taiwan-standard Traditional with Taiwan vocabulary; to=cn gives Simplified.",
    mimeType: "application/json",
    extensions: declareDiscoveryExtension({
      bodyType: "json",
      input: { text: "软件工程师在台湾使用鼠标", to: "tw" },
      inputSchema: { properties: { text: str("Text to convert, max 50000 chars", "软件工程师"), to: { type: "string", enum: ["tw", "twchar", "hk", "cn"] } }, required: ["text", "to"] },
      output: { example: { to: "tw", input: "软件工程师", output: "軟體工程師" } },
    }),
  },
  "GET /api/tw/company": {
    accepts: accepts("$0.005"),
    description: "Look up a Taiwan company by 8-digit business ID (統一編號) from the official government registry (GCIS open data): name, status, capital, address, registration authority, setup date. Includes checksum validity.",
    mimeType: "application/json",
    extensions: declareDiscoveryExtension({
      input: { id: "22099131" },
      inputSchema: { properties: { id: str("8-digit Taiwan business ID (統一編號)", "22099131") }, required: ["id"] },
      output: { example: { id: "22099131", checksumValid: true, found: true, company: { taxId: "22099131", name: "台灣積體電路製造股份有限公司", status: "核准設立", capital: 280500000000, address: "新竹科學園區新竹市力行六路8號", setupDate: "1987-02-21" } } },
    }),
  },
  "GET /api/tw/company-search": {
    accepts: accepts("$0.005"),
    description: "Search active Taiwan companies by (part of) the registered Chinese name from the official GCIS registry. Returns up to 10 matches with business ID, name, capital, address and setup date.",
    mimeType: "application/json",
    extensions: declareDiscoveryExtension({
      input: { name: "逐雲", limit: "5" },
      inputSchema: { properties: { name: str("Part of the registered Chinese company name", "逐雲"), limit: str("Max results 1-10, default 5", "5") }, required: ["name"] },
      output: { example: { name: "逐雲", count: 1, companies: [{ taxId: "53121708", name: "逐雲網路股份有限公司", status: "核准設立" }] } },
    }),
  },
  "GET /api/tw/calendar": {
    accepts: accepts("$0.001"),
    description: "Taiwan official work calendar (2026-2027): is a date a holiday or workday, with holiday name, incl. make-up workdays and national holidays. Query date=YYYY-MM-DD, or month=YYYY-MM for the full month.",
    mimeType: "application/json",
    extensions: declareDiscoveryExtension({
      input: { date: "2027-01-01" },
      inputSchema: { properties: { date: str("Date YYYY-MM-DD (2026 or 2027)", "2027-01-01"), month: str("Alternative to date: month YYYY-MM", "2027-02") } },
      output: { example: { date: "2027-01-01", weekday: "五", isHoliday: true, isWorkday: false, note: "開國紀念日" } },
    }),
  },
  "GET /api/tw/tax-id-check": {
    accepts: accepts("$0.001"),
    description: "Validate a Taiwan 8-digit business ID (統一編號) checksum offline, using the current rule (divisor 5). No registry lookup; tells whether the number can be a real ID.",
    mimeType: "application/json",
    extensions: declareDiscoveryExtension({
      input: { id: "22099131" },
      inputSchema: { properties: { id: str("8-digit Taiwan business ID", "22099131") }, required: ["id"] },
      output: { example: { id: "22099131", valid: true } },
    }),
  },
};

const resourceServer = new x402ResourceServer(new HTTPFacilitatorClient({ url: FACILITATOR }))
  .register(NETWORK, new ExactEvmScheme())
  .registerExtension(bazaarResourceServerExtension);

// ---- free endpoints (registered before the paywall) ----
app.get("/health", (_req, res) => res.json({ ok: true }));
app.get("/", (_req, res) => res.json({
  service: "Taiwan & Chinese-language utilities for AI agents (x402)",
  payment: { protocol: "x402", network: NETWORK, asset: "USDC", payTo: PAY_TO, facilitator: FACILITATOR },
  endpoints: Object.entries(routes).map(([k, v]) => ({ route: k, price: v.accepts[0].price, description: v.description })),
  data: { company: "GCIS 經濟部商工登記公示資料 (government open data)", calendar: `行政院人事行政總處 office calendar ${calendarYears.join(", ")}`, convert: "OpenCC" },
}));

app.use(paymentMiddleware(routes, resourceServer));

// ---- paid handlers ----
const bad = (res, msg) => res.status(400).json({ error: msg });

app.get("/api/zh/convert", (req, res) => {
  const { text, to } = req.query;
  if (typeof text !== "string" || !text || text.length > 3000) return bad(res, "text required, max 3000 chars");
  try { res.json({ to, input: text, output: convertZh(text, to) }); } catch (e) { bad(res, e.message); }
});
app.post("/api/zh/convert", (req, res) => {
  const { text, to } = req.body || {};
  if (typeof text !== "string" || !text || text.length > 50000) return bad(res, "text required, max 50000 chars");
  try { res.json({ to, input: text, output: convertZh(text, to) }); } catch (e) { bad(res, e.message); }
});
app.get("/api/tw/tax-id-check", (req, res) => {
  const id = String(req.query.id || "");
  if (!/^\d{8}$/.test(id)) return bad(res, "id must be 8 digits");
  res.json({ id, valid: validTaxId(id) });
});
app.get("/api/tw/company", async (req, res) => {
  const id = String(req.query.id || "");
  if (!/^\d{8}$/.test(id)) return bad(res, "id must be 8 digits");
  const checksumValid = validTaxId(id);
  if (!checksumValid) return bad(res, "id fails the Taiwan business-ID checksum, so it cannot be a real company (not charged)");
  try {
    const company = await companyById(id);
    res.json({ id, checksumValid, found: !!company, company });
  } catch { res.status(502).json({ error: "registry temporarily unavailable" }); }
});
app.get("/api/tw/company-search", async (req, res) => {
  const name = String(req.query.name || "").trim();
  const limit = Math.min(10, Math.max(1, parseInt(req.query.limit, 10) || 5));
  if (name.length < 2 || name.length > 40) return bad(res, "name must be 2-40 chars");
  try {
    const companies = await companyByName(name, limit);
    res.json({ name, count: companies.length, companies });
  } catch { res.status(502).json({ error: "registry temporarily unavailable" }); }
});
app.get("/api/tw/calendar", (req, res) => {
  const { date, month } = req.query;
  if (typeof date === "string") {
    const d = calendarDay(date);
    return d ? res.json(d) : bad(res, `date must be YYYY-MM-DD within ${calendarYears.join("-")}`);
  }
  if (typeof month === "string" && /^\d{4}-\d{2}$/.test(month)) {
    const days = calendarMonth(month);
    return days.length ? res.json({ month, days }) : bad(res, "month out of range");
  }
  bad(res, "provide date=YYYY-MM-DD or month=YYYY-MM");
});

app.listen(PORT, "0.0.0.0", () => console.log(`x402 API on :${PORT} payTo=${PAY_TO} network=${NETWORK} facilitator=${FACILITATOR}`));
