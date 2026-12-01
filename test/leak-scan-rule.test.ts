// Meta-test (TS-7): every test line that catches an error must go through
// test/helpers/leak-scan.ts (expectSdkError / assertNoSecrets), or carry a
// `// leak-scan: <reason>` marker at the end of the line.
// This file is excluded from its own scan: it holds the sample lines below.
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SELF = "test/leak-scan-rule.test.ts";

const CATCHES_AN_ERROR = /\.(?:toThrow|throws?)\w*\s*\(|\.rejects\b|\bcatch\b\s*[({]|\ballSettled\b/;
const MARKER = /\/\/ leak-scan:\s*\S.*$/;

/** True when `line` catches an error without the leak-scan helper and has no `// leak-scan: <reason>` marker. */
function isUnscannedErrorCatch(line: string): boolean {
  return CATCHES_AN_ERROR.test(line) && !MARKER.test(line);
}

/** The files vitest runs (`test/**\/*.test.ts`), minus this file and `test/package/**`. */
function testFiles(): string[] {
  return readdirSync(join(ROOT, "test"), { recursive: true, encoding: "utf8" })
    .map((p) => `test/${p.split(sep).join("/")}`)
    .filter((p) => p.endsWith(".test.ts") && p !== SELF && !p.startsWith("test/package/"))
    .sort();
}

describe("leak-scan rule", () => {
  it("finds the test files", () => {
    const files = testFiles();
    expect(files).toContain("test/no-key-leak.test.ts");
    expect(files).not.toContain(SELF);
    expect(files.every((f) => !f.startsWith("test/helpers/"))).toBe(true);
  });

  it("no test catches an error without test/helpers/leak-scan.ts", () => {
    const offenders: string[] = [];
    for (const file of testFiles()) {
      const lines = readFileSync(join(ROOT, file), "utf8").split(/\r?\n/);
      lines.forEach((line, i) => {
        if (isUnscannedErrorCatch(line)) offenders.push(`  ${file}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(
      offenders,
      `These lines catch an error without scanning it for the API key.\n` +
        `Use expectSdkError / assertNoSecrets from test/helpers/leak-scan.ts, ` +
        `or end the line with "// leak-scan: <reason>".\n${offenders.join("\n")}`,
    ).toEqual([]);
  });

  describe("matcher self-check", () => {
    const flagged = [
      "expect(() => f()).toThrow(Err);",
      "expect(() => f()).toThrowError(/x/);",
      "expect(() => f()).toThrowErrorMatchingSnapshot();",
      "expect(() => f()).toThrowErrorMatchingInlineSnapshot(`x`);",
      "expect(f).to.throw(Err);",
      "assert.throws(() => f());",
      "await expect(p).rejects.toThrow(Err);",
      "await expect(p).rejects",
      "await assert.rejects(p);",
      "} catch (e) {",
      "} catch(e) {",
      "} catch {",
      "p.catch((e) => e);",
      "await Promise.allSettled([p]);",
    ];

    it.each(flagged)("flags %j", (line) => {
      expect(isUnscannedErrorCatch(line)).toBe(true);
    });

    it.each(flagged)("passes %j with a reason marker", (line) => {
      expect(isUnscannedErrorCatch(`${line} // leak-scan: reason`)).toBe(false);
    });

    it.each(flagged)("still flags %j with an empty marker", (line) => {
      expect(isUnscannedErrorCatch(`${line} // leak-scan:`)).toBe(true);
      expect(isUnscannedErrorCatch(`${line} // leak-scan:   `)).toBe(true);
    });

    it("does not flag expectSdkError", () => {
      expect(isUnscannedErrorCatch("await expectSdkError(p, APIError)")).toBe(false);
      expect(isUnscannedErrorCatch("const err = await expectSdkError(() => f(), OpamiProtectError, secrets);")).toBe(false);
    });
  });
});
