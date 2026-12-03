// TS-12 (T-56): non-string text rows of the customer-text leak table. T-18 has not landed, so this file holds
// only these rows; T-18 adds the rest and takes over the constants (and "TS-12 (non-string text)" is not left out).
import { describe, expect, it } from "vitest";
import { InvalidRequestError, OpamiProtectError } from "../src/index.js";
import { assertPrintsNoSecrets, expectSdkError, TEST_API_KEY } from "./helpers/leak-scan.js";
import { clientWith, createMockApi } from "./helpers/mock-api.js";
import { errorResponse, fakeApi, filler } from "./helpers/session-api.js";

const CUSTOMER_TEXT = "SECRET-TEXT";
const CUSTOMER_SEED = "SECRET-SEED";
const SECRETS = [TEST_API_KEY, CUSTOMER_TEXT, CUSTOMER_SEED];

describe("TS-12 (non-string text) leaks nothing", () => {
  const client = () => clientWith(createMockApi(), { maxRetries: 0 }); // TS-26

  it("object text with a seed", async () => {
    await expectSdkError(() => client().detect({ text: { s: CUSTOMER_TEXT } as any, seed: CUSTOMER_SEED }), OpamiProtectError, SECRETS);
  });
  it("Symbol text", async () => {
    await expectSdkError(() => client().detect({ text: Symbol(CUSTOMER_TEXT) as any, seed: CUSTOMER_SEED }), OpamiProtectError, SECRETS);
  });
  it("array text", async () => {
    await expectSdkError(() => client().detect({ text: [CUSTOMER_TEXT] as any }), OpamiProtectError, SECRETS);
  });
  it("protect with object text", async () => {
    await expectSdkError(() => client().protect({ s: CUSTOMER_TEXT } as any), OpamiProtectError, SECRETS);
  });
});

// T-83: session rows. A part's error leaves through client.protect() (TS-25); the session's own errors are fixed.
describe("Session leaks nothing", () => {
  const NAME_1 = "Ana SECRET-Silva";
  const NAME_2 = "Rui SECRET-Melo";
  const TEXT = `${NAME_1} ${filler(1500)} ${NAME_2}`;
  const SESSION_SECRETS = [TEST_API_KEY, NAME_1, NAME_2, "SECRET-"];
  const names = [
    { text: NAME_1, type: "person.name", label: "PERSON" },
    { text: NAME_2, type: "person.name", label: "PERSON" },
  ];

  it("a failing part 2 whose API message echoes the part text: no part text, no real value", async () => {
    const fake = fakeApi({
      names,
      override: (n, r) =>
        n === 2 ? errorResponse(400, "invalid_request", `bad: ${(JSON.parse(r.bodyText) as { text: string }).text}`) : undefined,
    });
    const session = clientWith(fake.api, { apiKey: TEST_API_KEY, maxRetries: 0 }).session({ maxChars: 1000 });
    await expectSdkError(() => session.protect(TEXT), OpamiProtectError, SESSION_SECRETS);
    expect(session.placeholders).toEqual([]);
  });

  it("a part error after earlier calls filled the map: no real value from the map", async () => {
    const fake = fakeApi({ names, override: (n) => (n === 2 ? errorResponse(400, "invalid_request") : undefined) });
    const session = clientWith(fake.api, { apiKey: TEST_API_KEY, maxRetries: 0 }).session();
    await session.protect(NAME_1);
    await expectSdkError(() => session.protect(NAME_2), InvalidRequestError, SESSION_SECRETS);
  });

  it("the guard error, the idempotencyKey RangeError and non-string text carry no text", async () => {
    const guard = fakeApi({ names, edit: (_n, b) => { b.placeholder_text += "!"; } });
    const s1 = clientWith(guard.api, { apiKey: TEST_API_KEY }).session();
    await expectSdkError(() => s1.protect(`Hi ${NAME_1}`), OpamiProtectError, SESSION_SECRETS);
    const s2 = clientWith(fakeApi({ names }).api, { apiKey: TEST_API_KEY }).session();
    await expectSdkError(() => s2.protect(NAME_1, { idempotencyKey: `SECRET-${"k".repeat(250)}` }), RangeError, SESSION_SECRETS);
    await expectSdkError(() => s2.protect({ s: NAME_1 } as any), OpamiProtectError, SESSION_SECRETS);
  });

  it("fromJSON errors name only the field or index", async () => {
    const client = clientWith(createMockApi(), { apiKey: TEST_API_KEY });
    const { Session } = await import("../src/index.js");
    const entry = { placeholder: "[PERSON_1]", entityId: "[PERSON_1]", type: "person.name", text: NAME_1 };
    await expectSdkError(
      () => Session.fromJSON(client, { version: 1, maxChars: 1000, placeholders: [entry, { ...entry, placeholder: "[PERSON_2]" }] }),
      TypeError,
      SESSION_SECRETS,
    );
    await expectSdkError(
      () => Session.fromJSON(client, { version: 1, maxChars: 1000, placeholders: [{ ...entry, placeholder: NAME_2 }] }),
      TypeError,
      SESSION_SECRETS,
    );
  });

  it("util.inspect(session) and String(session) show no real value", async () => {
    const fake = fakeApi({ names });
    const session = clientWith(fake.api, { apiKey: TEST_API_KEY }).session({ maxChars: 1000 });
    const result = await session.protect(TEXT);
    expect(result.placeholders).toHaveLength(2);
    assertPrintsNoSecrets(session, SESSION_SECRETS);
  });
});
