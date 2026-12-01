// Guards .github/workflows/ci.yml (R-32, TS-32 Point 3).
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { SMOKE_KEY } from "./smoke/core.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const RAW = readFileSync(`${ROOT}.github/workflows/ci.yml`, "utf8");
const pkg = JSON.parse(readFileSync(`${ROOT}package.json`, "utf8")) as {
  engines: { node: string };
  scripts: Record<string, string>;
};

interface Step {
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
  name?: string;
  env?: Record<string, string>;
  "working-directory"?: string;
  [k: string]: unknown;
}
interface Job {
  needs?: string[];
  if?: string;
  strategy?: { "fail-fast"?: boolean; matrix?: { node?: number[] } };
  steps: Step[];
  "timeout-minutes"?: number;
  [k: string]: unknown;
}
const wf = parse(RAW) as {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
};
const checks = wf.jobs["checks"] as Job;
const ciOk = wf.jobs["ci-ok"] as Job;

const FORK_GUARD =
  "github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository";

const EXPECTED_RUNS = [
  "npm ci",
  "npm run typecheck",
  "npm run lint",
  "npm run build",
  "npm test",
  "npm run check:package",
];

describe("ci.yml", () => {
  it("triggers on pull_request only, with no filters (Actions minutes, 21 Nov 2026)", () => {
    expect(Object.keys(wf.on).sort()).toEqual(["pull_request"]);
    expect(wf.on["pull_request"] ?? null).toBeNull();
    expect(RAW).not.toContain("pull_request_target");
  });

  it("has read-only permissions", () => {
    expect(wf.permissions).toEqual({ contents: "read" });
  });

  it("runs the matrix on Node 22, 24 and 26 without fail-fast", () => {
    expect(checks.strategy?.matrix?.node).toEqual([22, 24, 26]);
    expect(checks.strategy?.["fail-fast"]).toBe(false);
    const min = Number(/>=\s*(\d+)/.exec(pkg.engines.node)?.[1]);
    expect(Math.min(...(checks.strategy?.matrix?.node ?? []))).toBe(min);
    expect(min).toBe(22);
  });

  it("runs the exact step list, in order, and every script exists", () => {
    const runs = checks.steps.filter((s) => s.run !== undefined).map((s) => s.run);
    expect(runs).toEqual(EXPECTED_RUNS);
    for (const r of EXPECTED_RUNS) {
      const m = /^npm run (\S+)$/.exec(r);
      if (m) expect(pkg.scripts).toHaveProperty(m[1] as string);
    }
  });

  it("configures setup-node with the matrix version, check-latest and npm cache", () => {
    const sn = checks.steps.find((s) => s.uses?.startsWith("actions/setup-node@"));
    expect(sn?.with?.["node-version"]).toBe("${{ matrix.node }}");
    expect(sn?.with?.["check-latest"]).toBe(true);
    expect(sn?.with?.["cache"]).toBe("npm");
  });

  it("pins every action to a 40-character SHA", () => {
    const uses = [...RAW.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1] as string);
    expect(uses.length).toBeGreaterThanOrEqual(2);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });

  it("has no continue-on-error, secrets, vars, or step-level if in checks", () => {
    expect(RAW).not.toMatch(/continue-on-error/);
    expect(RAW).not.toMatch(/\bsecrets\./);
    expect(RAW).not.toMatch(/\bvars\./);
    for (const s of checks.steps) expect(s).not.toHaveProperty("if");
  });

  it("has a ci-ok aggregate that always runs, needs every other job and fails on bad results", () => {
    expect(ciOk.if).toBe(`always() && (${FORK_GUARD})`);
    const others = Object.keys(wf.jobs).filter((id) => id !== "ci-ok");
    expect([...(ciOk.needs ?? [])].sort()).toEqual(others.sort());
    const script = ciOk.steps.map((s) => s.run ?? "").join("\n");
    for (const w of ["failure", "cancelled", "skipped"]) expect(script).toContain(w);
    expect(script).toContain("exit 1");
  });
});

describe("R-38: edge smoke jobs", () => {
  const IDS = ["smoke-workers", "smoke-deno", "smoke-bun"] as const;
  const DENO_LINE =
    "deno run --no-prompt --cached-only --allow-env=OPAMI_API_KEY,OPAMI_BASE_URL deno.mjs";
  const COMMON = ["npm ci", "npm run build", "npm run smoke:prepare"];
  const RUNS: Record<(typeof IDS)[number], string[]> = {
    "smoke-workers": [...COMMON, "npm run smoke:workers"],
    "smoke-deno": [...COMMON, "deno --version", DENO_LINE],
    "smoke-bun": [...COMMON, "bun --version", "bun run bun.mjs"],
  };
  const job = (id: string) => wf.jobs[id] as Job;
  const usesOf = (j: Job, prefix: string) => j.steps.find((s) => s.uses?.startsWith(prefix));
  const runs = (j: Job) => j.steps.filter((s) => s.run !== undefined).map((s) => s.run);

  it("has the three jobs, each in ci-ok.needs", () => {
    for (const id of IDS) {
      expect(wf.jobs).toHaveProperty(id);
      expect(ciOk.needs).toContain(id);
    }
  });

  it("has no if, continue-on-error or strategy, and a timeout of at most 15 minutes", () => {
    for (const id of IDS) {
      const j = job(id);
      expect(j.if).toBe(FORK_GUARD); // T-79: the fork guard is the only job-level if
      expect(j).not.toHaveProperty("continue-on-error");
      expect(j).not.toHaveProperty("strategy");
      expect(j["timeout-minutes"]).toBeLessThanOrEqual(15);
      for (const s of j.steps) {
        expect(s).not.toHaveProperty("if");
        expect(s).not.toHaveProperty("continue-on-error");
      }
    }
  });

  it("runs the exact step list per job, and every npm script exists", () => {
    for (const id of IDS) {
      expect(runs(job(id))).toEqual(RUNS[id]);
      for (const r of runs(job(id))) {
        const m = /^npm run (\S+)$/.exec(r ?? "");
        if (m) expect(pkg.scripts).toHaveProperty(m[1] as string);
      }
    }
  });

  it("gives Deno no net or all permissions", () => {
    const line = runs(job("smoke-deno")).find((r) => r?.startsWith("deno run")) ?? "";
    expect(line).not.toContain("--allow-net");
    expect(line).not.toContain("--allow-all");
    expect(line.split(/\s+/)).not.toContain("-A");
  });

  it("runs Deno and Bun from the consumer dir with the fake key, and never sets OPAMI_BASE_URL", () => {
    for (const [id, cmd] of [
      ["smoke-deno", DENO_LINE],
      ["smoke-bun", "bun run bun.mjs"],
    ] as const) {
      const step = job(id).steps.find((s) => s.run === cmd);
      expect(step?.["working-directory"]).toBe(".tmp/smoke/consumer");
      expect(step?.env?.["OPAMI_API_KEY"]).toBe(SMOKE_KEY);
    }
    for (const id of IDS) {
      for (const s of job(id).steps) expect(s.env ?? {}).not.toHaveProperty("OPAMI_BASE_URL");
    }
  });

  it("pins the runtime versions", () => {
    expect(usesOf(job("smoke-deno"), "denoland/setup-deno@")?.with?.["deno-version"]).toBe("vx.x.x");
    expect(usesOf(job("smoke-bun"), "oven-sh/setup-bun@")?.with?.["bun-version"]).toBe("latest");
  });

  it("uses setup-node lts/* with check-latest, and the same checkout and setup-node as checks", () => {
    for (const id of IDS) {
      const sn = usesOf(job(id), "actions/setup-node@");
      expect(sn?.with?.["node-version"]).toBe("lts/*");
      expect(sn?.with?.["check-latest"]).toBe(true);
      expect(sn?.uses).toBe(usesOf(checks, "actions/setup-node@")?.uses);
      expect(usesOf(job(id), "actions/checkout@")?.uses).toBe(usesOf(checks, "actions/checkout@")?.uses);
      expect(usesOf(job(id), "actions/checkout@")?.with?.["persist-credentials"]).toBe(false);
    }
  });
});

describe("T-79: fork PRs never reach self-hosted runners", () => {
  const dir = `${ROOT}.github/workflows/`;
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  const selfHosted: { file: string; id: string; cond: string }[] = [];
  for (const f of files) {
    const w = parse(readFileSync(dir + f, "utf8")) as { jobs: Record<string, Job> };
    for (const [id, job] of Object.entries(w.jobs)) {
      const runsOn = JSON.stringify(job["runs-on"] ?? "");
      if (runsOn.includes("self-hosted") || /opami-(ci|root)/.test(runsOn))
        selfHosted.push({ file: f, id, cond: String(job.if ?? "") });
    }
  }

  it("finds the self-hosted jobs", () => {
    expect(selfHosted.length).toBeGreaterThanOrEqual(6);
  });

  it("has the fork guard in the if of every self-hosted job", () => {
    for (const j of selfHosted) {
      expect(j.cond, `${j.file}:${j.id}`).toContain(FORK_GUARD);
    }
  });
});
