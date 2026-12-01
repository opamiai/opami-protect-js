// npm run smoke:workers (TS-38): bundles .tmp/smoke/consumer/worker.mjs with esbuild (node resolution, as
// wrangler does) and runs it in workerd through Miniflare. Run `npm run build && npm run smoke:prepare` first.
import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, Response as MiniflareResponse } from "miniflare";
import { SMOKE_KEY } from "../test/smoke/core.mjs";

/** A date the pinned Miniflare's workerd supports. No compatibility flags (no nodejs_compat). */
const COMPATIBILITY_DATE = "2026-07-30";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CONSUMER = join(ROOT, ".tmp", "smoke", "consumer");
const SRC = join(ROOT, "src");
const miniflareVersion = JSON.parse(readFileSync(join(ROOT, "node_modules", "miniflare", "package.json"), "utf8")).version;

function fail(message) {
  console.error(`smoke:workers failed: ${message}`);
  process.exitCode = 1;
}

async function bundle() {
  const result = await build({
    entryPoints: [join(CONSUMER, "worker.mjs")],
    absWorkingDir: CONSUMER,
    bundle: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    conditions: ["workerd", "worker", "import"],
    target: "es2022",
    write: false,
    metafile: true,
  });
  const inputs = Object.keys(result.metafile.inputs).map((p) => resolve(CONSUMER, p));
  const fromPackage = inputs.some((p) => p.split(sep).join("/").endsWith("node_modules/opami-protect/dist/index.js"));
  const fromSource = inputs.filter((p) => {
    const rel = relative(SRC, p);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  });
  if (!fromPackage) throw new Error(`the bundle does not include node_modules/opami-protect/dist/index.js: ${inputs.join(", ")}`);
  if (fromSource.length > 0) throw new Error(`the bundle includes the repo's src/: ${fromSource.join(", ")}`);
  if (result.outputFiles.length !== 1) throw new Error(`expected one bundle, got ${result.outputFiles.length}`);
  return result.outputFiles[0].text;
}

let script;
try {
  script = await bundle();
} catch (err) {
  fail(`bundle: ${err instanceof Error ? err.message : String(err)}`);
}

if (script !== undefined) {
  const outbound = [];
  let mf;
  try {
    mf = new Miniflare({
      modules: true,
      script,
      compatibilityDate: COMPATIBILITY_DATE,
      bindings: { OPAMI_API_KEY: SMOKE_KEY },
      outboundService(request) {
        outbound.push(request.url);
        return new MiniflareResponse("outbound request refused by smoke:workers", { status: 599 });
      },
    });
    const res = await mf.dispatchFetch("http://smoke.invalid/");
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    if (res.status === 200 && body?.ok === true && outbound.length === 0) {
      console.log(`workerd (miniflare ${miniflareVersion}, compatibility date ${COMPATIBILITY_DATE}): ${body.summary}`);
    } else {
      fail(
        `status ${res.status}, error: ${body?.error ?? text}` +
          (outbound.length > 0 ? `, outbound requests: ${outbound.join(", ")}` : ", no outbound requests"),
      );
    }
  } catch (err) {
    fail(`workerd: ${err instanceof Error ? err.message : String(err)}` + (outbound.length > 0 ? `, outbound requests: ${outbound.join(", ")}` : ""));
  } finally {
    await mf?.dispose();
  }
}
