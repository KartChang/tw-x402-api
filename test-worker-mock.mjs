// End-to-end test against `wrangler dev`: mock facilitator + throwaway unfunded key signing real x402 payments.
import http from "node:http";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const calls = { verify: 0, settle: 0 };
const sup = { kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:8453" }, { x402Version: 1, scheme: "exact", network: "base" }], extensions: ["bazaar"], signers: { "eip155:*": [] } };
const fac = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/supported") return res.end(JSON.stringify(sup));
    if (req.url === "/verify") { calls.verify++; return res.end(JSON.stringify({ isValid: true, payer: "0x0000000000000000000000000000000000000001" })); }
    if (req.url === "/settle") { calls.settle++; return res.end(JSON.stringify({ success: true, transaction: "0xmock", network: "eip155:8453", payer: "0x1" })); }
    res.statusCode = 404; res.end("{}");
  });
}).listen(3499);

const B = process.argv[2] || "http://localhost:8788";
const signer = privateKeyToAccount(generatePrivateKey());
const client = new x402Client().register("eip155:*", new ExactEvmScheme(signer));
const pf = wrapFetchWithPayment(fetch, client);

for (const p of ["/api/zh/convert?text=a&to=tw", "/api/tw/company?id=22099131", "/api/tw/company-search?name=x", "/api/tw/calendar?date=2027-01-01", "/api/tw/tax-id-check?id=22099131"]) {
  const r = await fetch(B + p);
  const h = r.headers.get("payment-required");
  const d = h ? JSON.parse(Buffer.from(h, "base64").toString()) : null;
  console.log("UNPAID", p.padEnd(40), r.status, d ? `amount=${d.accepts[0].amount} payTo=${d.accepts[0].payTo} net=${d.accepts[0].network} bazaar=${!!d.extensions?.bazaar}` : "");
}
for (const [m, p, body] of [
  ["GET", "/api/zh/convert?text=" + encodeURIComponent("软件工程师在台湾使用鼠标和内存") + "&to=tw"],
  ["GET", "/api/zh/convert?text=" + encodeURIComponent("軟體工程師，滑鼠") + "&to=cn"],
  ["POST", "/api/zh/convert", { text: "网络与信息安全", to: "tw" }],
  ["GET", "/api/tw/company?id=53121708"],
  ["GET", "/api/tw/company-search?name=" + encodeURIComponent("逐雲") + "&limit=3"],
  ["GET", "/api/tw/calendar?date=2026-12-25"],
  ["GET", "/api/tw/calendar?month=2027-02"],
  ["GET", "/api/tw/tax-id-check?id=22099131"],
  ["GET", "/api/tw/tax-id-check?id=22099132"],
]) {
  const r = await pf(B + p, { method: m, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  console.log("PAID  ", m, p.slice(0, 55).padEnd(55), "->", r.status, r.headers.get("payment-response") ? "[settled]" : "", t.slice(0, 200));
}
console.log("facilitator calls:", calls);
fac.close(); process.exit(0);
