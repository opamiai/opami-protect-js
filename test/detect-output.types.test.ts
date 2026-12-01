// TS-15 / R-15: the detect() result type follows the `output` the call sends. Type rows only; they are
// checked by `npm run typecheck` (tsconfig.test.json). Each row sits in a test(...) block because vitest
// also collects this file. Nothing is cast, and no call is ever made.
import { expectTypeOf, test } from "vitest";
import { OpamiProtect, restore } from "../src/index.js";
import type {
  DetectOutput,
  DetectParams,
  DetectResult,
  DetectResultBase,
  Placeholder,
  PlaceholdersDetectResult,
  Replacement,
  ReplaceDetectResult,
} from "../src/index.js";

const client = new OpamiProtect({ apiKey: "k" });
const text = "Ligue para José";

test("1. output \"placeholders\": placeholderText and placeholders are typed, with no check", () => {
  const check = async () => {
    const p = await client.detect({ text, output: "placeholders" });
    expectTypeOf(p).toEqualTypeOf<PlaceholdersDetectResult>();
    expectTypeOf(p.placeholderText).toEqualTypeOf<string>();
    expectTypeOf(p.placeholders).toEqualTypeOf<Placeholder[]>();
    const n: number = p.placeholderText.length;
    const restored: string = restore(p.placeholderText, p.placeholders);
    // @ts-expect-error replace-mode field on a placeholders result
    void p.replacedText;
    void n;
    void restored;
  };
  void check;
});

test("2. output \"replace\": replacedText and replacements are typed", () => {
  const check = async () => {
    const r = await client.detect({ text, output: "replace" });
    expectTypeOf(r).toEqualTypeOf<ReplaceDetectResult>();
    expectTypeOf(r.replacedText).toEqualTypeOf<string>();
    expectTypeOf(r.replacements).toEqualTypeOf<Replacement[]>();
    expectTypeOf(r.replacements[0]?.start).toEqualTypeOf<number | undefined>();
    expectTypeOf(r.replacements[0]?.end).toEqualTypeOf<number | undefined>();
    expectTypeOf(r.replacements[0]?.type).toEqualTypeOf<string | undefined>();
    expectTypeOf(r.replacements[0]?.value).toEqualTypeOf<string | undefined>();
    // @ts-expect-error placeholders-mode field on a replace result
    void r.placeholderText;
  };
  void check;
});

test("3. default, \"detections\" and undefined output: exactly the base result (R-15)", () => {
  const check = async () => {
    const results = [
      await client.detect({ text }),
      await client.detect({ text, output: "detections" }),
      await client.detect({ text, output: undefined }),
    ] as const;
    for (const res of results) {
      expectTypeOf(res).toEqualTypeOf<DetectResultBase>();
      expectTypeOf(res).toEqualTypeOf<DetectResult>();
      expectTypeOf(res).not.toHaveProperty("placeholderText");
      expectTypeOf(res).not.toHaveProperty("replacedText");
    }
    const res = await client.detect({ text });
    // @ts-expect-error no placeholderText with the default output
    void res.placeholderText;
    // @ts-expect-error no replacedText with the default output
    void res.replacedText;
    const det = await client.detect({ text, output: "detections" });
    // @ts-expect-error no placeholderText with output "detections"
    void det.placeholderText;
    // @ts-expect-error no replacedText with output "detections"
    void det.replacedText;
    const und = await client.detect({ text, output: undefined });
    // @ts-expect-error no placeholderText with output undefined
    void und.placeholderText;
    // @ts-expect-error no replacedText with output undefined
    void und.replacedText;
  };
  void check;
});

test("4. a non-literal output gives the union, narrowed with `in`", () => {
  const check = async (o: DetectOutput, params: DetectParams) => {
    const viaOutput = await client.detect({ text, output: o });
    const viaParams = await client.detect(params);
    expectTypeOf(viaOutput).toEqualTypeOf<DetectResult<DetectOutput>>();
    expectTypeOf(viaParams).toEqualTypeOf<DetectResult<DetectOutput>>();
    // @ts-expect-error not narrowed yet
    void viaOutput.placeholderText;
    // @ts-expect-error not narrowed yet
    void viaParams.placeholderText;
    if ("placeholderText" in viaOutput) {
      expectTypeOf(viaOutput).toEqualTypeOf<PlaceholdersDetectResult>();
      expectTypeOf(viaOutput.placeholderText).toEqualTypeOf<string>();
    }
    if ("placeholderText" in viaParams) {
      expectTypeOf(viaParams).toEqualTypeOf<PlaceholdersDetectResult>();
    }
  };
  void check;
});

test("5. `as const` params keep the literal output", () => {
  const check = async () => {
    const q = { text: "x", output: "placeholders" } as const;
    const res = await client.detect(q);
    expectTypeOf(res).toEqualTypeOf<PlaceholdersDetectResult>();
  };
  void check;
});

test("6. the DetectResult<O> alias", () => {
  expectTypeOf<DetectResult<"placeholders">>().toEqualTypeOf<PlaceholdersDetectResult>();
  expectTypeOf<DetectResult<"replace">>().toEqualTypeOf<ReplaceDetectResult>();
  expectTypeOf<DetectResult<"detections">>().toEqualTypeOf<DetectResultBase>();
  expectTypeOf<DetectResult>().toEqualTypeOf<DetectResultBase>();
  expectTypeOf<DetectResult<DetectOutput>>().toEqualTypeOf<
    PlaceholdersDetectResult | ReplaceDetectResult | DetectResultBase
  >();
});

test("7. detect is not generic: a type argument cannot claim an output the call does not send", () => {
  const check = async () => {
    // @ts-expect-error detect takes no type argument
    await client.detect<"placeholders">({ text: "x" });
  };
  void check;
});
