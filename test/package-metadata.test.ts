import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  repository?: unknown;
  homepage?: unknown;
  bugs?: unknown;
  keywords?: unknown;
};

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
    ]);
  });

  it("no keyword claims anonymity", () => {
    const keywords = pkg.keywords as string[];
    expect(keywords.filter((k) => /anonym/i.test(k))).toStrictEqual([]);
  });
});
