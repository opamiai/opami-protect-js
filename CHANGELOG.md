# Changelog

All notable changes to `opami-protect` are listed here, newest first. The package follows [Semantic Versioning](https://semver.org/). While the version is 0.x, a change to the default model or a breaking change to the public API raises at least the minor version. Dropping a supported Node.js line is a breaking change (at least the next minor on 0.x, listed under `### Breaking changes`); adding one is not.

## 0.4.1 - 2026-12-29

- Published from GitHub with npm trusted publishing. No code change.

## 0.4.0 - 2026-12-21

### Added

- `score` on every `Detection`: the model's confidence, 0 to 1 (1 when the API sends none).
- `modelMs` on detect, protect, session and conversation results: the model's own run time in whole milliseconds, summed over the parts of a split text; `null` if the API did not send it.

## 0.3.0 - 2026-12-19

### Added

- `labels` option on `client.detect()` and `client.protect()` (output `"placeholders"` only): a label table that keeps the same placeholder for the same thing across the calls of one conversation. The updated table comes back in `result.labels`. Types `LabelTable` and `LabelEntry`. The SDK sends no `Idempotency-Key` with `labels`, and throws `OpamiProtectError` before any request when `labels` is used with another output or with an `idempotencyKey`.
- `client.conversation()` and `Conversation`: holds the table for you, runs calls in order, splits long texts and passes the table from part to part, and has `restore()` and a plain JSON `labels` to save and load.
- `restore()` also accepts a label table: the first entry of each placeholder is put back.

## 0.2.0 - 2026-12-03

### Added

- `client.session()` and `Session`: a placeholder map kept in your own process, for long texts (split into overlapping parts of at most `maxChars` code points, default 20,000) and many documents. Labels are linked by exact spelling across parts and calls, `session.restore()` uses the merged map, and `toJSON()` / `Session.fromJSON()` store and load it. The map is never sent to Opami.
- `EvaluationCapReachedError` for the API's `403 evaluation_cap_reached` error, returned when a call would pass an evaluation key's character allowance. It is not retried.

## 0.1.0 - 2026-12-02

First release.

### Added

- `OpamiProtect` client for the Opami Protect API. The API key comes from the `apiKey` option or the `OPAMI_API_KEY` environment variable. The client is for server-side code and refuses to start in a browser.
- `client.detect()` for `POST /v1/detect`, with typed requests and results. The default model is `protect-v1`, and it is always sent.
- Output `"placeholders"` (placeholder text plus the placeholder list) and output `"replace"` (fake-data replacement, beta, billed at 2x).
- Detection offsets are converted from Unicode code points to JavaScript string offsets, so `text.slice(start, end)` returns the detected text, even with emoji.
- `client.protect()` and `restore()`: swap personal details for placeholders, then put the real details back into a text that contains the placeholders, such as an LLM answer.
- One typed error class per API error code, with `status`, `code`, `message` and `requestId`.
- Retries with backoff for temporary failures, honouring `Retry-After`. Each call sends one `Idempotency-Key`, reused across its retries.
- ESM and CommonJS builds with bundled TypeScript types, and no runtime dependencies.
- Supported on Node.js 22, 24 and 26.
