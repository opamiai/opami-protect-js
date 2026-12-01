// Bun smoke entry (TS-38). Runs from .tmp/smoke/consumer after `npm run smoke:prepare`:
//   OPAMI_API_KEY=smoke-test-key-not-real bun run bun.mjs
// The key comes from the env (no apiKey option). A failure rejects the top-level await, so Bun exits non-zero.
import { OpamiProtect, restore } from "opami-protect";
import { runSmoke } from "./core.mjs";
import { EXPECTED_VERSION } from "./expected.mjs";

if (typeof globalThis.Bun?.version !== "string") throw new Error("bun.mjs must run in Bun");

const summary = await runSmoke({ OpamiProtect, restore, apiKey: undefined, expectedVersion: EXPECTED_VERSION });
console.log(`bun ${Bun.version}: ${summary}`);
