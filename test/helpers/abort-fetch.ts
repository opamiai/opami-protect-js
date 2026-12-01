// TS-13: a `fetch` stub for the abort tests, passed with the client's `fetch` option. No network.
import { vi } from "vitest";
import type { RecordedRequest, Responder } from "./mock-api.js";

/**
 * - `"honour"`: never settles until `init.signal` aborts, then rejects with `init.signal.reason`.
 * - `"own-error"`: on abort, rejects with a new `DOMException("The operation was aborted.", "AbortError")`.
 * - `"ignore"`: never settles and never listens.
 * - `"late"`: ignores the signal; the test settles it with `resolveLate` / `rejectLate`.
 * - `"stalled-body"`: resolves at once with a 200 whose body stream never enqueues (`onAbort` says whether the
 *   stream errors with `init.signal.reason` on abort); `cancel` spies on the stream's underlying source.
 * - `"respond"`: answers with `responder` (`sequence(...)`, `apiError`, `success`).
 */
export type AbortFetchMode = "honour" | "own-error" | "ignore" | "late" | "stalled-body" | "respond";

export interface AbortFetchOptions {
  /** `"stalled-body"` only. Default `"error-with-reason"`. */
  onAbort?: "error-with-reason" | "ignore";
  /** `"respond"` only. */
  responder?: Responder;
}

export interface AbortFetchCall {
  url: string;
  init: RequestInit;
}

/** Calls `fn` when `signal` aborts (at once if it already has). */
function onSignalAbort(signal: AbortSignal | null | undefined, fn: (signal: AbortSignal) => void): void {
  if (signal == null) return;
  if (signal.aborted) fn(signal);
  else signal.addEventListener("abort", () => fn(signal), { once: true });
}

export function createAbortAwareFetch(mode: AbortFetchMode, options: AbortFetchOptions = {}) {
  const calls: AbortFetchCall[] = [];
  const cancel = vi.fn();
  /** The errors `"own-error"` rejected with, in order. */
  const ownErrors: DOMException[] = [];
  let lateResolve: ((r: Response) => void) | undefined;
  let lateReject: ((e: unknown) => void) | undefined;

  const fetch = (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, init }); // first, in every mode: a request made with an aborted signal is still counted
    const signal = init.signal;
    switch (mode) {
      case "honour":
        return new Promise<Response>((_resolve, reject) => onSignalAbort(signal, (s) => reject(s.reason)));
      case "own-error":
        return new Promise<Response>((_resolve, reject) =>
          onSignalAbort(signal, () => {
            const own = new DOMException("The operation was aborted.", "AbortError");
            ownErrors.push(own);
            reject(own);
          }),
        );
      case "ignore":
        return new Promise<Response>(() => {});
      case "late":
        return new Promise<Response>((resolve, reject) => {
          lateResolve = resolve;
          lateReject = reject;
        });
      case "stalled-body": {
        const onAbort = options.onAbort ?? "error-with-reason";
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            if (onAbort === "error-with-reason") onSignalAbort(signal, (s) => controller.error(s.reason));
          },
          cancel,
        });
        return Promise.resolve(new Response(stream, { status: 200, headers: { "content-type": "application/json" } }));
      }
      case "respond": {
        const responder = options.responder;
        if (responder === undefined) return Promise.reject(new Error("createAbortAwareFetch: respond needs a responder"));
        const recorded: RecordedRequest = {
          url,
          method: init.method ?? "GET",
          headers: new Headers(init.headers),
          bodyText: typeof init.body === "string" ? init.body : "",
          at: Date.now(),
        };
        return Promise.resolve().then(() => responder(recorded));
      }
    }
  };

  return {
    fetch,
    calls,
    cancel,
    ownErrors,
    resolveLate(response: Response): void {
      if (lateResolve === undefined) throw new Error("createAbortAwareFetch: no late call to resolve");
      lateResolve(response);
    },
    rejectLate(err: unknown): void {
      if (lateReject === undefined) throw new Error("createAbortAwareFetch: no late call to reject");
      lateReject(err);
    },
  };
}
