import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
const client = new x402Client().register("eip155:*", new ExactEvmScheme(privateKeyToAccount(generatePrivateKey())));
const r = await wrapFetchWithPayment(fetch, client)(process.argv[2] + "/api/tw/calendar?date=2026-12-25");
console.log(r.status, (await r.text()).slice(0,300), r.headers.get("payment-required")?.slice(0,60));
