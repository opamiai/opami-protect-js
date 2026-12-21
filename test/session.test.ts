// T-83 / TS-47: client.session() and the Session class, against a fake API that answers per request body.
import { inspect } from "node:util";
import { describe, expect, it, vi } from "vitest";
import {
  IdempotencyKeyReusedError,
  InvalidTextError,
  OpamiProtect,
  OpamiProtectError,
  RequestTooLargeError,
  Session,
  TextTooLongError,
  type ProtectOptions,
  type SessionData,
} from "../src/index.js";
import { GUARD_MESSAGE, KEY_LENGTH_MESSAGE, NO_BORDER_MESSAGE } from "../src/session.js";
import { MAX_CHARS_MESSAGE, splitText } from "../src/session-split.js";
import { expectSdkError } from "./helpers/leak-scan.js";
import { clientWith, UUID4_RE } from "./helpers/mock-api.js";
import { errorResponse, fakeApi, filler, type KnownName } from "./helpers/session-api.js";

const PERSON = (text: string): KnownName => ({ text, type: "person.name", label: "PERSON" });
const ORG = (text: string): KnownName => ({ text, type: "org.name", label: "ORG" });

const cp = (s: string) => Array.from(s).length;

/** `n` code points of distinct words ("w0 w1 w2 ..."), so any slice that starts at a word occurs only once. */
function words(n: number): string {
  let s = "";
  for (let i = 0; s.length < n; i++) s += `w${i} `;
  return s.slice(0, n);
}

/** The start of the word that begins at or after `at` (ASCII text). */
function wordStartFrom(text: string, at: number): number {
  let i = at;
  while (text[i - 1] !== " ") i++;
  return i;
}

function setup(options: Parameters<typeof fakeApi>[0], session: { maxChars?: number } = {}, client: { maxRetries?: number } = {}) {
  const fake = fakeApi(options);
  const c = clientWith(fake.api, client);
  return { ...fake, client: c, session: c.session(session) };
}

/** Every detection points at its own text in the original, in both offset systems, and the map is one-to-one. */
function checkResult(text: string, result: Awaited<ReturnType<Session["protect"]>>, session: Session) {
  const cps = Array.from(text);
  for (const d of result.detections) {
    expect(text.slice(d.start, d.end)).toBe(d.text);
    expect(cps.slice(d.codePointStart, d.codePointEnd).join("")).toBe(d.text);
    expect(d.entityId).toMatch(/^\[[^[\]]+\]$/);
  }
  const all = session.placeholders;
  expect(new Set(all.map((e) => e.placeholder)).size).toBe(all.length);
  expect(new Set(all.map((e) => e.text)).size).toBe(all.length);
  for (const e of all) expect(e.entityId).toBe(e.placeholder);
}

describe("acceptance", () => {
  it("1. a 60,000-character text with the same name on page 1 and page 3: one label, exact restore", async () => {
    const page = (n: number) => `${filler(24_000, `café😀${n}`)}. `;
    const text = `Olá José Antônio 😀, ${page(1)}${page(2)} De novo José Antônio, ação! ${page(3)} Fim.`;
    expect(cp(text)).toBeGreaterThan(60_000);
    const { session, texts } = setup({ names: [PERSON("José Antônio")] });
    const result = await session.protect(text);
    expect(texts().length).toBeGreaterThanOrEqual(3);
    expect(result.placeholders).toEqual([
      { placeholder: "[PERSON_1]", entityId: "[PERSON_1]", type: "person.name", text: "José Antônio" },
    ]);
    expect(result.text.split("[PERSON_1]")).toHaveLength(3);
    expect(result.text).not.toContain("José Antônio");
    expect(result.detections).toHaveLength(2);
    expect(session.restore(result.text)).toBe(text);
    expect(result.restore(result.text)).toBe(text);
    checkResult(text, result, session);
  });

  it("2. two documents share labels; different people never share one (relabelled from the API's own numbers)", async () => {
    const { session } = setup({ names: [PERSON("Ana Silva"), PERSON("Bruno Costa"), PERSON("Carla Dias")] });
    const a = await session.protect("Ana Silva met Bruno Costa.");
    expect(a.text).toBe("[PERSON_1] met [PERSON_2].");
    const b = await session.protect("Carla Dias, then Bruno Costa and Ana Silva.");
    // the API answered [PERSON_1] for Carla here: the session gives her the next free number
    expect(b.text).toBe("[PERSON_3], then [PERSON_2] and [PERSON_1].");
    expect(b.placeholders.map((p) => p.placeholder)).toEqual(["[PERSON_3]", "[PERSON_2]", "[PERSON_1]"]);
    expect(session.placeholders.map((p) => [p.placeholder, p.text])).toEqual([
      ["[PERSON_1]", "Ana Silva"],
      ["[PERSON_2]", "Bruno Costa"],
      ["[PERSON_3]", "Carla Dias"],
    ]);
    expect(session.restore(b.text)).toBe("Carla Dias, then Bruno Costa and Ana Silva.");
    checkResult("Carla Dias, then Bruno Costa and Ana Silva.", b, session);
  });

  it("3. a name on a split border is found once, whole", async () => {
    // "Maria Fernanda" crosses the end of part 1, which only sees "Maria" (or less).
    const head = filler(990);
    const text = `${head}Maria Fernanda ${filler(1500)}`;
    const parts = splitText(text, 1000);
    expect(parts[0]!.cpEnd).toBeGreaterThan(990);
    expect(parts[0]!.cpEnd).toBeLessThan(1004);
    const { session } = setup(
      { names: (n) => (n === 1 ? [PERSON("Maria")] : [PERSON("Maria Fernanda")]) },
      { maxChars: 1000 },
    );
    const result = await session.protect(text);
    const around = result.detections.filter((d) => d.codePointStart < 1004 && d.codePointEnd > 990);
    expect(around.map((d) => d.text)).toEqual(["Maria Fernanda"]);
    expect(session.placeholders.map((p) => p.text)).toEqual(["Maria Fernanda"]); // the cut "Maria" adds no entry
    expect(result.text).toBe(`${head}[PERSON_1] ${filler(1500)}`);
    expect(session.restore(result.text)).toBe(text);
  });

  it("4. restore with the merged map equals the original (several names over many parts, emoji, accents)", async () => {
    const names = ["Ana Silva", "João Gonçalves", "Zoë 😀 Müller", "Émile Zola"];
    let text = "";
    for (let i = 0; i < 40; i++) text += `${filler(300, "texto")}${names[i % names.length]} disse olá. `;
    const { session } = setup({ names: names.map(PERSON) }, { maxChars: 1000 });
    const result = await session.protect(text);
    expect(session.placeholders).toHaveLength(4);
    expect(session.restore(result.text)).toBe(text);
    checkResult(text, result, session);
  });

  it("5. no request carries the map, an earlier label or a session field", async () => {
    const { session, api, texts } = setup({ names: [PERSON("Ana Silva"), PERSON("Bruno Costa")] }, { maxChars: 1000 });
    const doc1 = `Ana Silva ${filler(2500)} Bruno Costa`;
    await session.protect(doc1, { exclude: ["contact.email"] });
    await session.protect("Bruno Costa again", { exclude: ["contact.email"] });
    for (const r of api.requests) {
      const body = JSON.parse(r.bodyText) as Record<string, unknown>;
      expect(Object.keys(body)).toEqual(["model", "text", "exclude", "output"]);
      expect(body["output"]).toBe("placeholders");
      expect(r.bodyText).not.toMatch(/\[PERSON_|session|placeholders"\s*:\s*\[/i);
      const headerNames: string[] = [];
      r.headers.forEach((v, k) => {
        headerNames.push(k);
        expect(v).not.toMatch(/PERSON|Ana|Bruno/);
      });
      expect(headerNames.sort()).toEqual(["authorization", "content-type", "idempotency-key", "x-opami-client"]);
    }
    // every body text is exactly a slice of the document it came from
    const parts = splitText(doc1, 1000).filter((p) => !p.blank);
    expect(texts()).toEqual([...parts.map((p) => p.text), "Bruno Costa again"]);
  });

  it("6. a text under the limit makes exactly one request with the whole text", async () => {
    const { session, texts } = setup({ names: [PERSON("Ana Silva")] });
    const text = `Ana Silva ${filler(19_000)}`;
    const result = await session.protect(text);
    expect(texts()).toEqual([text]);
    expect(result.requestIds).toEqual(["req_1"]);
  });
});

describe("labels", () => {
  it("the first label for a spelling is kept across languages", async () => {
    let lang = "PERSON";
    const { session } = setup({ names: () => [{ text: "Ana Silva", type: "person.name", label: lang }, { text: "Rui Melo", type: "person.name", label: lang }] });
    expect((await session.protect("Ana Silva")).text).toBe("[PERSON_1]");
    lang = "PESSOA";
    const r = await session.protect("Rui Melo e Ana Silva");
    expect(r.text).toBe("[PESSOA_1] e [PERSON_1]");
  });

  it("numbers continue per prefix and never reuse a loaded label", async () => {
    const fake = fakeApi({ names: [PERSON("Novo Nome")] });
    const c = clientWith(fake.api);
    const s = Session.fromJSON(c, {
      version: 1,
      maxChars: 20_000,
      placeholders: [{ placeholder: "[PERSON_7]", entityId: "[PERSON_7]", type: "person.name", text: "Velho" }],
    });
    expect((await s.protect("Novo Nome")).text).toBe("[PERSON_8]");
  });

  it("a fresh one-part text equals the API's placeholderText (overlapping and nested detections)", async () => {
    const names = [PERSON("Ana"), PERSON("Ana Silva"), ORG("Silva Lda"), PERSON("Rui")];
    const text = "Ana Silva Lda paid Rui. Ana went home. Rui too.";
    const { session, client } = setup({ names });
    const own = await client.protect(text);
    const r = await session.protect(text);
    expect(r.text).toBe(own.text); // fresh session: the API's labels are the session's labels
    expect(r.detections.map((d) => [d.text, d.start, d.end])).toEqual(
      [...own.detections].sort((a, b) => a.start - b.start || a.end - b.end).map((d) => [d.text, d.start, d.end]),
    );
  });

  it("summed usage and costEur, requestIds in order", async () => {
    const { session, texts } = setup({ names: [] }, { maxChars: 1000 });
    const text = filler(2500);
    const r = await session.protect(text);
    const chars = texts().map(cp);
    expect(r.usage.characters).toBe(chars.reduce((a, b) => a + b, 0));
    expect(r.usage.costEur).toBe(`0.${String(r.usage.characters).padStart(8, "0")}`);
    expect(r.requestIds).toEqual(texts().map((_, i) => `req_${i + 1}`));
  });

  it("result restore is not enumerable and bound to this result's placeholders", async () => {
    const { session } = setup({ names: [PERSON("Ana Silva"), PERSON("Rui Melo")] });
    const a = await session.protect("Ana Silva");
    await session.protect("Rui Melo");
    expect(Object.keys(a)).toEqual(["text", "placeholders", "detections", "usage", "requestIds", "modelMs"]);
    expect(a.restore("[PERSON_1] [PERSON_2]")).toBe("Ana Silva [PERSON_2]");
    expect(session.restore("[PERSON_1] [PERSON_2]")).toBe("Ana Silva Rui Melo");
  });
});

describe("overlapping detections", () => {
  // Ana Silva(0..9), Silva(4..9) nested, Silvana Lda(4..15), Lda paid(12..20), Rui Melo(26..34): the API writes one
  // token for the merged interval 0..20 and gives Silva, Silvana Lda and Lda paid no entry.
  const NAMES = [PERSON("Ana Silva"), ORG("Silvana Lda"), ORG("Lda paid"), PERSON("Silva"), PERSON("Rui Melo")];
  const TEXT = "Ana Silvana Lda paid. Bye Rui Melo.";

  it("(a) one part with overlapping and nested detections: the API's text with its labels replaced", async () => {
    const { session, client } = setup({ names: NAMES });
    const own = await client.protect(TEXT);
    expect(own.text).toBe("[PERSON_1]. Bye [PERSON_2].");
    expect((await session.protect("Rui Melo")).text).toBe("[PERSON_1]");
    const r = await session.protect(TEXT);
    expect(r.text).toBe("[PERSON_2]. Bye [PERSON_1]."); // the API's own text, relabelled, not redrawn
    expect(r.placeholders.map((p) => [p.placeholder, p.text])).toEqual([
      ["[PERSON_2]", "Ana Silva"],
      ["[PERSON_1]", "Rui Melo"],
    ]);
  });

  it("(b)(d) entry-less detections are kept, take the covering interval's session label and add no entry", async () => {
    const { session, client } = setup({ names: NAMES });
    expect((await client.protect(TEXT)).text).toBe("[PERSON_1]. Bye [PERSON_2].");
    expect((await session.protect("We said Lda paid.")).text).toBe("We said [ORG_1].");
    const before = session.placeholders.map((p) => p.placeholder);
    const r = await session.protect(TEXT);
    expect(r.text).toBe("[PERSON_1]. Bye [PERSON_2].");
    // Silva, Silvana Lda and Lda paid have no part entry: each takes the label of the merged 0..20 interval,
    // never the API's part-local id (Greg, thread 8173, option A), even "Lda paid", which is [ORG_1] elsewhere.
    expect(r.detections.map((d) => [d.text, d.entityId])).toEqual([
      ["Ana Silva", "[PERSON_1]"],
      ["Silva", "[PERSON_1]"],
      ["Silvana Lda", "[PERSON_1]"],
      ["Lda paid", "[PERSON_1]"],
      ["Rui Melo", "[PERSON_2]"],
    ]);
    for (const d of r.detections) expect(TEXT.slice(d.start, d.end)).toBe(d.text);
    const map = new Set(session.placeholders.map((p) => p.placeholder));
    for (const d of r.detections) expect(map.has(d.entityId)).toBe(true);
    // No entry for the entry-less ones: only Ana Silva and Rui Melo were added.
    expect(session.placeholders.map((p) => p.text)).toEqual(["Lda paid", "Ana Silva", "Rui Melo"]);
    expect(session.placeholders.map((p) => p.placeholder)).toEqual([...before, "[PERSON_1]", "[PERSON_2]"]);
  });

  describe("(c) the cut between parts", () => {
    const text = words(3000);
    const [p1, p2] = splitText(text, 1000);

    it("is the smallest offset in the overlap that no detection strictly contains; each piece is its own part's", async () => {
      // A name that part 1 sees whole and that crosses the start of part 2; part 2 sees only its tail.
      const s = wordStartFrom(text, p2!.cpStart - 20);
      const nameStart = s < p2!.cpStart ? s : wordStartFrom(text, p2!.cpStart - 40);
      expect(nameStart).toBeLessThan(p2!.cpStart);
      const cut = p2!.cpStart + 10;
      const name = text.slice(nameStart, cut);
      const tail = text.slice(p2!.cpStart, cut);
      const { session, texts } = setup({ names: [PERSON(name), PERSON(tail)] }, { maxChars: 1000 });
      const r = await session.protect(text);
      expect(texts().length).toBeGreaterThanOrEqual(3);
      // piece 1 ends at the cut (the name's end): the name once, whole; part 2's tail before the cut is not used
      expect(r.detections.filter((d) => d.text === name).map((d) => [d.codePointStart, d.codePointEnd])).toEqual([
        [nameStart, cut],
      ]);
      const tails = r.detections.filter((d) => d.text === tail);
      expect(tails).toHaveLength(1); // part 1's nested one, kept, entry-less
      expect(tails[0]!.entityId).toBe("[PERSON_1]"); // the covering interval's session label (thread 8173, option A)
      expect(session.placeholders.map((p) => p.text)).toEqual([name]); // part 2's tail token was dropped: no entry
      expect(r.text).toBe(`${text.slice(0, nameStart)}[PERSON_1]${text.slice(cut)}`);
      const keys = r.detections.map((d) => `${d.codePointStart}:${d.codePointEnd}`);
      expect(new Set(keys).size).toBe(keys.length);
      expect(session.restore(r.text)).toBe(text);
    });

    it("a span found in both parts is kept once (part 2's, as the cut is the overlap's start)", async () => {
      const at = wordStartFrom(text, p2!.cpStart + 20);
      const name = text.slice(at, wordStartFrom(text, at + 1) - 1);
      expect(at + cp(name)).toBeLessThan(p1!.cpEnd);
      const { session } = setup({ names: [ORG(name)] }, { maxChars: 1000 });
      const r = await session.protect(text);
      expect(r.detections.map((d) => [d.codePointStart, d.entityId])).toEqual([[at, "[ORG_1]"]]);
      expect(r.text).toBe(`${text.slice(0, at)}[ORG_1]${text.slice(at + cp(name))}`);
    });

    it("a detection over the whole overlap throws the fixed error, map unchanged", async () => {
      const a = text.slice(wordStartFrom(text, p2!.cpStart - 20), p1!.cpEnd); // part 1 only
      const b = text.slice(p2!.cpStart + 10, p1!.cpEnd + 5); // part 2 only, over part 1's end
      const { session, texts } = setup({ names: [ORG(a), ORG(b)] }, { maxChars: 1000 });
      const err = await expectSdkError(session.protect(text), OpamiProtectError, [a, b]);
      expect(err.message).toBe(NO_BORDER_MESSAGE);
      expect(err.mayHaveRun).toBe(true);
      expect(texts()).toHaveLength(splitText(text, 1000).length); // the cut is checked once every part succeeded
      expect(session.placeholders).toEqual([]);
    });
  });

  describe("(e) the guard", () => {
    type Edit = (n: number, body: import("./helpers/session-api.js").ApiBody) => void;
    const cases: Array<[string, Edit]> = [
      ["a token that is not an entry", (_n, b) => { b.placeholders = []; }],
      ["a changed placeholderText", (_n, b) => { b.placeholder_text += "!"; }],
      ["a wrong token count", (_n, b) => { b.placeholder_text = b.placeholder_text.replace("[PERSON_1]", "[PERSON_1][PERSON_1]"); }],
      ["a detection with no token", (_n, b) => { b.placeholder_text = b.placeholder_text.replace("[PERSON_1]", "Ana Silva"); }],
    ];
    it.each(cases)("%s → the fixed OpamiProtectError, map unchanged", async (_name, edit) => {
      const { session } = setup({ names: [PERSON("Ana Silva")], edit });
      const err = await expectSdkError(session.protect("Hello Ana Silva"), OpamiProtectError, ["Ana Silva"]);
      expect(err.message).toBe(GUARD_MESSAGE);
      expect(err.mayHaveRun).toBe(true);
      expect(session.placeholders).toEqual([]);
    });

    it("an entry used by no token is not an error and adds no session entry", async () => {
      const { session } = setup({
        names: [PERSON("Ana Silva")],
        edit: (_n, b) => {
          b.placeholders.push({ placeholder: "[PERSON_9]", entity_id: "ghost", type: "person.name", text: "Ghost" });
        },
      });
      const r = await session.protect("Hello Ana Silva");
      expect(r.text).toBe("Hello [PERSON_1]");
      expect(session.placeholders.map((p) => p.text)).toEqual(["Ana Silva"]);
    });

    it("a mismatch in part 2 throws after both requests; the map is unchanged", async () => {
      const text = `Ana Silva ${filler(1500)} Ana Silva`;
      const { session, texts } = setup(
        { names: [PERSON("Ana Silva")], edit: (n, b) => { if (n === 2) b.placeholder_text += "x"; } },
        { maxChars: 1000 },
      );
      const err = await expectSdkError(session.protect(text), OpamiProtectError, ["Ana Silva"]);
      expect(err.message).toBe(GUARD_MESSAGE);
      expect(texts()).toHaveLength(2);
      expect(session.placeholders).toEqual([]);
    });
  });
});

describe("413 and part errors", () => {
  it("(g) a 413 halves maxChars, re-splits the rest, keeps the lower value; requestIds and usage skip the 413", async () => {
    const text = `Ana Silva ${filler(4500)} Ana Silva`;
    const { session, api, keys } = setup(
      { names: [PERSON("Ana Silva")], override: (n) => (n === 2 ? errorResponse(413, "text_too_long") : undefined) },
      { maxChars: 2000 },
    );
    const r = await session.protect(text, { idempotencyKey: "doc" });
    expect(session.toJSON().maxChars).toBe(1000);
    const bodies = api.requests.map((q) => (JSON.parse(q.bodyText) as { text: string }).text);
    expect(cp(bodies[0]!)).toBeGreaterThan(1000); // sent at 2000
    for (const b of bodies.slice(2)) expect(cp(b)).toBeLessThanOrEqual(1000); // the rest at 1000
    expect(r.requestIds).not.toContain("req_2");
    expect(r.requestIds).toEqual(bodies.map((_, i) => `req_${i + 1}`).filter((id) => id !== "req_2"));
    const billed = bodies.filter((_, i) => i !== 1).reduce((s, b) => s + cp(b), 0);
    expect(r.usage.characters).toBe(billed);
    expect(keys()).toEqual(bodies.map((_, i) => `doc:${i + 1}`)); // the re-sent part takes the next number
    expect(r.text.split("[PERSON_1]")).toHaveLength(3);
    expect(session.restore(r.text)).toBe(text);
    // the lower value stays for later calls
    const next = await session.protect(filler(1500));
    expect(next.requestIds).toHaveLength(2);
  });

  it("a 413 at maxChars 1,000 is rethrown", async () => {
    const { session } = setup({ names: [], maxChars: 500 }, { maxChars: 1000 });
    await expectSdkError(session.protect(filler(800)), TextTooLongError);
    expect(session.toJSON().maxChars).toBe(1000);
  });

  it("(h) RequestTooLargeError from a part is rethrown unchanged, map and maxChars unchanged", async () => {
    const { session } = setup(
      { names: [PERSON("Ana Silva")], override: (n) => (n === 2 ? errorResponse(413, "request_too_large") : undefined) },
      { maxChars: 2000 },
    );
    await session.protect("Ana Silva");
    const before = session.toJSON();
    await expectSdkError(session.protect(`Rui ${filler(4000)}`), RequestTooLargeError);
    expect(session.toJSON()).toEqual(before);
  });

  it("a failed part leaves the map unchanged; the next call is not blocked", async () => {
    const { session } = setup(
      { names: [PERSON("Ana Silva"), PERSON("Rui Melo")], override: (n) => (n === 3 ? errorResponse(400, "invalid_request") : undefined) },
      { maxChars: 1000 },
    );
    await session.protect("Ana Silva"); // request 1
    await expectSdkError(session.protect(`Rui Melo ${filler(1500)}`), OpamiProtectError); // 2 ok, 3 fails
    expect(session.placeholders.map((p) => p.text)).toEqual(["Ana Silva"]);
    expect((await session.protect("Rui Melo")).text).toBe("[PERSON_2]");
  });

  it("calls on one session run in call order: the second call sends nothing until the first is done", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { session, texts } = setup({
      names: [PERSON("Ana Silva"), PERSON("Rui Melo")],
      delay: (n) => (n === 1 ? gate : undefined),
    });
    const first = session.protect("Rui Melo");
    const second = session.protect("Ana Silva");
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 10));
    expect(texts()).toEqual(["Rui Melo"]);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(texts()).toEqual(["Rui Melo", "Ana Silva"]);
    expect(a.text).toBe("[PERSON_1]");
    expect(b.text).toBe("[PERSON_2]");
  });

  it("an abort between parts rejects with signal.reason and sends no further part", async () => {
    const controller = new AbortController();
    const reason = new Error("stop");
    const { session, api } = setup(
      {
        names: [],
        override: (n) => {
          if (n === 1) controller.abort(reason);
          return undefined;
        },
      },
      { maxChars: 1000 },
    );
    // the abort lands while request 1 is answered: request 1's own response may or may not be used, but no part 2
    expect(await expectSdkError(session.protect(filler(2500), { signal: controller.signal }), Error)).toBe(reason);
    expect(api.requests).toHaveLength(1);
    expect(session.placeholders).toEqual([]);
  });

  it("non-string text: the same OpamiProtectError as protect(), before any request", async () => {
    const { session, api } = setup({ names: [] });
    await expectSdkError(session.protect(42 as unknown as string), OpamiProtectError);
    expect(api.requests).toHaveLength(0);
  });
});

describe("abort while waiting for earlier calls (R-48)", () => {
  /** A session whose request 1 waits until `release()`; A is a 3-part text with one name. */
  function slowA() {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fake = setup(
      { names: [PERSON("Ana Silva"), PERSON("Rui Melo")], delay: (n) => (n === 1 ? gate : undefined) },
      { maxChars: 1000 },
    );
    const aText = `Ana Silva ${filler(2500)}`;
    return { ...fake, release, aText };
  }

  async function settle() {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 10));
  }

  /** Records every abort listener added to and removed from `signal`. */
  function listenerSpies(signal: AbortSignal) {
    const add = vi.spyOn(signal, "addEventListener");
    const remove = vi.spyOn(signal, "removeEventListener");
    return {
      add,
      remove,
      /** Abort listeners added and not removed since the spies were set. */
      open: () => {
        const removed = remove.mock.calls.filter((c) => c[0] === "abort").map((c) => c[1]);
        return add.mock.calls.filter((c) => c[0] === "abort" && !removed.includes(c[1])).length;
      },
    };
  }

  it("an already-aborted signal rejects with the same reason, sends nothing and leaves the map unchanged", async () => {
    const { session, api } = setup({ names: [PERSON("Ana Silva"), PERSON("Rui Melo")] });
    await session.protect("Ana Silva");
    const controller = new AbortController();
    const reason = new Error("stop");
    controller.abort(reason);
    const spies = listenerSpies(controller.signal);
    expect(await expectSdkError(session.protect("Ana Silva and Rui Melo", { signal: controller.signal }), Error)).toBe(reason);
    expect(api.requests).toHaveLength(1);
    expect(session.placeholders.map((p) => p.text)).toEqual(["Ana Silva"]);
    expect(spies.add).not.toHaveBeenCalled();
    // the queue was not touched: the next call runs normally
    expect((await session.protect("Rui Melo")).text).toBe("[PERSON_2]");
  });

  it("invalid input keeps priority over an already-aborted signal", async () => {
    const { session, api } = setup({ names: [] });
    const controller = new AbortController();
    controller.abort(new Error("stop"));
    await expectSdkError(session.protect(42 as unknown as string, { signal: controller.signal }), OpamiProtectError);
    await expectSdkError(session.protect("x", { signal: controller.signal, idempotencyKey: "" }), RangeError);
    expect(api.requests).toHaveLength(0);
  });

  it("B, aborted while A runs, rejects at once with the reason; A completes and the map holds only A's entries", async () => {
    const { session, api, texts, release, aText } = slowA();
    let aSettled = false;
    const a = session.protect(aText);
    void a.then(
      () => (aSettled = true),
      () => (aSettled = true),
    );
    const controller = new AbortController();
    const reason = new Error("stop");
    const b = session.protect("Rui Melo", { signal: controller.signal });
    await settle();
    expect(api.requests).toHaveLength(1); // A's part 1, held
    controller.abort(reason);
    expect(await expectSdkError(b, Error)).toBe(reason);
    expect(aSettled).toBe(false);
    expect(api.requests).toHaveLength(1);
    release();
    const resultA = await a;
    expect(texts().length).toBe(3);
    expect(texts().some((t) => t.includes("Rui Melo"))).toBe(false);
    expect(resultA.placeholders.map((p) => p.text)).toEqual(["Ana Silva"]);
    expect(session.placeholders.map((p) => p.text)).toEqual(["Ana Silva"]);
  });

  it("C, started after the aborted B, runs after A's last request and continues A's map", async () => {
    const { session, texts, release, aText } = slowA();
    const a = session.protect(aText);
    const controller = new AbortController();
    const reason = new Error("stop");
    const b = session.protect("Rui Melo", { signal: controller.signal });
    const c = session.protect("Rui Melo met Ana Silva");
    await settle();
    controller.abort(reason);
    expect(await expectSdkError(b, Error)).toBe(reason);
    await settle();
    expect(texts()).toHaveLength(1); // C waits for A, even though B gave up
    release();
    const [resultA, resultC] = await Promise.all([a, c]);
    const sent = texts();
    expect(sent).toHaveLength(4);
    expect(sent.slice(0, 3).join("")).toContain("Ana Silva");
    expect(sent[3]).toBe("Rui Melo met Ana Silva");
    expect(resultA.text.startsWith("[PERSON_1] ")).toBe(true);
    expect(resultC.text).toBe("[PERSON_2] met [PERSON_1]");
    expect(session.placeholders.map((p) => p.text)).toEqual(["Ana Silva", "Rui Melo"]);
  });

  it("the abort listener is removed when the wait ends by abort", async () => {
    const { session, release, aText } = slowA();
    const a = session.protect(aText);
    const controller = new AbortController();
    const spies = listenerSpies(controller.signal);
    const b = session.protect("Rui Melo", { signal: controller.signal });
    await settle();
    expect(spies.open()).toBe(1); // the session's wait
    controller.abort(new Error("stop"));
    expect((await expectSdkError(b, Error)).message).toBe("stop");
    expect(spies.open()).toBe(0);
    release();
    await a;
    expect(spies.open()).toBe(0);
  });

  it("the abort listener is removed when the turn arrives; a long-lived signal collects no listeners", async () => {
    const { session, release, aText } = slowA();
    const controller = new AbortController();
    const spies = listenerSpies(controller.signal);
    const a = session.protect(aText);
    const waiting = [1, 2, 3].map(() => session.protect("Rui Melo", { signal: controller.signal }));
    await settle();
    expect(spies.open()).toBe(3);
    release();
    await a;
    const results = await Promise.all(waiting);
    expect(results.map((r) => r.text)).toEqual(["[PERSON_2]", "[PERSON_2]", "[PERSON_2]"]);
    expect(spies.add.mock.calls.filter((c) => c[0] === "abort").length).toBeGreaterThanOrEqual(3);
    expect(spies.open()).toBe(0);
    expect(controller.signal.aborted).toBe(false);
  });

  it("a non-AbortSignal signal value is ignored while waiting, as before", async () => {
    const { session, release, aText } = slowA();
    const fakeSignal = { aborted: true, reason: new Error("not a signal") };
    const a = session.protect(aText);
    const b = session.protect("Rui Melo", { signal: fakeSignal } as unknown as ProtectOptions);
    let bSettled = false;
    void b.then(
      () => (bSettled = true),
      () => (bSettled = true),
    );
    await settle();
    expect(bSettled).toBe(false); // still waits for A: the session does not treat it as aborted
    release();
    await a;
    await b.catch(() => undefined); // leak-scan: only waits for B to settle; what the client does with a non-signal is not this test's subject
    expect(bSettled).toBe(true);
  });

  it.each([
    ["the caller's reason", () => new Error("stop")],
    ["the default AbortError", () => undefined],
  ])("leak row: B's rejection (%s) carries no customer text", async (_name, makeReason) => {
    const secrets = ["SECRET-TEXT", "SECRET-SEED"];
    const { session, release, aText } = slowA();
    const a = session.protect(aText);
    const controller = new AbortController();
    const options = { signal: controller.signal, seed: "SECRET-SEED" } as unknown as ProtectOptions;
    const b = session.protect("SECRET-TEXT", options);
    await settle();
    const reason = makeReason();
    controller.abort(reason);
    const err = await expectSdkError(b, Error, secrets);
    expect(err).toBe(controller.signal.reason);
    const c = new AbortController();
    c.abort(makeReason());
    expect(await expectSdkError(session.protect("SECRET-TEXT", { ...options, signal: c.signal }), Error, secrets)).toBe(c.signal.reason);
    release();
    await a;
  });
});

describe("idempotencyKey", () => {
  it("(i) a 3-part call sends <key>:1..3; a one-part text sends <key>:1; no key → one UUID4 per part", async () => {
    const { session, keys, api } = setup({ names: [] }, { maxChars: 1000 });
    const text = filler(2400);
    expect(splitText(text, 1000)).toHaveLength(3);
    await session.protect(text, { idempotencyKey: "order-7" });
    expect(keys()).toEqual(["order-7:1", "order-7:2", "order-7:3"]);
    await session.protect("short", { idempotencyKey: "order-8" });
    expect(keys().at(-1)).toBe("order-8:1");
    api.requests.length = 0;
    await session.protect(text);
    const k = keys();
    expect(k).toHaveLength(3);
    for (const key of k) expect(key).toMatch(UUID4_RE);
    expect(new Set(k).size).toBe(3);
  });

  it("(i) a retried request resends its own key", async () => {
    const fake = fakeApi({
      names: [],
      override: (n) =>
        n === 2
          ? new Response(JSON.stringify({ error: { code: "service_unavailable", message: "x" } }), {
              status: 503,
              headers: { "content-type": "application/json", "retry-after": "0" },
            })
          : undefined,
    });
    const session = clientWith(fake.api).session({ maxChars: 1000 });
    await session.protect(filler(1500), { idempotencyKey: "k" });
    expect(fake.keys()).toEqual(["k:1", "k:2", "k:2"]);
  });

  it("(j) a 240-character key is accepted; 241, 255 and \"\" throw the fixed RangeError with no request", async () => {
    const { session, keys, api } = setup({ names: [PERSON("Ana Silva")] }, { maxChars: 1000 });
    const k240 = "k".repeat(240);
    await session.protect(`Ana Silva ${filler(1500)}`, { idempotencyKey: k240 });
    expect(keys()).toEqual([`${k240}:1`, `${k240}:2`]);
    const before = session.toJSON();
    const sent = api.requests.length;
    for (const bad of ["x".repeat(241), "y".repeat(255), ""]) {
      const err = await expectSdkError(session.protect("Ana Silva", { idempotencyKey: bad }), RangeError, bad === "" ? [] : [bad]);
      expect(err.message).toBe(KEY_LENGTH_MESSAGE);
    }
    expect(api.requests).toHaveLength(sent);
    expect(session.toJSON()).toEqual(before);
  });

  it("(k) a re-run with the same key fails at <key>:1 with IdempotencyKeyReusedError; a new key succeeds and bills part 1 again", async () => {
    let failPart2 = true;
    const fake = fakeApi({
      names: [PERSON("Ana Silva")],
      idempotency: true,
      override: (n, r) =>
        failPart2 && r.headers.get("idempotency-key") === "run:2" ? errorResponse(400, "invalid_request") : undefined,
    });
    const session = clientWith(fake.api).session({ maxChars: 1000 });
    const text = `Ana Silva ${filler(1500)}`;
    await expectSdkError(session.protect(text, { idempotencyKey: "run" }), OpamiProtectError);
    expect(session.placeholders).toEqual([]);
    failPart2 = false;
    const sent = fake.api.requests.length;
    await expectSdkError(session.protect(text, { idempotencyKey: "run" }), IdempotencyKeyReusedError);
    expect(fake.keys().slice(sent)).toEqual(["run:1"]);
    expect(session.placeholders).toEqual([]);
    const ok = await session.protect(text, { idempotencyKey: "run-2" });
    expect(fake.keys().slice(sent + 1)).toEqual(["run-2:1", "run-2:2"]);
    expect(ok.usage.characters).toBe(fake.texts().slice(sent + 1).reduce((s, t) => s + cp(t), 0));
    expect(session.placeholders.map((p) => p.text)).toEqual(["Ana Silva"]);
  });
});

describe("blank parts", () => {
  it("(l) a long whitespace run between two names: no blank request, no gap in the keys, exact restore", async () => {
    const gap = " \n".repeat(25_000);
    const text = `Ana Silva ${gap} Ana Silva`;
    const { session, texts, keys } = setup({ names: [PERSON("Ana Silva")] });
    const r = await session.protect(text, { idempotencyKey: "doc" });
    for (const t of texts()) expect(/^\p{White_Space}*$/u.test(t)).toBe(false);
    expect(keys()).toEqual(["doc:1", "doc:2"]);
    expect(r.requestIds).toEqual(["req_1", "req_2"]);
    expect(r.usage.characters).toBe(texts().reduce((s, t) => s + cp(t), 0));
    expect(r.placeholders).toHaveLength(1);
    expect(r.text).toBe(`[PERSON_1] ${gap} [PERSON_1]`);
    expect(session.restore(r.text)).toBe(text);
  });

  it("(m) a part of U+FEFF is sent; a part of U+0085 and U+3000 is not", async () => {
    const a = setup({ names: [PERSON("Ana Silva")] }, { maxChars: 1000 });
    const feff = `Ana Silva ${"\uFEFF".repeat(3000)} Ana Silva`;
    await a.session.protect(feff);
    expect(a.texts().some((t) => /^\uFEFF+$/u.test(t))).toBe(true);
    const b = setup({ names: [PERSON("Ana Silva")] }, { maxChars: 1000 });
    const ws = `Ana Silva ${"\u0085\u3000".repeat(1500)} Ana Silva`;
    const r = await b.session.protect(ws);
    expect(b.texts()).toHaveLength(2);
    expect(b.session.restore(r.text)).toBe(ws);
  });

  it("(n) a one-part blank text and a multi-part all-whitespace text each send one request and reject with InvalidTextError", async () => {
    const { session, texts } = setup({ names: [] }, { maxChars: 1000 });
    await expectSdkError(session.protect("   "), InvalidTextError);
    expect(texts()).toEqual(["   "]);
    await expectSdkError(session.protect(" ".repeat(5000)), InvalidTextError);
    expect(texts()).toHaveLength(2);
    expect(cp(texts()[1]!)).toBeLessThanOrEqual(1000);
    expect(session.placeholders).toEqual([]);
  });
});

describe("storing and loading", () => {
  it("toJSON → JSON → fromJSON keeps numbering and linking", async () => {
    const fake = fakeApi({ names: [PERSON("Ana Silva"), PERSON("Rui Melo"), ORG("Opami Lda")] });
    const client = clientWith(fake.api);
    const s1 = client.session({ maxChars: 5000 });
    await s1.protect("Ana Silva works at Opami Lda.");
    const data = JSON.parse(JSON.stringify(s1)) as SessionData;
    expect(data).toEqual(s1.toJSON());
    expect(data.version).toBe(1);
    expect(data.maxChars).toBe(5000);
    const s2 = Session.fromJSON(client, data);
    const r = await s2.protect("Rui Melo and Ana Silva.");
    expect(r.text).toBe("[PERSON_2] and [PERSON_1].");
    expect(s2.placeholders.map((p) => p.placeholder)).toEqual(["[PERSON_1]", "[ORG_1]", "[PERSON_2]"]);
    expect(s1.placeholders).toHaveLength(2); // independent
  });

  it("fromJSON refuses bad data with a TypeError naming only the field or index", async () => {
    const client = new OpamiProtect({ apiKey: "opk_x", fetch: async () => new Response("") });
    const entry = (placeholder: string, text: string) => ({ placeholder, entityId: placeholder, type: "t", text });
    const bad: Array<[unknown, string]> = [
      [null, "session: data must be an object"],
      [{ version: 2, maxChars: 1000, placeholders: [] }, "session: version must be 1"],
      [{ version: 1, maxChars: 999, placeholders: [] }, MAX_CHARS_MESSAGE],
      [{ version: 1, maxChars: 1000, placeholders: {} }, "session: placeholders must be an array"],
      [{ version: 1, maxChars: 1000, placeholders: ["SECRET"] }, "session: placeholders[0] must be an object"],
      [{ version: 1, maxChars: 1000, placeholders: [{ placeholder: "[A_1]", type: "t" }] }, "session: placeholders[0] must have string placeholder, type and text"],
      [{ version: 1, maxChars: 1000, placeholders: [entry("SECRET_1", "Ana")] }, "session: placeholders[0].placeholder must be one [...] token"],
      [{ version: 1, maxChars: 1000, placeholders: [entry("[A_1]", "Ana"), entry("[A_1]", "Rui")] }, "session: placeholders[1] repeats a placeholder"],
      [{ version: 1, maxChars: 1000, placeholders: [entry("[A_1]", "Ana"), entry("[A_2]", "Ana")] }, "session: placeholders[1] repeats a text"],
    ];
    for (const [data, message] of bad) {
      expect((await expectSdkError(() => Session.fromJSON(client, data as SessionData), TypeError, ["Ana", "Rui"])).message).toBe(message);
    }
    await expectSdkError(() => Session.fromJSON({} as OpamiProtect, { version: 1, maxChars: 1000, placeholders: [] }), TypeError);
  });

  it("client.session() checks maxChars with the fixed RangeError", async () => {
    const client = new OpamiProtect({ apiKey: "opk_x", fetch: async () => new Response("") });
    for (const bad of [999, 1_000_001, 1500.5, "2000"]) {
      expect((await expectSdkError(() => client.session({ maxChars: bad as number }), RangeError)).message).toBe(MAX_CHARS_MESSAGE);
    }
    expect(client.session().toJSON()).toEqual({ version: 1, maxChars: 20_000, placeholders: [] });
    expect(client.session({ maxChars: 1000 }).toJSON().maxChars).toBe(1000);
  });

  it("new Session() is not public", async () => {
    const client = new OpamiProtect({ apiKey: "opk_x", fetch: async () => new Response("") });
    const Ctor = Session as unknown as new (...a: unknown[]) => Session;
    await expectSdkError(() => new Ctor(Symbol("OpamiProtectSession"), client, 1000), TypeError);
  });

  it("placeholders is a fresh copy", async () => {
    const { session } = setup({ names: [PERSON("Ana Silva")] });
    await session.protect("Ana Silva");
    const p = session.placeholders;
    p[0]!.text = "changed";
    p.push({ placeholder: "[X_1]", entityId: "[X_1]", type: "t", text: "x" });
    expect(session.placeholders).toEqual([
      { placeholder: "[PERSON_1]", entityId: "[PERSON_1]", type: "person.name", text: "Ana Silva" },
    ]);
  });

  it("util.inspect(session) and String(session) show no real value", async () => {
    const { session } = setup({ names: [PERSON("Ana Silva")] });
    await session.protect("Ana Silva");
    expect(inspect(session)).toBe("OpamiProtectSession { entries: 1 }");
    expect(inspect(session, { showHidden: true, depth: Infinity })).not.toContain("Ana");
    expect(String(session)).toBe("[object OpamiProtectSession]");
    expect(`${session}`).not.toContain("Ana");
  });
});
