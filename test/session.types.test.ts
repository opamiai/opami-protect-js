// T-83: the public types of client.session() and Session.
import { expectTypeOf, it } from "vitest";
import { OpamiProtect, Session } from "../src/index.js";
import type { Detection, DetectUsage, Placeholder, SessionData, SessionOptions, SessionProtectResult } from "../src/index.js";

it("session types", () => {
  const client = new OpamiProtect({ apiKey: "k" });
  const signal = new AbortController().signal;
  expectTypeOf<SessionOptions>().toEqualTypeOf<{ maxChars?: number }>();
  expectTypeOf<SessionData>().toEqualTypeOf<{ version: 1; maxChars: number; placeholders: Placeholder[] }>();
  // Type-level only: never called.
  const check = async () => {
    const session = client.session({ maxChars: 5000 });
    expectTypeOf(session).toEqualTypeOf<Session>();
    const result = await session.protect("x", { exclude: ["contact.email"], model: "protect-v1", idempotencyKey: "k", signal, timeout: 1000 });
    expectTypeOf(result).toEqualTypeOf<SessionProtectResult>();
    expectTypeOf(result.text).toEqualTypeOf<string>();
    expectTypeOf(result.placeholders).toEqualTypeOf<Placeholder[]>();
    expectTypeOf(result.detections).toEqualTypeOf<Detection[]>();
    expectTypeOf(result.usage).toEqualTypeOf<DetectUsage>();
    expectTypeOf(result.requestIds).toEqualTypeOf<string[]>();
    expectTypeOf(result.restore).toEqualTypeOf<(s: string) => string>();
    expectTypeOf(session.restore("x")).toEqualTypeOf<string>();
    expectTypeOf(session.placeholders).toEqualTypeOf<Placeholder[]>();
    expectTypeOf(session.toJSON()).toEqualTypeOf<SessionData>();
    expectTypeOf(Session.fromJSON(client, session.toJSON())).toEqualTypeOf<Session>();
    // @ts-expect-error output is refused, as in protect()
    await session.protect("x", { output: "replace" });
    // @ts-expect-error seed is refused
    await session.protect("x", { seed: "s" });
    // @ts-expect-error locale is refused
    await session.protect("x", { locale: "pt" });
    // @ts-expect-error restore is readonly
    result.restore = () => "";
    // @ts-expect-error new Session() is not public
    new Session();
    // @ts-expect-error version must be 1
    Session.fromJSON(client, { version: 2, maxChars: 1000, placeholders: [] });
  };
  void check;
});
