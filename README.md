# Taiwan & Chinese-language x402 API

Pay-per-call API (x402, USDC on Base mainnet). payTo = owner's EVM address (receive only).

| Route | Price |
|---|---|
| GET  /api/zh/convert?text=&to=tw\|twchar\|hk\|cn | $0.001 |
| POST /api/zh/convert {text,to} (<=50k chars) | $0.002 |
| GET  /api/tw/company?id=<統編> (GCIS registry) | $0.005 |
| GET  /api/tw/company-search?name=&limit= | $0.005 |
| GET  /api/tw/calendar?date=YYYY-MM-DD or ?month=YYYY-MM (2026-2027) | $0.001 |
| GET  /api/tw/tax-id-check?id= (offline checksum) | $0.001 |

Free: `/` (service info), `/health`.

Env: `PORT`, `PAY_TO` (default owner address), `NETWORK` (default eip155:8453), `FACILITATOR_URL` (default https://facilitator.payai.network).

Run: `npm ci && npm start`. Test: `node test-mock.mjs` (mock facilitator, throwaway key, full paid flow), `node test-real.mjs http://localhost:3000` (real PayAI facilitator; expects insufficient_balance).

## Deployment: Cloudflare Workers (free plan, no credit card) — primary

Code: `worker/index.js` (Hono + `@x402/hono`). Config: `wrangler.toml` (name `tw-x402-api`, workers.dev, account_id set).
Expected URL: `https://tw-x402-api.cashmaker.workers.dev`

```bash
npm ci
npx wrangler deploy            # needs CLOUDFLARE_API_TOKEN (template "Edit Cloudflare Workers")
```

Local test:
```bash
npx wrangler dev --port 8788 --local --define TEST_FACILITATOR_URL:'"http://localhost:3499"'   # terminal 1
node test-worker-mock.mjs http://localhost:8788                                            # terminal 2 (starts mock facilitator on :3499)
```

Notes:
- The x402 app is built once at module scope (Workers forbid async I/O in global scope, and a promise created by one
  request cannot be awaited by a later one). Therefore the Worker does NOT read `[vars]`; payTo / network / facilitator
  are constants in `worker/index.js`. The facilitator `/supported` sync runs lazily inside the first paid request.
- Calendar JSON is bundled via static JSON import (no fs). GCIS lookups use `fetch`.
- Bundle: ~3.7 MB raw / ~0.8 MB gzip (free plan limit 3 MB gzip).

Render (alternative; its free tier asked for a card): Dockerfile + render.yaml still included.

Data: company = 經濟部商工登記公示資料 via GCIS open API (responsible-person name deliberately omitted); calendar = 政府辦公日曆 snapshot (data/cal-*.json, refresh yearly); conversion = OpenCC.
