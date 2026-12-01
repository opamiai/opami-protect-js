// Drift guard for scripts."check:package" (R-44, TS-44, P-73).
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(`${ROOT}package.json`, "utf8")) as {
  scripts: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const script = pkg.scripts["check:package"] ?? "";
const EXACT = /^\d+\.\d+\.\d+$/;

describe('scripts."check:package"', () => {
  it("is exactly the build, publint --strict and attw --pack command", () => {
    expect(script).toBe("npm run build && publint --strict && attw --pack .");
  });

  it.each(["--ignore-rules", "--profile", "|| true", "scripts/", ".mjs"])(
    "does not contain %s",
    (fragment) => {
      expect(script.includes(fragment)).toBe(false);
    },
  );

  it.each(["publint", "@arethetypeswrong/cli"])(
    "%s is a devDependency pinned to an exact version, not a dependency",
    (name) => {
      expect(pkg.devDependencies?.[name]).toMatch(EXACT);
      expect(pkg.dependencies?.[name]).toBeUndefined();
    },
  );

  it("has no scripts/check-package.mjs", () => {
    expect(existsSync(`${ROOT}scripts/check-package.mjs`)).toBe(false);
  });
});
