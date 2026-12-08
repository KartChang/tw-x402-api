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

Deploy (Render free, no card): push this folder to a public GitHub repo -> Render > New > Web Service > Public Git Repository -> Language: Docker -> Free plan.
Free tier sleeps after 15 min idle (~1 min cold start).

Data: company = 經濟部商工登記公示資料 via GCIS open API (responsible-person name deliberately omitted); calendar = 政府辦公日曆 snapshot (data/cal-*.json, refresh yearly); conversion = OpenCC.
