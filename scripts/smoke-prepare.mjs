// npm run smoke:prepare (TS-38): packs the built package and installs the tarball offline into a scratch
// consumer project, .tmp/smoke/consumer, with the smoke files next to it. No runtime ever sees src/.
// Node built-ins only. It does not build: run `npm run build` first.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SMOKE_DIR = join(ROOT, ".tmp", "smoke");
const CONSUMER = join(SMOKE_DIR, "consumer");
const SMOKE_FILES = ["core.mjs", "bun.mjs", "deno.mjs", "worker.mjs"];

// The npm children never see a real key.
const childEnv = { ...process.env };
delete childEnv.OPAMI_API_KEY;

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function npm(args, cwd) {
  const r = spawnSync("npm", args, { cwd, env: childEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(`npm ${args[0]} exited ${r.status}\n${(r.stdout ?? "") + (r.stderr ?? "")}`.trimEnd());
  }
  return r.stdout;
}

function step(n, name, fn) {
  try {
    const detail = fn();
    console.log(`smoke:prepare step ${n} (${name}): ok${detail ? ` (${detail})` : ""}`);
  } catch (err) {
    console.error(`smoke:prepare failed at step ${n} (${name}): ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const version = readJson(join(ROOT, "package.json")).version;
let tarball;

step(1, "dist", () => {
  if (!existsSync(join(ROOT, "dist", "index.js"))) throw new Error("dist/index.js is missing: run npm run build first");
});

step(2, "pack", () => {
  rmSync(SMOKE_DIR, { recursive: true, force: true });
  mkdirSync(SMOKE_DIR, { recursive: true });
  npm(["pack", "--pack-destination", SMOKE_DIR], ROOT);
  const tgz = readdirSync(SMOKE_DIR).filter((f) => f.endsWith(".tgz"));
  if (tgz.length !== 1) throw new Error(`expected one tarball in .tmp/smoke, found ${tgz.length}`);
  tarball = join(SMOKE_DIR, tgz[0]);
  return tgz[0];
});

step(3, "install", () => {
  mkdirSync(CONSUMER, { recursive: true });
  writeFileSync(join(CONSUMER, "package.json"), `${JSON.stringify({ private: true, type: "module" }, null, 2)}\n`);
  npm(["install", "--offline", "--no-audit", "--no-fund", "--ignore-scripts", "--no-package-lock", tarball], CONSUMER);
  return ".tmp/smoke/consumer";
});

step(4, "installed version", () => {
  const pkgDir = join(CONSUMER, "node_modules", "opami-protect");
  const installed = readJson(join(pkgDir, "package.json")).version;
  if (installed !== version) throw new Error(`installed ${installed}, repo is ${version}`);
  if (!existsSync(join(pkgDir, "dist", "index.js"))) throw new Error("dist/index.js is missing from the installed package");
  return `opami-protect@${installed}`;
});

step(5, "smoke files", () => {
  for (const file of SMOKE_FILES) copyFileSync(join(ROOT, "test", "smoke", file), join(CONSUMER, file));
  writeFileSync(join(CONSUMER, "expected.mjs"), `export const EXPECTED_VERSION = ${JSON.stringify(version)};\n`);
  writeFileSync(join(CONSUMER, "deno.json"), `${JSON.stringify({ nodeModulesDir: "manual" }, null, 2)}\n`);
  return [...SMOKE_FILES, "expected.mjs", "deno.json"].join(", ");
});
