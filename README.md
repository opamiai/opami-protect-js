# opami-protect

[![npm](https://img.shields.io/npm/v/opami-protect)](https://www.npmjs.com/package/opami-protect)

`opami-protect` is the JavaScript and TypeScript SDK for Opami Protect, an API that finds personal data (PII) in text, such as names, email addresses and phone numbers, and can swap it for placeholders that you put back later. One call to `client.detect()` tells you where each item is and what type it is, and it can also swap the items for fake data (in beta). Requests, results and errors are typed, temporary failures are retried, and there are no runtime dependencies. It is for server-side code only.

```sh
npm install opami-protect
```

> **Server only: your API key must stay on the server.** Create the client in server code: a Node service, a serverless or edge function, or a route handler or server action. Never put the key in a browser bundle or in a public env var such as `NEXT_PUBLIC_OPAMI_API_KEY` or `VITE_OPAMI_API_KEY`. Anyone who opens the page can read it.
>
> The client refuses to start in a browser, where `window` and `document` both exist. If you understand the risk, for example in an internal tool, pass `dangerouslyAllowBrowser: true`.
>
> DOM test environments such as jsdom and happy-dom also define `window` and `document`, so they trip this check. Run tests that create the client in the `node` environment (`environment: "node"` in Vitest, `testEnvironment: "node"` in Jest), or pass `dangerouslyAllowBrowser: true` in those tests.

## Quickstart

Create an API key in the [Opami Protect console](https://console.opami.ai) and set it as `OPAMI_API_KEY` in your server's environment. The client reads it from there.

```ts
import { OpamiProtect } from "opami-protect";

const client = new OpamiProtect(); // reads OPAMI_API_KEY

const result = await client.detect({
  model: "protect-v1",
  text: "Write to Zoë Müller at zoe@example.com.",
});

console.log(result.detections);
// [
//   { text: "Zoë Müller", type: "person.name.full", start: 9, end: 19, … },
//   { text: "zoe@example.com", type: "contact.email", start: 23, end: 38, … }
// ]
```

Each detection has the text found, its `type`, and its `start` and `end` in your text, so `text.slice(start, end)` gives back the detected text. An empty list means nothing was found. `model` defaults to `protect-v1`. The quickstart shows it because the API needs a model on every call, and the SDK always sends one.

## Output modes

`detect()` can return three kinds of result. Pick one with the `output` option.

| `output` | You get | Notes |
|---|---|---|
| `"detections"` (default) | `detections` | Where the personal details are and what type they are. |
| `"placeholders"` | `placeholderText`, `placeholders` | Each detail becomes a placeholder such as `[PERSON_1]`. `client.protect()` uses this mode. |
| `"replace"` | `replacedText`, `replacements` | **Beta.** Most details become realistic fake data of the same type; some are generalised or become a typed placeholder. **Billed at 2x.** |

> **Placeholders and replace are pseudonymisation, not anonymity.** Anything the model misses stays in the text, and the rest of the text can still identify a person. With replace, a missed detail sits among fake ones, which makes it harder to spot.

### Placeholders: protect and restore

Protect a text, send the safe version to an LLM, then put the real details back into the answer.

```ts
import { OpamiProtect } from "opami-protect";

const client = new OpamiProtect(); // reads OPAMI_API_KEY

const result = await client.protect("José Silva ligou. José volta amanhã.");
result.text; // "[PESSOA_1] ligou. [PESSOA_1] volta amanhã."
const answer = await yourLlm(result.text); // the LLM never sees the real name
result.restore(answer);
```

You can also call `client.detect()` with `output: "placeholders"`. Send `result.placeholderText` to your LLM, and put the real details back with `restore(answer, result.placeholders)`.

`restore(text, placeholders)` is a plain function. It needs no client, and it sends nothing over the network.

**Keep the result.** The API keeps nothing, and `protect()` keeps nothing. (Only an opt-in `Session`, below, keeps a map, in your own process.)

- To restore later, keep the result of `protect()`, or at least its `placeholders`.
- `placeholders` holds the real details, so store it as carefully as the original text.
- `JSON.stringify(result)` keeps the data but not `result.restore`. After you load stored data, call the standalone `restore(answer, saved.placeholders)`:

```ts
import { restore } from "opami-protect";

const saved = JSON.parse(stored);
restore(answer, saved.placeholders);
```

Rules:

- Every listed placeholder is replaced wherever it appears, as often as it appears.
- Matching is exact. `[PERSON_1]` is not `[person_1]`, and it is never part of `[PERSON_10]`.
- Placeholders that are not in the list stay as written.
- Restored text is not scanned again.

`restore` works with `output: "placeholders"` only. It does not apply to `output: "replace"`.

**Limit: first mention.** Each placeholder carries the text of the entity's first mention, so every mention comes back in that form. If the source said "José Silva" and later "José", both come back as "José Silva".

### Long texts and many documents

One API call takes up to 20,000 characters. Above that, the API answers `TextTooLongError` (413). A `Session` splits a longer text for you and keeps one placeholder map in your own process, so the same detail gets the same placeholder in every part and every document of the session.

`client.session()` splits longer texts at paragraph or sentence borders with a short overlap and sends each part. The overlap adds about 1% to the characters billed.

```ts
import { OpamiProtect } from "opami-protect";

const client = new OpamiProtect(); // reads OPAMI_API_KEY
const session = client.session(); // no request

const longContract = "…"; // more than 20,000 characters
const followUpEmail = "Hi José Silva, please check the contract.";

const a = await session.protect(longContract); // split into parts when it is long
const b = await session.protect(followUpEmail); // "José Silva" keeps the label it got in the contract

// Send only the protected text to your LLM.
const llmText = `${a.text}\n\n${b.text}`;
const answer: string = llmText; // replace with your own LLM call

console.log(session.restore(answer)); // puts the real details back, with the merged map
```

- **Splitting.** A text longer than `maxChars` (default 20,000 Unicode code points, the API's limit; `client.session({ maxChars })`, 1,000 to 1,000,000) is split at a paragraph, else a sentence, else a space. Parts overlap by 100 to 200 characters, so a name on a border is found whole. The session cuts each overlap where no detection is split and uses each part's own placeholder text up to the cut, so nothing in the overlap is counted twice. The overlap is billed (about 1% of a long text). A text under the limit is sent as one request. Parts that are only whitespace are not sent. If the API still answers 413 `text_too_long`, the session halves `maxChars` (not below 1,000), splits the rest again and keeps the lower value.
- **Linking is by exact spelling.** A value the session has seen keeps its label; a new value gets the next free number. "Ana Silva" in one part and "Dr. Silva" in another can stay two labels. Different texts never share a label, so restoring never puts the wrong name back.
- **Results.** `text` is the whole document with session placeholders; `detections` have offsets into the original document and the session label as `entityId`; `usage` is summed over the parts; `requestIds` has one id per part that succeeded.
- **The map never leaves your process.** Each part is an ordinary `detect` request with output `"placeholders"`; no request carries the map, an earlier label or a session field.
- **One session per document set and per end customer.** Never share a session across tenants: restoring with a shared map could put one tenant's people into another's answer.
- **Errors.** If a part fails, the call throws its error unchanged and the session is unchanged (the map is not changed); the earlier parts of that call were billed. An abort stops the call before the next part. An abort while the call is still waiting for earlier calls on the session rejects it at once, without a request; later calls still run in call order. Calls on one session run one after another, in call order.
- **`idempotencyKey`** is a prefix: each request of the call sends `<key>:1`, `<key>:2` and so on, so the key must be 1 to 240 characters. Without a key, each part gets its own random key. The key protects the retries of one request, not a re-run of the whole call: on the cloud API, re-running a call with the same key fails at part 1 with `IdempotencyKeyReusedError`. Re-run with a new key; the parts that succeeded before are billed again. (On-premise has no `idempotency_key_reused`.)
- **Storing.** `session.toJSON()` (and so `JSON.stringify(session)`) holds the real details: store it as carefully as the original text. The API keeps nothing: if you lose the session, you cannot restore. `Session.fromJSON(client, data)` continues the numbering and linking. `console.log(session)` shows only the number of entries.

```ts
import { Session } from "opami-protect";

await saveSomewhereSafe(JSON.stringify(session));
const again = Session.fromJSON(client, JSON.parse(await loadIt()));
```

### Keep the same labels across a conversation

Without a table, placeholder numbers restart in every call: `[PERSON_1]` in one call is not `[PERSON_1]` in the next. A conversation keeps a label table, sends it with each text and keeps the updated one, so the same person keeps the same placeholder.

```ts
const client = new OpamiProtect(); // reads OPAMI_API_KEY
const conv = client.conversation(); // or client.conversation(savedLabels) to continue one

const a = await conv.protect("Marta Silva asked for a refund."); // a.text: "[PERSON_1] asked for a refund."
const b = await conv.protect("Marta called again. Rui Costa answered.");
// b.text: "[PERSON_1] called again. [PERSON_2] answered."

const answer = await yourLlm(`${a.text}\n${b.text}`); // the LLM never sees the real names
console.log(conv.restore(answer)); // "[PERSON_1]" becomes "Marta Silva", "[PERSON_2]" becomes "Rui Costa"
await save(JSON.stringify(conv.labels)); // plain JSON; load it later with client.conversation(JSON.parse(saved))
```

- **Calls run in order.** Each call needs the table the one before returned, so calls on one conversation wait for each other, even when you start them together.
- **Restore.** Each placeholder becomes the text of its first entry in the table. A placeholder that is not in the table stays as written. `restore(answer, labels)` does the same without a conversation.
- **Long texts.** A text over `maxChars` code points (default 20,000; `client.conversation(labels, { maxChars })`) is split at a paragraph, else a sentence, else a line, else a space, with no overlap, and the table passes from part to part. If a part fails, the table is unchanged.
- **The table holds the real details.** Store `conv.labels` as carefully as the original text. The API stores nothing. Use one conversation per end customer, and never share a table across customers.
- **No idempotency key.** The API refuses a table together with an `Idempotency-Key`, so conversation calls send none and `conv.protect()` takes no `idempotencyKey`. A 429 is still retried, with Retry-After, and so is a connection that failed before the request was sent. A 408 or 503 is not: without a key, a replay of a call that may have run could be charged twice, so the error is thrown at once.
- **The lower-level option.** `client.detect({ text, output: "placeholders", labels })` and `client.protect(text, { labels })` take a table (`{}` starts one) and return the updated one in `labels`. `labels` works only with output `"placeholders"`; with another output, or together with `idempotencyKey`, the SDK throws `OpamiProtectError` before any request. Limits: 5,000 entries, entry text 1 to 1,000 bytes, 256 KiB in all. The table is not billed. Cloud API only; on-premise has `session()`.

### Replace (beta)

- Most details become realistic fake data of the same type, and the same person gets the same fake everywhere in one call. Sensitive categories, such as health, religion and criminal records, are generalised, not faked. Types without a realistic generator get a typed placeholder such as `[LEGAL_COURT_1]`, and untyped pieces become `[REDACTED]`.
- `output: "replace"` is in **beta** and is **billed at 2x**: the same text costs twice as much as with `"detections"` or `"placeholders"`. The characters count once toward your monthly volume.
- `seed` (the same seed, text and detections give the same fakes) and `locale` work only with `"replace"`. The API rejects them with any other output.
- `restore()` is for placeholders only: it works on the result of `protect()` or `output: "placeholders"`. The SDK cannot undo replace. That includes the `[LEGAL_COURT_1]` and `[REDACTED]` tokens in replace output: they look like placeholders, but there is no list to restore them from.

```ts
const res = await client.detect({
  model: "protect-v1",
  text: "Write to Zoë Müller at zoe@example.com.",
  output: "replace",
  seed: "order-4711",
});
res.replacedText; // the same text with a fake name and a fake email address
```

## Offsets

The API counts positions in code points. JavaScript strings count in UTF-16 units, and an emoji is one code point but two units. The SDK converts the offsets, so `text.slice(start, end)` returns the detected text, even with emoji and accents. The raw API values stay available as `codePointStart` and `codePointEnd`.

```ts
const text = "👋🏽 Olá José, mail jose@exemplo.pt";
const result = await client.detect({ model: "protect-v1", text });

const name = result.detections.find((d) => d.text === "José");
// name.start === 9, name.end === 13
// name.codePointStart === 7, name.codePointEnd === 11
text.slice(name.start, name.end); // "José"
```

The numbers differ because the two emoji before `José` (the wave and the skin tone) are two code points but four UTF-16 units.

## Confidence and model time

Each detection has a `score`, the model's confidence from 0 to 1, and each result has `modelMs`, the time the model itself took in whole milliseconds.

```ts
const result = await client.detect({ model: "protect-v1", text: "Write to Zoë Müller." });
for (const d of result.detections) console.log(d.type, d.score); // person.name.full 0.9731
console.log(result.modelMs); // 12
```

- `score` is not calibrated: 0.95 does not mean right 95% of the time, so choose a cut-off from your own data. It is exactly 1 where the model gives no score (checksum-validated values such as an IBAN, rule matches, untyped spans) and when the API is older than the score.
- `modelMs` leaves out the queue, billing and network, so the time you measure is longer. Session and conversation results sum it over the parts sent. It is `null` if the API did not send it.

## Errors and retries

Every error the SDK throws extends `OpamiProtectError`. Errors never contain your text or your key.

- **API errors.** There is one `APIError` subclass for each API error code, such as `RateLimitedError`, `TextTooLongError` and `UnauthorizedError`. Each has `status`, `code`, `message` and `requestId`, and `retryAfter` (seconds, or `null`). A code the SDK does not know becomes a plain `APIError`.
- **`APIConnectionError`** means the request failed on the network.
- **`APITimeoutError`** means the call took longer than `timeout`. The default is 65 seconds.

```ts
import { OpamiProtect, APIError, APIConnectionError, APITimeoutError, RateLimitedError } from "opami-protect";

const client = new OpamiProtect();

try {
  await client.detect({ model: "protect-v1", text: "Write to Zoë Müller." });
} catch (err) {
  if (err instanceof RateLimitedError) {
    console.log("Too many requests, retry after", err.retryAfter, "seconds");
  } else if (err instanceof APIError) {
    console.log(err.status, err.code, err.message, err.requestId);
  } else if (err instanceof APITimeoutError || err instanceof APIConnectionError) {
    console.log("Network problem:", err.message);
  } else {
    throw err;
  }
}
```

### Retries

The SDK retries only these failures:

- `429` `rate_limited`
- `429` `model_busy`
- `503` `service_unavailable`
- `503` `access_check_unavailable`
- `408` `request_timeout`
- a connection that never opened (for example a DNS failure)

Everything else is not retried and is thrown at once.

- `maxRetries` is 2 by default, so a call makes up to 3 attempts. `maxRetries: 0` turns retries off.
- If the API sends `Retry-After`, the SDK waits that long, up to 60 seconds. A longer wait is not taken: the error is thrown at once, with `retryAfter` set.
- Without `Retry-After`, the SDK waits about 0.5 s, 1 s, 2 s and so on, with some random jitter, and never more than 8 s.

### Idempotency

Each call sends one `Idempotency-Key`. Every retry of that call sends the same key. You can pass your own with `idempotencyKey`. A call that sends a label table (`labels`) sends no key, because the API refuses both together; it retries only a 429 and a connection that failed before the request was sent, never a 408 or 503.

If the API may already have accepted the request, the SDK does not retry. The error has a read-only `mayHaveRun` set to `true`. This applies to `ModelUnavailableError`, `APITimeoutError`, a connection failure after the connection opened, and the error thrown when a retry gets a 409. The call may have run, and may have been billed.

To try again, call `detect()` again with a new `idempotencyKey`, or none.

## Supported runtimes

| Runtime | Support |
|---|---|
| Node.js 22, 24 and 26 | Supported and tested. The full test suite runs on each of these lines in CI. Older lines are not supported. |
| Cloudflare Workers (workerd) | Supported, smoke-tested in CI. |
| Deno (current stable) | Supported, smoke-tested in CI. |
| Bun (current stable) | Supported, smoke-tested in CI. |

Smoke-tested means that on every pull request, CI loads the built package in that runtime and makes one `detect()` call against a mocked API.

Vercel Edge and Next.js server code are covered through these tests. We do not run them on Vercel itself. Code on the Edge runtime uses the same web-standard APIs as Cloudflare Workers, which we test with workerd. Next.js route handlers and server actions on the Node.js runtime run on Node.

Runtime notes:

- **Cloudflare Workers:** secrets reach your handler in `env`, so pass the key in: `new OpamiProtect({ apiKey: env.OPAMI_API_KEY })`.
- **Deno:** import `npm:opami-protect` and run with `--allow-env`, so the client can read `OPAMI_API_KEY`.

The SDK does not run in the browser. The client refuses to start there, because the API key must stay on the server. See the server-only warning at the top of this page.

## Licence

Released under the MIT licence. See [LICENSE](https://github.com/opamiai/opami-protect-js/blob/main/LICENSE).

## Links

- Console (API keys and usage): https://console.opami.ai
- Developer docs: https://console.opami.ai/docs
- Source code and issues: https://github.com/opamiai/opami-protect-js
