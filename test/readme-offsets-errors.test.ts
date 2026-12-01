import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as api from "../src/index.js";
import {
  BACKOFF_BASE_MS,
  BACKOFF_MAX_MS,
  DEFAULT_MAX_RETRIES,
  RETRYABLE_API_ERRORS,
  RETRY_AFTER_MAX_SECONDS,
} from "../src/retry.js";

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");

/** The text of one `## ` section, heading included, up to the next `## ` heading. */
function section(title: string): string {
  const start = README.indexOf(`\n## ${title}\n`);
  expect(start).toBeGreaterThan(-1);
  const next = README.indexOf("\n## ", start + 1);
  return README.slice(start + 1, next === -1 ? undefined : next);
}

/** The line index of a level-2 heading, or -1. */
function headingAt(title: string): number {
  return README.indexOf(`\n## ${title}\n`);
}

const offsets = () => section("Offsets");
const errors = () => section("Errors and retries");
const both = () => offsets() + "\n" + errors();

describe("order", () => {
  it("puts Offsets then Errors and retries after Restore/Output modes and before Licence and Links", () => {
    const o = headingAt("Offsets");
    const e = headingAt("Errors and retries");
    expect(o).toBeGreaterThan(-1);
    expect(e).toBeGreaterThan(o);
    for (const before of ["Quickstart", "Output modes", "Restore placeholders"]) {
      if (headingAt(before) !== -1) expect(headingAt(before)).toBeLessThan(o);
    }
    for (const after of ["Supported runtimes", "Licence", "Links"]) {
      if (headingAt(after) !== -1) expect(headingAt(after)).toBeGreaterThan(e);
    }
  });
});

describe("offsets", () => {
  it("has the phrases", () => {
    const s = offsets();
    for (const p of ["code points", "text.slice(start, end)", "emoji", "accents", "codePointStart", "codePointEnd"]) {
      expect(s).toContain(p);
    }
  });

  it("has example numbers that match the example text", () => {
    const s = offsets();
    const m = /const text = "([^"]+)";/.exec(s);
    expect(m).not.toBeNull();
    const text = m![1]!;
    expect(text).toBe("\u{1F44B}\u{1F3FD} Olá José, mail jose@exemplo.pt");
    const start = text.indexOf("José");
    const end = start + "José".length;
    const cpStart = [...text.slice(0, start)].length;
    const cpEnd = [...text.slice(0, end)].length;
    expect([start, end, cpStart, cpEnd]).toEqual([9, 13, 7, 11]);
    expect(s).toContain(`name.start === ${start}, name.end === ${end}`);
    expect(s).toContain(`name.codePointStart === ${cpStart}, name.codePointEnd === ${cpEnd}`);
  });
});

describe("errors phrases", () => {
  it("has every required word", () => {
    const s = errors();
    for (const p of [
      "OpamiProtectError", "APIError", "status", "code", "message", "requestId", "retryAfter",
      "APIConnectionError", "APITimeoutError", "Retry-After", "Idempotency-Key", "idempotencyKey",
      "maxRetries", "mayHaveRun", "not retried", "instanceof", "new OpamiProtect()",
    ]) {
      expect(s).toContain(p);
    }
  });
});

describe("facts match the code", () => {
  it("states the defaults and caps from src/retry.ts", () => {
    const s = errors();
    expect(s).toContain(`\`maxRetries\` is ${DEFAULT_MAX_RETRIES} by default`);
    expect(s).toContain(`${DEFAULT_MAX_RETRIES + 1} attempts`);
    expect(s).toContain(`up to ${RETRY_AFTER_MAX_SECONDS} seconds`);
    expect(s).toContain(`never more than ${BACKOFF_MAX_MS / 1000} s`);
    expect(s).toContain(`${BACKOFF_BASE_MS / 1000} s, ${(BACKOFF_BASE_MS * 2) / 1000} s, ${(BACKOFF_BASE_MS * 4) / 1000} s`);
    expect(s).toContain("65 seconds");
  });

  it("lists every retried code", () => {
    const s = errors();
    for (const [status, code] of RETRYABLE_API_ERRORS) {
      expect(s).toContain(`\`${status}\` \`${code}\``);
    }
    expect(RETRYABLE_API_ERRORS).toHaveLength(5);
  });

  it("names only real exports", () => {
    const s = both();
    const names = new Set(s.match(/\b[A-Z][A-Za-z]*Error\b/g) ?? []);
    for (const n of names) expect(Object.keys(api), n).toContain(n);
    for (const imp of s.matchAll(/import \{([^}]+)\} from "([^"]+)"/g)) {
      expect(imp[2]).toBe("opami-protect");
      for (const raw of imp[1]!.split(",")) {
        const n = raw.trim();
        if (n) expect(Object.keys(api), n).toContain(n);
      }
    }
  });
});

describe("copy rules", () => {
  it("keeps the forbidden words out", () => {
    const s = both();
    for (const bad of ["baseUrl", "base_url", "OPAMI_BASE_URL", "opk_", "apiKey", "24 hours"]) {
      expect(s).not.toContain(bad);
    }
    const anonym = s.match(/anonym\w*/gi) ?? [];
    for (const a of anonym) expect(a.toLowerCase()).toBe("anonymity");
  });
});
