/** True when the global object looks like a browser main thread: both `window` and `document` are defined. */
export function isBrowserLike(g: unknown = globalThis): boolean {
  const o = g as { window?: unknown; document?: unknown };
  return o.window !== undefined && o.document !== undefined;
}
