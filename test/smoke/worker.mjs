// Cloudflare Workers smoke entry (TS-38): a module worker, bundled by `npm run smoke:workers` from
// .tmp/smoke/consumer and run in workerd through Miniflare. The key comes from the env binding, as the README
// shows; no nodejs_compat flag is set.
import { OpamiProtect, restore } from "opami-protect";
import { runSmoke } from "./core.mjs";
import { EXPECTED_VERSION } from "./expected.mjs";

export default {
  async fetch(request, env) {
    try {
      if (navigator.userAgent !== "Cloudflare-Workers") throw new Error("worker.mjs must run in Cloudflare Workers");
      const summary = await runSmoke({
        OpamiProtect,
        restore,
        apiKey: env.OPAMI_API_KEY,
        expectedVersion: EXPECTED_VERSION,
      });
      return Response.json({ ok: true, summary });
    } catch (err) {
      return Response.json({ ok: false, error: String(err?.message ?? err) }, { status: 500 });
    }
  },
};
