// Guards .github/workflows/publish.yml (R-46, TS-46).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const RAW = readFileSync(`${ROOT}.github/workflows/publish.yml`, "utf8");
const pkg = JSON.parse(readFileSync(`${ROOT}package.json`, "utf8")) as {
  scripts: Record<string, string>;
};

interface Step {
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  [k: string]: unknown;
}
interface Job {
  steps: Step[];
  [k: string]: unknown;
}
const wf = parse(RAW) as {
  on: Record<string, unknown>;
  jobs: Record<string, Job>;
};
const job = wf.jobs["publish"] as Job;

const EXPECTED_RUNS = [
  "npm ci",
  "npm run build",
  "npm test",
  "npm run check:package",
  "npm publish --provenance --access public",
];

describe("publish.yml", () => {
  it("triggers on workflow_dispatch only", () => {
    expect(Object.keys(wf.on)).toEqual(["workflow_dispatch"]);
  });

  it("runs the exact step list, in order, and every npm script exists", () => {
    const runs = job.steps.filter((s) => s.run !== undefined).map((s) => s.run);
    expect(runs).toEqual(EXPECTED_RUNS);
    for (const r of EXPECTED_RUNS) {
      const m = /^npm run (\S+)$/.exec(r);
      if (m) expect(pkg.scripts).toHaveProperty(m[1] as string);
    }
  });

  it("has no continue-on-error and no if", () => {
    expect(RAW).not.toMatch(/continue-on-error/);
    expect(job).not.toHaveProperty("if");
    for (const s of job.steps) expect(s).not.toHaveProperty("if");
  });

  it("pins every action to a 40-character SHA", () => {
    const uses = [...RAW.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1] as string);
    expect(uses.length).toBeGreaterThanOrEqual(2);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });

  it("has no npm token: no secrets reference and no NODE_AUTH_TOKEN", () => {
    expect(RAW).not.toMatch(/\bsecrets\./);
    expect(RAW).not.toContain("NODE_AUTH_TOKEN");
  });

  it("publishes with OIDC: id-token is write and Node is exactly 24.24.0", () => {
    expect(RAW).toMatch(/^\s*id-token:\s*write\s*(#.*)?$/m);
    const setup = job.steps.find((s) => typeof s.uses === "string" && s.uses.startsWith("actions/setup-node@"));
    expect((setup?.with as Record<string, unknown> | undefined)?.["node-version"]).toBe("24.24.0");
  });
});
