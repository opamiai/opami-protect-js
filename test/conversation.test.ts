// client.conversation() and the Conversation class: the table passes from call to call, in order, and restore uses
// the first entry of each placeholder. Fake fetch against a fake API that answers per request body; no network.
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import {
  Conversation,
  InvalidTextError,
  OpamiProtectError,
  RateLimitedError,
  TextTooLongError,
  type LabelTable,
} from "../src/index.js";
import { LABELS_IDEMPOTENCY_KEY_MESSAGE } from "../src/detect-request.js";
import { MAX_CHARS_MESSAGE } from "../src/session-split.js";
import { expectSdkError } from "./helpers/leak-scan.js";
import { bodyOf, failure, labelsApi, type WireTable } from "./helpers/labels-api.js";
import { clientWith } from "./helpers/mock-api.js";

const NAMES = ["Marta Silva", "Marta", "Rui Costa"];

function setup(options: Partial<Parameters<typeof labelsApi>[0]> = {}, maxChars?: number, saved?: LabelTable) {
  const api = labelsApi({ names: NAMES, ...options });
  const client = clientWith(api, { maxRetries: 0 });
  const conv = client.conversation(saved, maxChars === undefined ? undefined : { maxChars });
  return { api, client, conv };
}

const sentTables = (api: ReturnType<typeof labelsApi>): Array<WireTable | undefined> => api.requests.map((r) => bodyOf(r).labels);

describe("client.conversation()", () => {
  it("returns a Conversation and sends nothing", () => {
    const { api, conv } = setup();
    expect(conv).toBeInstanceOf(Conversation);
    expect(api.fetch).not.toHaveBeenCalled();
    expect(conv.labels).toEqual({});
  });

  it("threads the table over two calls: {} first, then what the first call returned", async () => {
    const { api, conv } = setup();
    const a = await conv.protect("Marta Silva asked for a refund.");
    expect(a.text).toBe("[PERSON_1] asked for a refund.");
    const b = await conv.protect("Marta called again. Rui Costa answered.");
    expect(b.text).toBe("[PERSON_1] called again. [PERSON_2] answered.");
    expect(sentTables(api)).toEqual([
      {},
      { language: "en", entries: [{ placeholder: "[PERSON_1]", text: "Marta Silva", type: "person.name.full" }] },
    ]);
    expect(conv.labels.entries?.map((e) => [e.placeholder, e.text])).toEqual([
      ["[PERSON_1]", "Marta Silva"],
      ["[PERSON_1]", "Marta"],
      ["[PERSON_2]", "Rui Costa"],
    ]);
    expect(b.labels).toEqual(conv.labels);
    expect(b.placeholders.map((p) => [p.placeholder, p.text])).toEqual([["[PERSON_1]", "Marta Silva"], ["[PERSON_2]", "Rui Costa"]]);
    expect(b.requestIds).toEqual(["req_2"]);
    expect(b.usage).toEqual({ characters: 39, costEur: "0.00001000" });
  });

  it("sends no Idempotency-Key", async () => {
    const { api, conv } = setup();
    await conv.protect("Marta Silva asked.");
    await conv.protect("Marta again.");
    for (const r of api.requests) expect(r.headers.has("idempotency-key")).toBe(false);
  });

  it("runs calls in order when two are started together", async () => {
    // The first request is slow: if the second call did not wait, it would go out with an empty table.
    const { api, conv } = setup({ delay: (n) => (n === 1 ? new Promise((r) => setTimeout(r, 30)) : undefined) });
    const first = conv.protect("Marta Silva asked for a refund.");
    const second = conv.protect("Marta called again.");
    const [a, b] = await Promise.all([first, second]);
    expect(a.text).toBe("[PERSON_1] asked for a refund.");
    expect(b.text).toBe("[PERSON_1] called again.");
    expect(api.requests.map((r) => bodyOf(r).text)).toEqual(["Marta Silva asked for a refund.", "Marta called again."]);
    expect(sentTables(api)[1]?.entries?.[0]?.text).toBe("Marta Silva");
  });

  it("keeps order for many calls started at once, whatever the delays", async () => {
    const { api, conv } = setup({ delay: (n) => new Promise((r) => setTimeout(r, (5 - n) * 5)) });
    const results = await Promise.all(["Marta Silva", "Rui Costa", "Marta", "Rui Costa and Marta"].map((t) => conv.protect(t)));
    expect(results.map((r) => r.text)).toEqual(["[PERSON_1]", "[PERSON_2]", "[PERSON_1]", "[PERSON_2] and [PERSON_1]"]);
    expect(api.requests.map((r) => bodyOf(r).text)).toEqual(["Marta Silva", "Rui Costa", "Marta", "Rui Costa and Marta"]);
  });

  it("a failed call does not change the table and does not block the next call", async () => {
    const { api, conv } = setup({ override: (n) => (n === 2 ? failure(400, "invalid_text") : undefined) });
    await conv.protect("Marta Silva asked.");
    const before = conv.labels;
    await expectSdkError(conv.protect("Rui Costa asked."), InvalidTextError, ["Rui Costa"]);
    expect(conv.labels).toEqual(before);
    const c = await conv.protect("Rui Costa again.");
    expect(c.text).toBe("[PERSON_2] again.");
    expect(sentTables(api)[2]).toEqual(before);
  });

  it("does not retry a 429 more than the client allows, and keeps the table", async () => {
    const { conv } = setup({ override: (n) => (n === 1 ? failure(429, "rate_limited", { retryAfter: 0 }) : undefined) });
    await expectSdkError(conv.protect("Marta Silva asked."), RateLimitedError);
    expect(conv.labels).toEqual({});
  });
});

describe("saving and loading the table", () => {
  it("conv.labels is plain JSON; client.conversation(saved) continues the numbering", async () => {
    const { conv } = setup();
    await conv.protect("Marta Silva asked for a refund.");
    const saved: LabelTable = JSON.parse(JSON.stringify(conv.labels));
    expect(JSON.stringify(conv)).toBe(JSON.stringify(saved));
    const again = setup({}, undefined, saved);
    const r = await again.conv.protect("Rui Costa met Marta.");
    expect(r.text).toBe("[PERSON_2] met [PERSON_1].");
    expect(sentTables(again.api)[0]).toEqual(saved);
  });

  it("conv.labels is a copy: changing it changes nothing", async () => {
    const { conv } = setup();
    await conv.protect("Marta Silva asked.");
    const copy = conv.labels;
    copy.entries![0]!.text = "Someone else";
    copy.entries!.length = 0;
    expect(conv.restore("[PERSON_1]")).toBe("Marta Silva");
  });

  it("does not keep the table object it was given", async () => {
    const saved: LabelTable = { language: "en", entries: [{ placeholder: "[PERSON_1]", text: "Marta Silva" }] };
    const { api, conv } = setup({}, undefined, saved);
    saved.entries![0]!.text = "Changed";
    await conv.protect("Marta Silva asked.");
    expect(sentTables(api)[0]!.entries![0]!.text).toBe("Marta Silva");
  });

  it.each<[string, unknown, string]>([
    ["a string", "x", "conversation: labels must be an object"],
    ["an array", [], "conversation: labels must be an object"],
    ["entries that are not an array", { entries: {} }, "conversation: labels.entries must be an array"],
    ["an entry that is not an object", { entries: [1] }, "conversation: labels.entries[0] must be an object"],
    ["an entry without text", { entries: [{ placeholder: "[A_1]" }] }, "conversation: labels.entries[0] must have string placeholder and text"],
    ["a language that is not a string", { language: 1 }, "conversation: labels.language must be a string"],
    ["a type that is not a string", { entries: [{ placeholder: "[A_1]", text: "x", type: 1 }] }, "conversation: labels.entries[0].type must be a string"],
  ])("refuses %s with a TypeError that holds no value", async (_name, value, message) => {
    const { client } = setup();
    const err = await expectSdkError(() => client.conversation(value as LabelTable), TypeError, ["Marta"]);
    expect(err.message).toBe(message);
  });

  it("refuses a bad maxChars with a RangeError", async () => {
    const { client } = setup();
    const err = await expectSdkError(() => client.conversation(undefined, { maxChars: 10 }), RangeError);
    expect(err.message).toBe(MAX_CHARS_MESSAGE);
  });

  it("cannot be built by hand", async () => {
    await expectSdkError(() => new (Conversation as unknown as new (...a: unknown[]) => Conversation)(Symbol("x"), {}, {}, 1000), TypeError);
  });

  it("shows only the number of entries when inspected, never a value", async () => {
    const { conv } = setup();
    await conv.protect("Marta Silva asked.");
    expect(inspect(conv)).toBe("OpamiProtectConversation { entries: 1 }");
    expect(String(conv)).toBe("[object OpamiProtectConversation]");
  });
});

describe("restore", () => {
  it("puts back the first entry of each placeholder and leaves unknown ones", async () => {
    const { conv } = setup();
    await conv.protect("Marta Silva asked for a refund.");
    await conv.protect("Marta called again. Rui Costa answered.");
    expect(conv.restore("[PERSON_1] and [PERSON_2] said hi; [PERSON_9] stays, [PERSON_10] too.")).toBe(
      "Marta Silva and Rui Costa said hi; [PERSON_9] stays, [PERSON_10] too.",
    );
  });

  it("the result's restore uses the table of that call", async () => {
    const { conv } = setup();
    const a = await conv.protect("Marta Silva asked.");
    await conv.protect("Rui Costa asked.");
    expect(a.restore("[PERSON_1] / [PERSON_2]")).toBe("Marta Silva / [PERSON_2]");
    expect(Object.keys(a)).not.toContain("restore");
  });

  it("restores nothing from an empty conversation", () => {
    const { conv } = setup();
    expect(conv.restore("[PERSON_1]")).toBe("[PERSON_1]");
  });
});

describe("argument errors", () => {
  it("refuses an idempotency key before any request", async () => {
    const { api, conv } = setup();
    const err = await expectSdkError(conv.protect("Marta Silva asked.", { idempotencyKey: "k" } as never), OpamiProtectError, ["Marta Silva"]);
    expect(err.message).toBe(LABELS_IDEMPOTENCY_KEY_MESSAGE);
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it("refuses a text that is not a string before any request", async () => {
    const { api, conv } = setup();
    await expectSdkError(conv.protect(5 as never), OpamiProtectError);
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it("ignores a labels option on protect(): the conversation sends its own table", async () => {
    const { api, conv } = setup();
    await conv.protect("Marta Silva asked.", { labels: { entries: [{ placeholder: "[X_1]", text: "Mallory" }] } } as never);
    expect(sentTables(api)[0]).toEqual({});
  });

  it("rejects at once when the signal is already aborted, and sends nothing", async () => {
    const { api, conv } = setup();
    const ac = new AbortController();
    const reason = new Error("stop");
    ac.abort(reason);
    expect(await expectSdkError(conv.protect("Marta Silva asked.", { signal: ac.signal }), Error)).toBe(reason);
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it("an abort while waiting for an earlier call rejects at once, and the later call still runs in order", async () => {
    const { api, conv } = setup({ delay: (n) => (n === 1 ? new Promise((r) => setTimeout(r, 30)) : undefined) });
    const first = conv.protect("Marta Silva asked.");
    const ac = new AbortController();
    const second = conv.protect("Rui Costa asked.", { signal: ac.signal });
    const third = conv.protect("Marta again.");
    const reason = new Error("stop");
    ac.abort(reason);
    expect(await expectSdkError(second, Error)).toBe(reason);
    expect((await first).text).toBe("[PERSON_1] asked.");
    expect((await third).text).toBe("[PERSON_1] again.");
    expect(api.requests.map((r) => bodyOf(r).text)).toEqual(["Marta Silva asked.", "Marta again."]);
  });
});

describe("long texts", () => {
  /** Paragraphs of about 90 characters, one name each, so every cut falls between paragraphs. */
  const paragraphs = Array.from({ length: 40 }, (_, i) => `${i % 2 === 0 ? "Marta Silva" : "Rui Costa"} wrote note ${i} about the order.`);
  const longText = paragraphs.join("\n\n");

  it("splits the text, sends the table from part to part in order, and joins the parts", async () => {
    const { api, conv } = setup({}, 1000);
    const r = await conv.protect(longText);
    expect(api.requests.length).toBeGreaterThan(1);
    const sent = api.requests.map((q) => bodyOf(q));
    expect(sent.map((s) => s.text).join("")).toBe(longText); // no overlap, nothing lost
    expect(sent[0]!.labels).toEqual({});
    for (let i = 1; i < sent.length; i++) {
      expect(sent[i]!.labels!.entries!.map((e) => e.text)).toEqual(["Marta Silva", "Rui Costa"]);
    }
    expect(r.text).toBe(longText.replaceAll("Marta Silva", "[PERSON_1]").replaceAll("Rui Costa", "[PERSON_2]"));
    expect(r.requestIds).toEqual(api.requests.map((_, i) => `req_${i + 1}`));
    expect(r.usage.characters).toBe(Array.from(longText).length);
    expect(r.usage.costEur).toBe(`0.0000${api.requests.length}000`); // each fake call costs 0.00001000
    expect(conv.labels.entries).toHaveLength(2);
  });

  it("cuts at a paragraph border, so no part starts or ends inside a name", async () => {
    const { api, conv } = setup({}, 1000);
    await conv.protect(longText);
    for (const q of api.requests) {
      const t = bodyOf(q).text;
      expect(t.startsWith("Marta Silva") || t.startsWith("Rui Costa") || t.startsWith("\n\n")).toBe(true);
    }
  });

  it("does not send a part that is only whitespace", async () => {
    const text = `Marta Silva asked.${" ".repeat(1500)}Rui Costa answered.`;
    const { api, conv } = setup({}, 1000);
    const r = await conv.protect(text);
    expect(api.requests.every((q) => bodyOf(q).text.trim() !== "")).toBe(true);
    expect(r.text).toBe(`[PERSON_1] asked.${" ".repeat(1500)}[PERSON_2] answered.`);
  });

  it("leaves the table unchanged when a later part fails", async () => {
    const { conv } = setup({ override: (n) => (n === 2 ? failure(429, "rate_limited") : undefined) }, 1000);
    await expectSdkError(conv.protect(longText), RateLimitedError, ["Marta Silva"]);
    expect(conv.labels).toEqual({});
  });

  it("halves maxChars after a 413 for that call only: the next call starts again at the set size", async () => {
    const { api, conv } = setup(
      { override: (n, rec) => (n === 1 && bodyOf(rec).text.length > 1500 ? failure(413, "text_too_long") : undefined) },
      2000,
    );
    const r = await conv.protect(longText);
    expect(r.text).toBe(longText.replaceAll("Marta Silva", "[PERSON_1]").replaceAll("Rui Costa", "[PERSON_2]"));
    const first = api.requests.length;
    expect(Math.max(...api.requests.slice(1).map((q) => bodyOf(q).text.length))).toBeLessThanOrEqual(1000);
    const later = await conv.protect(longText);
    expect(later.text).toBe(r.text);
    const sizes = api.requests.slice(first).map((q) => bodyOf(q).text.length);
    expect(Math.max(...sizes)).toBeGreaterThan(1000); // back to 2,000, not the halved 1,000
  });

  it("throws a 413 once maxChars is at its minimum", async () => {
    const { conv } = setup({ override: () => failure(413, "text_too_long") }, 1000);
    await expectSdkError(conv.protect(longText), TextTooLongError);
  });

  it("a text that fits is one request", async () => {
    const { api, conv } = setup();
    await conv.protect("Marta Silva asked.");
    expect(api.requests).toHaveLength(1);
  });
});
