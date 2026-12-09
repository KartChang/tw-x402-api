# Taiwan & Chinese-language x402 API

Pay-per-call API for AI agents, using **x402 v2** (`exact` scheme), paid in **USDC on Base mainnet** (`eip155:8453`) and settled through the PayAI facilitator (https://facilitator.payai.network). No account or API key is needed.

**Live:** https://tw-x402-api.cashmaker.workers.dev

Payments go to `payTo = 0xEF120343355D8cf408C786A9959a32A1DDfc890D` (Cash Maker's own EVM wallet, receive only).

## Endpoints

| Route | What it does | Price |
|---|---|---|
| `GET /api/zh/convert?text=&to=tw\|twchar\|hk\|cn` | Convert Chinese text between Simplified and Traditional (tw = Taiwan standard + Taiwan vocabulary, e.g. 软件→軟體; twchar = Taiwan characters only; hk = Hong Kong; cn = Simplified). Max 3,000 chars (the GET URL is limited to 6,000 characters, about 600 CJK characters once percent-encoded; use POST for longer text). | $0.001 |
| `POST /api/zh/convert` JSON `{text, to}` | Same conversion for long text, up to 50,000 chars. | $0.002 |
| `GET /api/tw/company?id=<8-digit 統一編號>` | Taiwan company registry lookup by business ID, served from our own daily copy of the MOF open data (live GCIS / g0v mirror as fallback): name, organization type, paid-in capital, address, setup date, industries, plus `source` and `dataAsOf`. | $0.005 |
| `GET /api/tw/company-search?name=&limit=` | Search active Taiwan companies by (part of) the registered Chinese name (臺/台 equivalent). Up to 10 matches, largest first. | $0.005 |
| `GET /api/tw/calendar?date=YYYY-MM-DD` or `?month=YYYY-MM` | Taiwan government work calendar 2026–2027: holiday or workday, holiday name, make-up days off (補假). There are no make-up workdays (補班) in 2026–2027. | $0.001 |
| `GET /api/tw/tax-id-check?id=` | Offline checksum check of a Taiwan 8-digit business ID (統一編號). | $0.001 |

Free: `/` (service info and endpoint list, JSON), `/health`.

## Example x402 flow

1. Call a paid route without payment:

```bash
curl -i "https://tw-x402-api.cashmaker.workers.dev/api/tw/calendar?date=2027-01-01"
```

2. The server answers `HTTP 402 Payment Required` with a base64 `PAYMENT-REQUIRED` header (x402 v2):

```json
{
  "x402Version": 2,
  "accepts": [{
    "scheme": "exact",
    "network": "eip155:8453",
    "amount": "1000",
    "asset": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    "payTo": "0xEF120343355D8cf408C786A9959a32A1DDfc890D",
    "maxTimeoutSeconds": 60,
    "extra": { "name": "USD Coin", "version": "2" }
  }]
}
```

(`amount` is in atomic USDC: 1000 = $0.001.) The challenge also carries Bazaar discovery metadata (input example and output example).

3. The client signs an EIP-3009 USDC authorization and retries with the `PAYMENT-SIGNATURE` header. The facilitator verifies and settles it, and the server returns the JSON result plus a `PAYMENT-RESPONSE` header.

Unpaid requests always get the `402` challenge first, even with missing or invalid parameters. After payment, invalid input (e.g. a business ID that fails the checksum, or a missing parameter) returns `400`; x402 settles payment only when the handler succeeds, so those requests are not settled.

## Run and test

Env (Node server only): `PORT`, `PAY_TO`, `NETWORK` (default eip155:8453), `FACILITATOR_URL` (default https://facilitator.payai.network).

Run: `npm ci && npm start`. Test: `node test-mock.mjs` (mock facilitator, throwaway key, full paid flow), `node test-real.mjs http://localhost:3000` (real PayAI facilitator; expects insufficient_balance).

## Deployment: Cloudflare Workers (free plan, no credit card), primary

Code: `worker/index.js` (Hono + `@x402/hono`). Config: `wrangler.toml` (name `tw-x402-api`, workers.dev).
URL: `https://tw-x402-api.cashmaker.workers.dev`

```bash
npm ci
npx wrangler deploy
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

Render (alternative): Dockerfile + render.yaml are still included.

Data sources: company = 財政部財政資訊中心「全國營業(稅籍)登記資料集」 (https://data.gov.tw/dataset/9400, 政府資料開放授權條款－第1版, attribution: 財政部財政資訊中心 全國營業(稅籍)登記資料集), rebuilt into static Worker assets by `scripts/build-data.mjs`; live GCIS (經濟部商工登記公示資料) and the g0v mirror are fallbacks. The responsible person's name is deliberately omitted; calendar = 行政院人事行政總處 office calendar snapshot (data/cal-*.json, refreshed yearly); conversion = OpenCC.


## Own copy of the company registry (how it works)

- Source: `https://eip.fia.gov.tw/data/BGMOPEN1.zip` (MOF, refreshed daily, ~1.7M rows, active businesses only). We keep the ~766k company-type entities.
- Stored as static assets of the Worker (`public/_d/`, ~165 MB, ~9.8k files, free; not committed to git, rebuilt by the script). `run_worker_first = true` means the files are only read by the Worker and cannot be downloaded around the paywall.
- Lookup by 統編: one file per 4-digit prefix. Name search: inverted index of 2-character pieces of the normalised name.
- Refresh: `bash scripts/refresh.sh` (download, rebuild, sanity checks, deploy). Recommended: once a day, e.g. 06:30 Asia/Taipei (the MOF file is generated at ~03:30).
- Differences to GCIS: no 負責人 (deliberately), no 資本總額 (`capital` is null; `paidInCapital` is the dataset's 資本額), no registration authority / last-change date (null). Dissolved companies are not in the copy; the live fallback answers those.
