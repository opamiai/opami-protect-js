import { afterEach, describe, expect, it, vi } from "vitest";
import { restore } from "../src/index.js";
import { expectSdkError } from "./helpers/leak-scan.js";

const ph = (placeholder: string, text: string) => ({ placeholder, text });

describe("restore", () => {
  it("1. R-21 example", () => {
    const list = [ph("[PERSON_1]", "José"), ph("[EMAIL_1]", "[PERSON_1]@x.pt")];
    expect(restore("[PERSON_1] / [EMAIL_1] / [PERSON_1] / [PHONE_9]", list)).toBe(
      "José / [PERSON_1]@x.pt / José / [PHONE_9]",
    );
  });

  it("2. [PERSON_1] vs [PERSON_10]", () => {
    expect(
      restore("[PERSON_10] [PERSON_1] [PERSON_100]", [ph("[PERSON_1]", "A"), ph("[PERSON_10]", "B")]),
    ).toBe("B A [PERSON_100]");
    expect(restore("[PERSON_10] [PERSON_1]", [ph("[PERSON_1]", "A")])).toBe("[PERSON_10] A");
  });

  it("3. one pass (swap)", () => {
    const list = [ph("[PERSON_1]", "[EMAIL_1]"), ph("[EMAIL_1]", "[PERSON_1]")];
    expect(restore("[PERSON_1][EMAIL_1]", list)).toBe("[EMAIL_1][PERSON_1]");
  });

  it("4. replacement patterns are literal", () => {
    for (const v of ["US$1", "$&", "$$", "$`"]) {
      expect(restore("a [X_1] b", [ph("[X_1]", v)])).toBe(`a ${v} b`);
    }
  });

  it("5. placement", () => {
    const list = [ph("[PERSON_1]", "José")];
    expect(restore("[PERSON_1] x", list)).toBe("José x");
    expect(restore("x [PERSON_1]", list)).toBe("x José");
    expect(restore("Olá[PERSON_1]!", list)).toBe("OláJosé!");
    expect(restore("👋[PERSON_1]👋", list)).toBe("👋José👋");
    expect(restore("[[PERSON_1]]", list)).toBe("[José]");
    expect(restore("[PERSON_1]".repeat(1000), list)).toBe("José".repeat(1000));
  });

  it("6. exactness", () => {
    const text = "[person_1] [PESSOA_1] [ PERSON_1 ]";
    expect(restore(text, [ph("[PERSON_1]", "José")])).toBe(text);
  });

  it("7. edge inputs", () => {
    expect(restore("[A_1]", [])).toBe("[A_1]");
    expect(restore("", [ph("[A_1]", "x")])).toBe("");
    expect(restore("[A_1] PERSON_1 [A]B]", [ph("", "x"), ph("PERSON_1", "y"), ph("[A]B]", "z")])).toBe(
      "[A_1] PERSON_1 [A]B]",
    );
    expect(restore("[A_1]", [ph("[A_1]", "first"), ph("[A_1]", "second")])).toBe("first");
    expect(restore("a[A_1]b", [ph("[A_1]", "")])).toBe("ab");
  });

  it("8. frozen inputs, no mutation", () => {
    const list = Object.freeze([
      Object.freeze(ph("[PERSON_1]", "José")),
      Object.freeze(ph("[EMAIL_1]", "[PERSON_1]@x.pt")),
    ]);
    const a = restore("[PERSON_1] [EMAIL_1]", list);
    const b = restore("[PERSON_1] [EMAIL_1]", list);
    expect(a).toBe("José [PERSON_1]@x.pt");
    expect(b).toBe(a);
    expect(list).toEqual([ph("[PERSON_1]", "José"), ph("[EMAIL_1]", "[PERSON_1]@x.pt")]);
  });

  it("9. TypeErrors without values", async () => {
    const S = "SECRET-SENTINEL";
    const cases: Array<() => string> = [
      () => restore(123 as any, [ph("[A_1]", S)]),
      () => restore(S, null as any),
      () => restore(S, [{ placeholder: `[A_1]${S}` }] as any),
      () => restore(S, [null] as any),
    ];
    for (const c of cases) {
      const err = await expectSdkError(c, TypeError, [S]);
      expect(err.message).not.toContain(S);
    }
    const missing = await expectSdkError(() => restore("x", [{ placeholder: "[A_1]" }] as any), TypeError);
    expect(missing.message).toContain("restore: placeholders[0] must have string placeholder and text");
    await expectSdkError(() => restore("", [{ placeholder: "[A_1]" }] as any), TypeError);
  });

});

describe("restore without client or network", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("10. never calls fetch and needs no key", () => {
    delete process.env.OPAMI_API_KEY;
    const spy = vi.fn(() => {
      throw new Error("fetch called");
    });
    vi.stubGlobal("fetch", spy);
    const list = [ph("[PERSON_1]", "José"), ph("[EMAIL_1]", "[PERSON_1]@x.pt")];
    expect(restore("[PERSON_1] / [EMAIL_1] / [PERSON_1] / [PHONE_9]", list)).toBe(
      "José / [PERSON_1]@x.pt / José / [PHONE_9]",
    );
    expect(spy).not.toHaveBeenCalled();
  });
});
