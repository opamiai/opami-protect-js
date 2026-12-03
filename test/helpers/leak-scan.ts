// Shared leak scanner for every error a test catches (TS-7, R-7).
// The file name avoids the word "secret": file paths appear in `stack`, and
// some rows scan for "secret".
import { inspect } from "node:util";

/** The API key every test client is built with, unless the test is about key handling itself. */
export const TEST_API_KEY = "opk_secret";

export interface CollectedText {
  where: string;
  text: string;
}

/** Reads own property `key` of `obj` through its descriptor: a data value, or the getter called inside `try`. */
function readOwn(obj: object, key: PropertyKey): { ok: true; value: unknown } | { ok: false } {
  let d: PropertyDescriptor | undefined;
  try {
    d = Object.getOwnPropertyDescriptor(obj, key);
  } catch {
    return { ok: false };
  }
  if (d === undefined) return { ok: false };
  if ("value" in d) return { ok: true, value: d.value };
  if (typeof d.get !== "function") return { ok: false };
  try {
    return { ok: true, value: d.get.call(obj) };
  } catch {
    return { ok: false };
  }
}

function keyLabel(key: PropertyKey): string {
  return typeof key === "symbol" ? `[${String(key)}]` : String(key);
}

function join(path: string, key: string): string {
  return path === "" ? key : key.startsWith("[") ? `${path}${key}` : `${path}.${key}`;
}

function tryString(f: () => unknown): string | undefined {
  try {
    const v = f();
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Every text an error (or any value) can show: `String`, `message`, `stack`,
 * `JSON.stringify`, `util.inspect` with hidden properties, and a recursive
 * walk of own properties (string and symbol keys, enumerable or not, getters
 * included, so the `stack` accessor is read), with a cycle guard. The walk
 * covers `cause`, `errors[]` and the entries of `Map`, `Set` and `Headers`.
 */
export function collectErrorText(err: unknown): CollectedText[] {
  const out: CollectedText[] = [];
  const add = (where: string, text: string | undefined) => {
    if (text !== undefined) out.push({ where, text });
  };

  add("String(err)", tryString(() => String(err)));
  if (err !== null && (typeof err === "object" || typeof err === "function")) {
    add("err.message", tryString(() => (err as { message?: unknown }).message));
    add("err.stack", tryString(() => (err as { stack?: unknown }).stack));
  }
  add("JSON.stringify(err)", tryString(() => JSON.stringify(err)));
  add(
    "util.inspect(err, { showHidden, depth: Infinity, getters })",
    tryString(() => inspect(err, { showHidden: true, depth: Infinity, getters: true })),
  );

  const seen = new WeakSet<object>();
  const walk = (value: unknown, path: string) => {
    const where = path === "" ? "(root)" : path;
    if (typeof value === "string") {
      add(where, value);
      return;
    }
    if (value === null || (typeof value !== "object" && typeof value !== "function")) return;
    if (seen.has(value)) return;
    seen.add(value);

    if (value instanceof Map) {
      let i = 0;
      for (const [k, v] of value) {
        walk(k, join(path, `<map key ${i}>`));
        walk(v, join(path, `<map value ${i}>`));
        i++;
      }
    } else if (value instanceof Set) {
      let i = 0;
      for (const v of value) walk(v, join(path, `<set entry ${i++}>`));
    } else if (typeof Headers !== "undefined" && value instanceof Headers) {
      try {
        for (const [k, v] of (value as unknown as { entries(): Iterable<[string, string]> }).entries()) {
          add(join(path, `<header name ${k}>`), k);
          add(join(path, `<header ${k}>`), v);
        }
      } catch {
        // ignore: nothing readable
      }
    }

    let keys: PropertyKey[];
    try {
      keys = Reflect.ownKeys(value);
    } catch {
      return;
    }
    for (const key of keys) {
      const label = keyLabel(key);
      if (typeof key === "string") add(join(path, `<key ${label}>`), key);
      const r = readOwn(value, key);
      if (r.ok) walk(r.value, join(path, label));
    }
  };
  walk(err, "");
  return out;
}

/**
 * Fails when any text from `collectErrorText(err)` contains one of `secrets`,
 * naming the path that leaked and the secret found.
 */
export function assertNoSecrets(err: unknown, secrets: string[] = [TEST_API_KEY]): void {
  for (const s of secrets) {
    if (typeof s !== "string" || s === "") throw new Error("assertNoSecrets: every secret must be a non-empty string");
  }
  if (secrets.length === 0) return;
  const leaks: string[] = [];
  for (const { where, text } of collectErrorText(err)) {
    for (const s of secrets) {
      if (text.includes(s)) leaks.push(`  - ${JSON.stringify(s)} found in ${where}`);
    }
  }
  if (leaks.length > 0) {
    throw new Error(`Secret leaked in an error (see test/helpers/leak-scan.ts):\n${leaks.join("\n")}`);
  }
}

/**
 * Awaits `run` (or calls it and awaits the result), fails if nothing is
 * thrown or the error is not an instance of `cls`, then runs
 * `assertNoSecrets(err, secrets)` and returns the error for further checks.
 * `cls` can be any class, `DOMException` and caller-defined classes included.
 * A function is called synchronously, before the first `await`.
 */
export async function expectSdkError<T>(
  run: Promise<unknown> | (() => unknown),
  cls: new (...a: any[]) => T,
  secrets?: string[],
): Promise<T> {
  let threw = false;
  let err: unknown;
  try {
    await (typeof run === "function" ? run() : run);
  } catch (e) {
    threw = true;
    err = e;
  }
  if (!threw) throw new Error(`expectSdkError: expected an error of class ${cls.name}, but nothing was thrown`);
  if (!(err instanceof cls)) {
    const got =
      err !== null && typeof err === "object"
        ? `${(err as { constructor?: { name?: string } }).constructor?.name ?? "object"}: ${tryString(() => (err as { message?: unknown }).message) ?? ""}`
        : `${typeof err}: ${tryString(() => String(err)) ?? ""}`;
    throw new Error(`expectSdkError: expected an error of class ${cls.name}, got ${got}`);
  }
  assertNoSecrets(err, secrets);
  return err;
}

/**
 * For values that are meant to be printed, not thrown (T-83: a `Session`): fails when `String(value)`, a template
 * literal or `util.inspect` (hidden properties, any depth, getters) shows one of `secrets`. `JSON.stringify` is
 * left out on purpose: `session.toJSON()` is the documented way to get the real details for storing.
 */
export function assertPrintsNoSecrets(value: unknown, secrets: string[]): void {
  const shown: CollectedText[] = [
    { where: "String(value)", text: tryString(() => String(value)) ?? "" },
    { where: "`${value}`", text: tryString(() => `${value as string}`) ?? "" },
    { where: "util.inspect(value)", text: tryString(() => inspect(value)) ?? "" },
    {
      where: "util.inspect(value, { showHidden, depth: Infinity, getters })",
      text: tryString(() => inspect(value, { showHidden: true, depth: Infinity, getters: true })) ?? "",
    },
  ];
  const leaks: string[] = [];
  for (const { where, text } of shown) {
    for (const s of secrets) if (text.includes(s)) leaks.push(`  - ${JSON.stringify(s)} found in ${where}`);
  }
  if (leaks.length > 0) throw new Error(`Secret shown when printing a value (see test/helpers/leak-scan.ts):\n${leaks.join("\n")}`);
}
