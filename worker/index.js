import { Hono } from "hono";
import { cors } from "hono/cors";
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { bazaarResourceServerExtension } from "@x402/extensions/bazaar";
import { buildRoutes, serviceInfo, openApiDoc } from "../routes.js";
import { convertZh, validTaxId, lookupCompany, searchCompanies, cleanName, setDatasetReader, datasetInfo, calendarDay, calendarMonth, calendarYears } from "../lib.js";

// Builds the Hono app (+ x402 resource server) from a config object.
function build(env) {
  const PAY_TO = env.PAY_TO || "0xEF120343355D8cf408C786A9959a32A1DDfc890D";
  const NETWORK = env.NETWORK || "eip155:8453"; // Base mainnet
  const FACILITATOR = env.FACILITATOR_URL || "https://facilitator.payai.network";

  const routes = buildRoutes({ payTo: PAY_TO, network: NETWORK });
  const resourceServer = new x402ResourceServer(new HTTPFacilitatorClient({ url: FACILITATOR }))
    .register(NETWORK, new ExactEvmScheme())
    .registerExtension(bazaarResourceServerExtension);

  const app = new Hono();
  // Browser-based agents need CORS (and must be able to read the x402 headers). Preflight never reaches the paywall.
  app.use("*", cors({
    origin: "*",
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Content-Type", "PAYMENT-SIGNATURE", "X-PAYMENT", "Authorization"],
    exposeHeaders: ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE", "X-PAYMENT-RESPONSE"],
    maxAge: 86400,
  }));
  // Hand our static data files (bundled in the Worker's assets, never served directly) to the lookup code.
  const shardCache = new Map();
  app.use("*", async (c, next) => {
    const assets = c.env?.ASSETS;
    if (assets && !datasetInstalled) {
      setDatasetReader(async (p) => {
        if (shardCache.has(p)) { const v = shardCache.get(p); shardCache.delete(p); shardCache.set(p, v); return v; }
        const r = await assets.fetch(new Request(`https://assets.internal/_d/${p}`));
        const t = r.status === 200 ? await r.text() : null;
        shardCache.set(p, t);
        if (shardCache.size > 64) shardCache.delete(shardCache.keys().next().value);
        return t;
      });
      datasetInstalled = true;
    }
    await next();
  });
  // Never leak a stack trace or an HTML 500 to a buyer: always JSON.
  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: "temporary server error, you were not charged" }, 500);
  });
  app.notFound((c) => c.json({ error: "not found", docs: "/openapi.json" }, 404));
  app.get("/health", async (c) => {
    // Free self-check: is our own copy of the registry present, and does a known record resolve from it?
    let dataset = null, selfTest = null;
    try {
      dataset = await datasetInfo();
      const r = dataset ? await lookupCompany("22099131") : null;
      selfTest = !!r?.company && r.source.startsWith("own-copy");
    } catch { selfTest = false; }
    return c.json({ ok: true, dataset, selfTest });
  });
  app.get("/openapi.json", (c) => c.json(openApiDoc({ routes, origin: new URL(c.req.url).origin })));
  app.get("/.well-known/x402", (c) => {
    const origin = new URL(c.req.url).origin;
    return c.json({ version: 1, resources: Object.keys(routes).map((k) => origin + k.split(" ")[1]).filter((v, i, a) => a.indexOf(v) === i), openapi: origin + "/openapi.json" });
  });
  app.get("/", (c) => c.json(serviceInfo({ payTo: PAY_TO, network: NETWORK, facilitator: FACILITATOR, routes, calendarYears })));

  // The x402 challenge echoes the full request URL inside the PAYMENT-REQUIRED header, and header blocks over ~16 KB
  // are rejected by common HTTP clients (Node/undici: "Headers Overflow"). So refuse very long URLs up front with a
  // clear message instead of handing the buyer an unreadable 402. Long text belongs in POST /api/zh/convert.
  app.use("/api/*", async (c, next) => {
    if (c.req.url.length > MAX_URL) return c.json({ error: `request URL longer than ${MAX_URL} characters; use POST /api/zh/convert with a JSON body for long text` }, 414);
    await next();
  });

  // Facilitator kinds are synced lazily, inside the first paid request (Workers forbid I/O in global scope,
  // and a promise created by one request can't be awaited by another). Cache the /supported response
  // per isolate so later cold instances don't refetch.
  app.use("/api/*", async (c, next) => {
    if (!facilitatorSynced) {
      try {
        await resourceServer.initialize();
        facilitatorSynced = true;
      } catch (e) {
        console.error("facilitator sync failed", e);
        return c.json({ error: "payment facilitator temporarily unavailable, try again shortly" }, 503);
      }
    }
    await next();
  });
  app.use(paymentMiddleware(routes, resourceServer, undefined, undefined, false));

  const bad = (c, msg) => c.json({ error: msg }, 400);

  app.get("/api/zh/convert", (c) => {
    const { text, to } = c.req.query();
    if (typeof text !== "string" || !text || text.length > 3000) return bad(c, "text required, max 3000 chars");
    try { return c.json({ to, input: text, output: convertZh(text, to) }); } catch (e) { return bad(c, e.message); }
  });
  app.post("/api/zh/convert", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const { text, to } = body || {};
    if (typeof text !== "string" || !text || text.length > 50000) return bad(c, "text required, max 50000 chars");
    try { return c.json({ to, input: text, output: convertZh(text, to) }); } catch (e) { return bad(c, e.message); }
  });
  app.get("/api/tw/tax-id-check", (c) => {
    const id = String(c.req.query("id") || "");
    if (!/^\d{8}$/.test(id)) return bad(c, "id must be 8 digits");
    return c.json({ id, valid: validTaxId(id) });
  });
  app.get("/api/tw/company", async (c) => {
    const id = String(c.req.query("id") || "");
    if (!/^\d{8}$/.test(id)) return bad(c, "id must be 8 digits");
    const checksumValid = validTaxId(id);
    if (!checksumValid) return bad(c, "id fails the Taiwan business-ID checksum, so it cannot be a real company (not charged)");
    try {
      const r = await lookupCompany(id);
      // Not charged when nothing is found (a 4xx response is never settled).
      if (!r.company) return c.json({ id, checksumValid, found: false, source: r.source, dataAsOf: r.dataAsOf, error: "no company with this business ID in the registry (not charged)" }, 404);
      return c.json({ id, checksumValid, found: true, company: r.company, source: r.source, dataAsOf: r.dataAsOf, ...(r.attribution ? { attribution: r.attribution } : {}) });
    } catch { return c.json({ error: "registry temporarily unavailable" }, 502); }
  });
  app.get("/api/tw/company-search", async (c) => {
    const name = String(c.req.query("name") || "").trim();
    const limit = Math.min(10, Math.max(1, parseInt(c.req.query("limit"), 10) || 5));
    if (name.length < 2 || name.length > 40) return bad(c, "name must be 2-40 chars");
    if (cleanName(name).length < 2) return bad(c, "name must contain at least 2 letters or characters");
    try {
      const r = await searchCompanies(name, limit);
      const companies = r.companies;
      if (!companies.length) return c.json({ name, count: 0, companies: [], source: r.source, dataAsOf: r.dataAsOf, error: "no active company matches this name (not charged)" }, 404);
      return c.json({ name, count: companies.length, companies, source: r.source, dataAsOf: r.dataAsOf, ...(r.attribution ? { attribution: r.attribution } : {}) });
    } catch (e) {
      if (e instanceof RangeError) return bad(c, e.message);
      return c.json({ error: "registry temporarily unavailable (not charged)" }, 502);
    }
  });
  app.get("/api/tw/calendar", (c) => {
    const date = c.req.query("date");
    const month = c.req.query("month");
    if (typeof date === "string") {
      const d = calendarDay(date);
      return d ? c.json(d) : bad(c, `date must be YYYY-MM-DD within ${calendarYears.join("-")}`);
    }
    if (typeof month === "string" && /^\d{4}-\d{2}$/.test(month)) {
      const days = calendarMonth(month);
      return days.length ? c.json({ month, days }) : bad(c, "month out of range");
    }
    return bad(c, "provide date=YYYY-MM-DD or month=YYYY-MM");
  });

  return app;
}

const MAX_URL = 6000;
let datasetInstalled = false;
let facilitatorSynced = false;

// Built once at module (isolate startup) scope, NOT inside a request: the x402 middleware creates
// promises when constructed, and on Workers a promise created by one request cannot be awaited by a
// later request. Module scope cannot read Workers env vars, so config is fixed here and must match
// [vars] in wrangler.toml. (For local tests, TEST_FACILITATOR_URL can be injected via wrangler --define.)
const app = build({
  PAY_TO: "0xEF120343355D8cf408C786A9959a32A1DDfc890D",
  NETWORK: "eip155:8453",
  FACILITATOR_URL: typeof TEST_FACILITATOR_URL !== "undefined" ? TEST_FACILITATOR_URL : "https://facilitator.payai.network",
});

export default app;
