import { declareDiscoveryExtension } from "@x402/extensions/bazaar";

// Shared paid-route config (prices + Bazaar discovery metadata) for Node (Express) and Cloudflare Workers (Hono).
export function buildRoutes({ payTo, network }) {
const accepts = (price) => [{ scheme: "exact", price, network, payTo, maxTimeoutSeconds: 60 }];
const str = (description, example) => ({ type: "string", description, example });

const routes = {
  "GET /api/zh/convert": {
    accepts: accepts("$0.001"),
    description: "Convert Chinese text between Simplified and Traditional. to=tw gives Taiwan-standard Traditional with Taiwan vocabulary (软件→軟體); to=cn gives Simplified. Max 3000 chars (the GET URL is limited to 6,000 characters, about 600 CJK characters once percent-encoded; use POST for longer text).",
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
    description: "Look up a Taiwan company by 8-digit business ID (統一編號) from an own copy of the official 財政部 全國營業(稅籍)登記資料集 (updated daily; falls back to the live GCIS registry if the ID is not in the copy): name, organization type, paid-in capital, address, setup date, industries, invoice status, head-office ID for branches. The response says which source answered and the data as-of date (dataAsOf). Not-found answers are free (404). Includes checksum validity.",
    mimeType: "application/json",
    extensions: declareDiscoveryExtension({
      input: { id: "22099131" },
      inputSchema: { properties: { id: str("8-digit Taiwan business ID (統一編號)", "22099131") }, required: ["id"] },
      output: { example: { id: "22099131", checksumValid: true, found: true, company: { taxId: "22099131", name: "台灣積體電路製造股份有限公司", status: "營業中", organizationType: "股份有限公司", paidInCapital: 259323700670, address: "新竹市東區科園里科學園區力行六路8號", setupDate: "1987-03-21", usesInvoice: true, industries: [{ code: "261199", name: "其他積體電路製造" }] }, source: "own-copy: MOF 全國營業(稅籍)登記資料集", dataAsOf: "2026-12-09" } },
    }),
  },
  "GET /api/tw/company-search": {
    accepts: accepts("$0.005"),
    description: "Search active Taiwan companies by (part of) the registered Chinese name (臺/台 and full/half-width are treated alike) from an own copy of the official 財政部 全國營業(稅籍)登記資料集, updated daily, with live GCIS as fallback. Returns up to 10 matches (largest companies first) with business ID, name, paid-in capital, address, setup date and industries, plus the source and the data as-of date. No match is a free 404.",
    mimeType: "application/json",
    extensions: declareDiscoveryExtension({
      input: { name: "逐雲", limit: "5" },
      inputSchema: { properties: { name: str("Part of the registered Chinese company name", "逐雲"), limit: str("Max results 1-10, default 5", "5") }, required: ["name"] },
      output: { example: { name: "逐雲", count: 1, companies: [{ taxId: "53121708", name: "逐雲網路股份有限公司", status: "營業中", organizationType: "股份有限公司", paidInCapital: 100000 }], source: "own-copy: MOF 全國營業(稅籍)登記資料集", dataAsOf: "2026-12-09" } },
    }),
  },
  "GET /api/tw/calendar": {
    accepts: accepts("$0.001"),
    description: "Taiwan official work calendar (2026-2027): is a date a holiday or workday, with holiday name, national holidays and make-up days off (補假). The government abolished make-up workdays (補班) from 2026, so a weekend day is never a workday in this range. Query date=YYYY-MM-DD, or month=YYYY-MM for the full month.",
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

  return routes;
}

export function serviceInfo({ payTo, network, facilitator, routes, calendarYears }) {
  return {
    service: "Taiwan & Chinese-language utilities for AI agents (x402)",
    payment: { protocol: "x402", network, asset: "USDC", payTo, facilitator },
    endpoints: Object.entries(routes).map(([k, v]) => ({ route: k, price: v.accepts[0].price, description: v.description })),
    data: { company: "財政部財政資訊中心 全國營業(稅籍)登記資料集 (own copy, updated daily; 政府資料開放授權條款－第1版) with live GCIS 經濟部商工登記公示資料 as fallback", calendar: `行政院人事行政總處 office calendar ${calendarYears.join(", ")}`, convert: "OpenCC" },
  };
}

function schemaOf(v) {
  if (Array.isArray(v)) return { type: "array", items: v.length ? schemaOf(v[0]) : {} };
  if (v === null || v === undefined) return { type: "object" };
  if (typeof v === "object") return { type: "object", properties: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, schemaOf(x)])) };
  if (typeof v === "number") return { type: Number.isInteger(v) ? "integer" : "number" };
  return { type: typeof v };
}

// OpenAPI 3.1 document for discovery (x402scan, agents). Paid routes carry x-payment-info + a 402 response.
export function openApiDoc({ routes, origin }) {
  const paths = {};
  for (const [key, r] of Object.entries(routes)) {
    const [method, path] = key.split(" ");
    const info = r.extensions?.bazaar?.info || {};
    const schema = r.extensions?.bazaar?.schema?.properties?.input?.properties || {};
    const amount = Number(String(r.accepts[0].price).replace("$", "")).toFixed(6);
    const inSchema = (schema.queryParams || schema.body || { type: "object" });
    const op = {
      operationId: (method + path).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""),
      summary: r.description.split(/[.:(]/)[0].trim().slice(0, 90),
      description: r.description,
      "x-payment-info": { price: { mode: "fixed", currency: "USD", amount }, protocols: [{ x402: {} }] },
      responses: {
        "200": { description: "Successful response", content: { "application/json": { schema: schemaOf(info.output?.example), example: info.output?.example } } },
        "402": { description: "Payment Required (x402 v2, USDC on Base)" },
        "400": { description: "Invalid input" },
      },
    };
    if (method === "GET") {
      const props = inSchema.properties || {};
      const req = new Set(inSchema.required || []);
      op.parameters = Object.entries(props).map(([name, sc]) => ({ name, in: "query", required: req.has(name), description: sc.description, schema: { ...sc } }));
    } else {
      op.requestBody = { required: true, content: { "application/json": { schema: { type: "object", ...inSchema }, example: info.input?.body } } };
    }
    paths[path] = { ...(paths[path] || {}), [method.toLowerCase()]: op };
  }
  paths["/"] = { get: { operationId: "service_info", summary: "Service info and price list", security: [], responses: { "200": { description: "Service info" } } } };
  paths["/health"] = { get: { operationId: "health_check", summary: "Health check", security: [], responses: { "200": { description: "OK" } } } };
  return {
    openapi: "3.1.0",
    info: {
      title: "Taiwan & Chinese-language utilities for AI agents (x402)",
      version: "1.1.0",
      description: "Pay-per-call utilities for Taiwan and Chinese text: Simplified/Traditional conversion with Taiwan vocabulary (OpenCC), Taiwan company registry lookup and search (own daily copy of the MOF business tax registry open data), Taiwan official work calendar (national holidays and make-up days off), and business-ID (統一編號) checksum validation. Payment: x402 v2, USDC on Base.",
      "x-guidance": "Every /api/* route is paid with x402 (USDC on Base, PayAI facilitator): call it, receive HTTP 402 with a PAYMENT-REQUIRED header, sign the payment and retry. Use GET /api/zh/convert?text=...&to=tw to turn Simplified Chinese into Taiwan Traditional with Taiwan wording; POST /api/zh/convert for long text. Use GET /api/tw/company?id=<8-digit 統一編號> for a registry record, GET /api/tw/company-search?name=<part of Chinese name> to find IDs, GET /api/tw/calendar?date=YYYY-MM-DD to know if a day is a Taiwan holiday or workday, GET /api/tw/tax-id-check?id=<8 digits> for an offline checksum.",
    },
    servers: [{ url: origin }],
    paths,
  };
}
