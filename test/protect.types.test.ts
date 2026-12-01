import { expectTypeOf, it } from "vitest";
import { OpamiProtect, restore } from "../src/index.js";
import type { DetectResult, DetectUsage, Placeholder, ProtectOptions, ProtectResult } from "../src/index.js";

it("protect types", () => {
  const client = new OpamiProtect({ apiKey: "k" });
  const signal = new AbortController().signal;
  // Type-level only: never called.
  const check = async () => {
    const result = await client.protect("x");
    expectTypeOf(result).toEqualTypeOf<ProtectResult>();
    expectTypeOf(result.text).toEqualTypeOf<string>();
    expectTypeOf(result.requestId).toEqualTypeOf<string>();
    expectTypeOf(result.usage).toEqualTypeOf<DetectUsage>();
    expectTypeOf(result.restore).toEqualTypeOf<(s: string) => string>();
    expectTypeOf(result.placeholders).toEqualTypeOf<Placeholder[]>();
    restore("x", result.placeholders);
    await client.protect("x", {
      exclude: ["contact.email"],
      model: "protect-v1",
      idempotencyKey: "k",
      signal,
      timeout: 1000,
    });
    // @ts-expect-error restore is readonly
    result.restore = () => "";
    expectTypeOf(client.detect({ text: "x" })).resolves.toEqualTypeOf<DetectResult>();
  };
  void check;
});

it("R-42: protect() options cannot carry output, seed or locale", () => {
  const client = new OpamiProtect({ apiKey: "k" });
  const signal = new AbortController().signal;
  expectTypeOf<NonNullable<ProtectOptions["output"]>>().toBeNever();
  expectTypeOf<NonNullable<ProtectOptions["seed"]>>().toBeNever();
  expectTypeOf<NonNullable<ProtectOptions["locale"]>>().toBeNever();
  // Type-level only: never called.
  const check = async () => {
    await client.protect("Ligue para José", { exclude: ["contact.email"] });
    // @ts-expect-error output is not allowed
    await client.protect("Ligue para José", { exclude: ["contact.email"], output: "replace" });
    // @ts-expect-error output is not allowed
    await client.protect("x", { output: "replace" });
    // @ts-expect-error output is not allowed
    await client.protect("x", { output: "detections" });
    // @ts-expect-error seed is not allowed
    await client.protect("x", { seed: "x" });
    // @ts-expect-error locale is not allowed
    await client.protect("x", { locale: "pt" });
    const withSeed = { exclude: ["contact.email"], seed: "x" };
    // @ts-expect-error seed is not allowed, even from a variable
    await client.protect("x", withSeed);
    const withLocale = { locale: "pt" as const };
    // @ts-expect-error locale is not allowed, even from a variable
    await client.protect("x", withLocale);
    const withOutput = { output: "replace" as const };
    // @ts-expect-error output is not allowed, even from a variable
    await client.protect("x", withOutput);
    await client.protect("x", {
      model: "protect-v2",
      exclude: ["contact.email"],
      idempotencyKey: "k",
      signal,
    });
  };
  void check;
});
