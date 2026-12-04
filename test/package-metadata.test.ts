import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  repository?: unknown;
  homepage?: unknown;
  bugs?: unknown;
  keywords?: unknown;
  description?: unknown;
};

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");

describe("npm page metadata", () => {
  it("repository points at the GitHub repo", () => {
    expect(pkg.repository).toStrictEqual({
      type: "git",
      url: "git+https://github.com/opamiai/opami-protect-js.git",
    });
  });

  it("homepage is the repo README", () => {
    expect(pkg.homepage).toStrictEqual("https://github.com/opamiai/opami-protect-js#readme");
  });

  it("bugs points at the issue tracker", () => {
    expect(pkg.bugs).toStrictEqual({ url: "https://github.com/opamiai/opami-protect-js/issues" });
  });

  it("keywords are exactly the agreed list", () => {
    expect(pkg.keywords).toStrictEqual([
      "opami",
      "opami-protect",
      "pii",
      "pii-detection",
      "personal-data",
      "privacy",
      "pseudonymisation",
      "placeholders",
      "typescript",
      "javascript",
      "nodejs",
      "sdk",
      "llm",
    ]);
  });

  it("no keyword claims anonymity", () => {
    const keywords = pkg.keywords as string[];
    expect(keywords.filter((k) => /anonym/i.test(k))).toStrictEqual([]);
  });

  it("description is the agreed sentence and under 160 characters", () => {
    expect(pkg.description).toStrictEqual(
      "JavaScript and TypeScript SDK for Opami Protect: find personal data (PII) in text and swap it for placeholders you can restore. Server-side only.",
    );
    expect((pkg.description as string).length).toBeLessThan(160);
    expect(pkg.description as string).not.toMatch(/anonym/i);
  });
});

describe("README opening", () => {
  const lines = readme.split("\n");

  it("the first paragraph under the badge starts with the agreed sentence", () => {
    const badge = lines.findIndex((l) => l.startsWith("[![npm]"));
    expect(badge).toBeGreaterThan(-1);
    const intro = lines.slice(badge + 1).find((l) => l.trim() !== "") as string;
    expect(
      intro.startsWith(
        "`opami-protect` is the JavaScript and TypeScript SDK for Opami Protect, an API that finds personal data (PII) in text, such as names, email addresses and phone numbers, and can swap it for placeholders that you put back later.",
      ),
    ).toBe(true);
  });

  it("has no em dash", () => {
    expect(readme).not.toContain("\u2014");
  });

  it("the first code block after the install line is the Quickstart", () => {
    const install = lines.indexOf("npm install opami-protect");
    expect(install).toBeGreaterThan(-1);
    const quickstart = lines.indexOf("## Quickstart");
    expect(quickstart).toBeGreaterThan(install);
    const fence = lines.findIndex((l, i) => i > install + 1 && l.startsWith("```"));
    expect(fence).toBeGreaterThan(quickstart);
    expect(lines[fence]).toBe("```ts");
    expect(lines[fence + 1]).toContain('import { OpamiProtect } from "opami-protect"');
  });
});
