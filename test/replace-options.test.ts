// TS-18 / R-18: replace options are sent as given. No network: every client uses the mock API's fetch.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DetectParams } from "../src/detect-types.js";
import { buildDetectBody } from "../src/detect-request.js";
import { clientWith, createMockApi, SAMPLE_REPLACE_RESPONSE } from "./helpers/mock-api.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("R-18 replace options are sent as given", () => {
  it("1. the pure body is exactly R-18's body", () => {
    const p: DetectParams = { text: "Hi José", output: "replace", seed: "s1", locale: "pt-BR" };
    const body = buildDetectBody(p, p.text, p.seed, p.output);
    expect(body).toBe('{"model":"protect-v1","text":"Hi José","output":"replace","seed":"s1","locale":"pt-BR"}');
    expect(body).toContain('"output":"replace","seed":"s1","locale":"pt-BR"');
  });

  it("2. through the client", async () => {
    const api = createMockApi(
      () => new Response(JSON.stringify(SAMPLE_REPLACE_RESPONSE), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const client = clientWith(api);
    const result = await client.detect({ text: "José Silva, Lisboa", output: "replace", seed: "s1", locale: "pt-BR" });
    expect(api.requests.length).toBe(1);
    expect(api.requests[0]?.bodyText).toBe(
      '{"model":"protect-v1","text":"José Silva, Lisboa","output":"replace","seed":"s1","locale":"pt-BR"}',
    );
    expect(result.replacedText).toBe("Ana Silva, Lisboa");
  });

  it.each([
    ["seed with spaces", " s1 "],
    ["seed in capitals", "S1"],
    ["seed with unicode", "semente-ç-🌱"],
    ["empty seed", ""],
    ["129-byte seed", "x".repeat(129)],
  ])("3. %s is sent unchanged", (_name, seed) => {
    const p: DetectParams = { text: "x", output: "replace", seed };
    const parsed = JSON.parse(buildDetectBody(p, p.text, p.seed, p.output)) as { seed: string };
    expect(parsed.seed === seed).toBe(true);
    expect(parsed.seed.length).toBe(seed.length);
  });

  it.each([["PT_br"], ["pt-br"], ["xx"], ["auto"]])("3. locale %s is sent unchanged", (locale) => {
    const p: DetectParams = { text: "x", output: "replace", locale };
    const parsed = JSON.parse(buildDetectBody(p, p.text, p.seed, p.output)) as { locale: string };
    expect(parsed.locale === locale).toBe(true);
    expect(parsed.locale.length).toBe(locale.length);
  });

  it.each([[undefined], ["detections"], ["placeholders"]] as const)(
    "4. seed and locale are still sent with output %s",
    (output) => {
      const p: DetectParams = { text: "x", output, seed: "s1", locale: "pt-BR" };
      const body = buildDetectBody(p, p.text, p.seed, p.output);
      expect(body).toContain('"seed":"s1","locale":"pt-BR"');
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (output === undefined) expect("output" in parsed).toBe(false);
      else expect(parsed.output).toBe(output);
    },
  );
});
