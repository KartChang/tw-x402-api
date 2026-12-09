import { Hono } from "hono";
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { bazaarResourceServerExtension } from "@x402/extensions/bazaar";
import { buildRoutes, serviceInfo, openApiDoc } from "../routes.js";
import { convertZh, validTaxId, companyById, companyByName, calendarDay, calendarMonth, calendarYears } from "../lib.js";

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
  app.get("/health", (c) => c.json({ ok: true }));
  app.get("/openapi.json", (c) => c.json(openApiDoc({ routes, origin: new URL(c.req.url).origin })));
  app.get("/.well-known/x402", (c) => {
    const origin = new URL(c.req.url).origin;
    return c.json({ version: 1, resources: Object.keys(routes).map((k) => origin + k.split(" ")[1]).filter((v, i, a) => a.indexOf(v) === i), openapi: origin + "/openapi.json" });
  });
  app.get("/", (c) => c.json(serviceInfo({ payTo: PAY_TO, network: NETWORK, facilitator: FACILITATOR, routes, calendarYears })));

  // Facilitator kinds are synced lazily, inside the first paid request (Workers forbid I/O in global scope,
  // and a promise created by one request can't be awaited by another). Cache the /supported response
  // per isolate so later cold instances don't refetch.
  app.use("/api/*", async (c, next) => {
    if (!facilitatorSynced) {
      await resourceServer.initialize();
      facilitatorSynced = true;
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
      const company = await companyById(id);
      return c.json({ id, checksumValid, found: !!company, company });
    } catch { return c.json({ error: "registry temporarily unavailable" }, 502); }
  });
  app.get("/api/tw/company-search", async (c) => {
    const name = String(c.req.query("name") || "").trim();
    const limit = Math.min(10, Math.max(1, parseInt(c.req.query("limit"), 10) || 5));
    if (name.length < 2 || name.length > 40) return bad(c, "name must be 2-40 chars");
    try {
      const companies = await companyByName(name, limit);
      return c.json({ name, count: companies.length, companies });
    } catch { return c.json({ error: "registry temporarily unavailable" }, 502); }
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
