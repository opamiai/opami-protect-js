// TS-18: the replace-mode TSDoc, read through the TypeScript checker (what an editor shows on hover).
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

const TARGETS = [
  "DetectParams.output",
  "DetectParams.seed",
  "DetectParams.locale",
  "ReplaceDetectResult",
  "ReplaceDetectResult.replacedText",
  "ReplaceDetectResult.replacements",
  'detect overload (output: "replace")',
] as const;
const PSEUDONYMISATION_TARGETS = [
  "DetectParams.output",
  "DetectParams.seed",
  "DetectParams.locale",
  "ReplaceDetectResult",
  'detect overload (output: "replace")',
] as const;
const texts = new Map<string, string>();

/** The text with every "not anonymity" removed (case-insensitive). */
function withoutNotAnonymity(text: string): string {
  return text.replace(/not anonymity/gi, "");
}
function hasOtherAnonym(text: string): boolean {
  return /anonym/i.test(withoutNotAnonymity(text));
}

function need(name: string): string {
  const text = texts.get(name);
  expect(text, name).toBeTypeOf("string");
  expect(text!.length, `${name} has no TSDoc text`).toBeGreaterThan(0);
  return text!;
}

beforeAll(() => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const configPath = fileURLToPath(new URL("../tsconfig.json", import.meta.url));
  const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, root);
  const program = ts.createProgram([entry], parsed.options);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entry);
  if (!source) throw new Error("src/index.ts not found");
  const moduleSymbol = checker.getSymbolAtLocation(source);
  if (!moduleSymbol) throw new Error("module symbol not found");
  const exportsList = checker.getExportsOfModule(moduleSymbol);

  const exported = (name: string): ts.Symbol => {
    let sym = exportsList.find((s) => s.name === name);
    if (!sym) throw new Error(`${name} not found`);
    if (sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    return sym;
  };
  const doc = (sym: ts.Symbol): string => ts.displayPartsToString(sym.getDocumentationComment(checker));
  const member = (typeSym: ts.Symbol, label: string, prop: string): ts.Symbol => {
    const m = checker.getPropertyOfType(checker.getDeclaredTypeOfSymbol(typeSym), prop);
    if (!m) throw new Error(`${label}.${prop} not found`);
    return m;
  };

  const params = exported("DetectParams");
  for (const prop of ["output", "seed", "locale"]) {
    texts.set(`DetectParams.${prop}`, doc(member(params, "DetectParams", prop)));
  }
  const result = exported("ReplaceDetectResult");
  texts.set("ReplaceDetectResult", doc(result));
  for (const prop of ["replacedText", "replacements"]) {
    texts.set(`ReplaceDetectResult.${prop}`, doc(member(result, "ReplaceDetectResult", prop)));
  }

  const client = exported("OpamiProtect");
  const instance = checker.getDeclaredTypeOfSymbol(client);
  const detect = checker.getPropertyOfType(instance, "detect");
  if (!detect) throw new Error("OpamiProtect.detect not found");
  const signatures = checker.getTypeOfSymbol(detect).getCallSignatures();
  if (signatures.length !== 4) throw new Error(`detect has ${signatures.length} call signatures, expected 4`);
  const replaceSigs = signatures.filter((sig) => {
    const first = sig.getParameters()[0];
    if (!first) return false;
    const firstType = checker.getTypeOfSymbol(first);
    const output = checker.getPropertyOfType(firstType, "output");
    return output !== undefined && checker.typeToString(checker.getTypeOfSymbol(output)) === '"replace"';
  });
  if (replaceSigs.length !== 1) throw new Error(`expected exactly one "replace" overload, found ${replaceSigs.length}`);
  texts.set('detect overload (output: "replace")', ts.displayPartsToString(replaceSigs[0]!.getDocumentationComment(checker)));
}, 60_000);

describe("replace-mode TSDoc", () => {
  it("has exactly the 7 targets", () => {
    expect(TARGETS.length).toBe(7);
  });

  it("filled one non-empty text per target", () => {
    expect([...texts.keys()].sort()).toEqual([...TARGETS].sort());
    for (const value of texts.values()) {
      expect(value).toBeTypeOf("string");
      expect(value.length).toBeGreaterThan(0);
    }
  });

  it.each(TARGETS)("%s says beta", (name) => {
    expect(need(name)).toMatch(/\bbeta\b/i);
  });

  it.each(TARGETS)("%s says billed at 2x", (name) => {
    expect(need(name)).toContain("billed at 2x");
  });

  it.each(PSEUDONYMISATION_TARGETS)("%s says pseudonymisation, not anonymity", (name) => {
    expect(need(name)).toContain("pseudonymisation, not anonymity");
  });

  it.each(TARGETS)("%s has no other anonym word", (name) => {
    expect(hasOtherAnonym(need(name)), name).toBe(false);
  });

  it("the anonym helper flags the wrong word and passes the right phrase", () => {
    expect(hasOtherAnonym("fully anonymised")).toBe(true);
    expect(hasOtherAnonym("pseudonymisation, not anonymity")).toBe(false);
  });
});
