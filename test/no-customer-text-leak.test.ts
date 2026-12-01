// TS-12 (T-56): non-string text rows of the customer-text leak table. T-18 has not landed, so this file holds
// only these rows; T-18 adds the rest and takes over the constants (and "TS-12 (non-string text)" is not left out).
import { describe, it } from "vitest";
import { OpamiProtectError } from "../src/index.js";
import { expectSdkError, TEST_API_KEY } from "./helpers/leak-scan.js";
import { clientWith, createMockApi } from "./helpers/mock-api.js";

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
