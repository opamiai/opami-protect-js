// Deno smoke entry (TS-38). Runs from .tmp/smoke/consumer after `npm run smoke:prepare`:
//   OPAMI_API_KEY=smoke-test-key-not-real deno run --no-prompt --cached-only --allow-env=OPAMI_API_KEY,OPAMI_BASE_URL deno.mjs
// "npm:opami-protect" resolves from the consumer's node_modules (deno.json: nodeModulesDir "manual"), never
// from npm. No --allow-net. The key comes from the env. A failure rejects the top-level await, so Deno exits
// non-zero.
import { OpamiProtect, restore } from "npm:opami-protect";
import { runSmoke } from "./core.mjs";
import { EXPECTED_VERSION } from "./expected.mjs";

const version = globalThis.Deno?.version?.deno;
if (typeof version !== "string") throw new Error("deno.mjs must run in Deno");

const summary = await runSmoke({ OpamiProtect, restore, apiKey: undefined, expectedVersion: EXPECTED_VERSION });
console.log(`deno ${version}: ${summary}`);
