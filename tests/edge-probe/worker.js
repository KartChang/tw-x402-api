// Throwaway worker used by `node tests/audit.mjs edge`: runs the real data layer (lib.js) on Cloudflare's network,
// because some upstreams (GCIS) treat Cloudflare egress IPs differently from the box. No payment involved.
import { companyById, companyByName } from "../../lib.js";
export default {
  async fetch() {
    const out = {};
    for (const [k, f] of Object.entries({
      tsmc: () => companyById("22099131"),
      kart: () => companyById("53121708"),
      missing: () => companyById("12345675"),
      search: () => companyByName("逐雲", 3),
      searchMulti: () => companyByName("台灣積體電路", 3),
    })) {
      const t = Date.now();
      try { out[k] = { ok: true, ms: Date.now() - t, value: await f() }; } catch (e) { out[k] = { ok: false, ms: Date.now() - t, error: String(e) }; }
    }
    return Response.json(out);
  },
};
