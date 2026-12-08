import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { bazaarResourceServerExtension } from "@x402/extensions/bazaar";
import { buildRoutes, serviceInfo } from "./routes.js";
import { convertZh, validTaxId, companyById, companyByName, calendarDay, calendarMonth, calendarYears } from "./lib.js";

const PAY_TO = process.env.PAY_TO || "0xEF120343355D8cf408C786A9959a32A1DDfc890D";
const NETWORK = process.env.NETWORK || "eip155:8453"; // Base mainnet
const FACILITATOR = process.env.FACILITATOR_URL || "https://facilitator.payai.network";
const PORT = process.env.PORT || 3000;

const app = express();
app.set("trust proxy", true);
app.use(express.json({ limit: "100kb" }));

const routes = buildRoutes({ payTo: PAY_TO, network: NETWORK });

const resourceServer = new x402ResourceServer(new HTTPFacilitatorClient({ url: FACILITATOR }))
  .register(NETWORK, new ExactEvmScheme())
  .registerExtension(bazaarResourceServerExtension);

// ---- free endpoints (registered before the paywall) ----
app.get("/health", (_req, res) => res.json({ ok: true }));
app.get("/", (_req, res) => res.json(serviceInfo({ payTo: PAY_TO, network: NETWORK, facilitator: FACILITATOR, routes, calendarYears })));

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
