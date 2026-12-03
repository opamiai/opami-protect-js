// T-83: the README documents the Session's promises (TS-47, P-78 guard).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const section = README.slice(README.indexOf("### Long texts and many documents"), README.indexOf("### Replace (beta)"));

describe("README: Long texts and many documents", () => {
  it("comes right after Placeholders: protect and restore", () => {
    const placeholders = README.indexOf("### Placeholders: protect and restore");
    const session = README.indexOf("### Long texts and many documents");
    expect(placeholders).toBeGreaterThan(-1);
    expect(session).toBeGreaterThan(placeholders);
    expect(README.indexOf("### ", placeholders + 4)).toBe(session);
  });

  it.each([
    "exact spelling",
    '"Ana Silva" in one part and "Dr. Silva" in another can stay two labels',
    "The overlap is billed (about 1% of a long text)",
    "never leaves your process",
    "Never share a session across tenants",
    "store it as carefully as the original text",
    "IdempotencyKeyReusedError",
    "On-premise has no `idempotency_key_reused`",
    "the map is not changed",
  ])("says %s", (phrase) => {
    expect(section).toContain(phrase);
  });
});
