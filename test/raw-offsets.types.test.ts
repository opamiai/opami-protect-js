// TS-36 / R-36: codePointStart and codePointEnd are required numbers on Detection, Replacement and the
// types detect() returns. Type rows only, checked by `npm run typecheck` (tsconfig.test.json). Each row
// sits in a test(...) block because vitest also collects this file. Nothing is cast and no call is made.
import { expectTypeOf, test } from "vitest";
import type { Detection, DetectResultBase, OpamiProtect, Replacement, ReplaceDetectResult } from "../src/index.js";

type Raw = { codePointStart: number; codePointEnd: number };
type RawKeys = "codePointStart" | "codePointEnd";

test("raw offsets are required numbers on the public types", () => {
  expectTypeOf<Pick<Detection, RawKeys>>().toEqualTypeOf<Raw>();
  expectTypeOf<Pick<Replacement, RawKeys>>().toEqualTypeOf<Raw>();
  expectTypeOf<Pick<ReplaceDetectResult["replacements"][number], RawKeys>>().toEqualTypeOf<Raw>();
  expectTypeOf<Pick<DetectResultBase["detections"][number], RawKeys>>().toEqualTypeOf<Raw>();
});

test("object literals must carry both raw offsets", () => {
  // @ts-expect-error codePointStart is missing
  const detNoStart: Detection = { text: "x", type: "t", start: 0, end: 1, codePointEnd: 1, entityId: "e" };
  // @ts-expect-error codePointEnd is missing
  const detNoEnd: Detection = { text: "x", type: "t", start: 0, end: 1, codePointStart: 0, entityId: "e" };
  // @ts-expect-error codePointStart is missing
  const repNoStart: Replacement = { start: 0, end: 1, codePointEnd: 1, type: "t", value: "v" };
  // @ts-expect-error codePointEnd is missing
  const repNoEnd: Replacement = { start: 0, end: 1, codePointStart: 0, type: "t", value: "v" };
  // @ts-expect-error codePointStart is a string
  const detString: Detection = { text: "x", type: "t", start: 0, end: 1, codePointStart: "7", codePointEnd: 1, entityId: "e" };
  void detNoStart;
  void detNoEnd;
  void repNoStart;
  void repNoEnd;
  void detString;
});

test("detect() results carry the raw offsets", () => {
  async function typeOnly(client: OpamiProtect): Promise<void> {
    const r = await client.detect({ text: "x", output: "replace" });
    expectTypeOf(r.detections).items.toHaveProperty("codePointStart").toEqualTypeOf<number>();
    expectTypeOf(r.detections).items.toHaveProperty("codePointEnd").toEqualTypeOf<number>();
    expectTypeOf(r.replacements).items.toHaveProperty("codePointStart").toEqualTypeOf<number>();
    expectTypeOf(r.replacements).items.toHaveProperty("codePointEnd").toEqualTypeOf<number>();
    const d = await client.detect({ text: "x" });
    expectTypeOf(d.detections).items.toHaveProperty("codePointStart").toEqualTypeOf<number>();
    expectTypeOf(d.detections).items.toHaveProperty("codePointEnd").toEqualTypeOf<number>();
  }
  void typeOnly;
});
