import { OpamiProtectError } from "./errors.js";

export const DEFAULT_BASE_URL = "https://api-protect.opami.ai";

export type BaseUrlSource = "option" | "env";

/** Hosts that may use plain `http:` (for a local mock server in tests). */
export const LOOPBACK_HOSTS: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];

const SOURCE_LABEL: Record<BaseUrlSource, string> = {
  option: "the baseUrl option",
  env: "the OPAMI_BASE_URL environment variable",
};

/** The five TS-10 messages. None contains the value. */
export const baseUrlMessages = {
  notString: 'The baseUrl option must be a string, such as "https://api-protect.opami.ai".',
  empty: (source: BaseUrlSource): string =>
    `The base URL is empty (from ${SOURCE_LABEL[source]}). Remove it to use the default API URL.`,
  notUrl: (source: BaseUrlSource): string =>
    `The base URL (from ${SOURCE_LABEL[source]}) is not a valid absolute URL. It must look like "https://api-protect.opami.ai".`,
  protocol: (source: BaseUrlSource): string =>
    `The base URL (from ${SOURCE_LABEL[source]}) must use https. Plain http is allowed only for localhost, 127.0.0.1 and [::1].`,
  extraParts: (source: BaseUrlSource): string =>
    `The base URL (from ${SOURCE_LABEL[source]}) must not contain a user name, password, query string or fragment.`,
};

function fail(message: string): OpamiProtectError {
  return new OpamiProtectError(message, { mayHaveRun: false });
}

/**
 * Resolves and normalises the base URL. The option wins when it is given (neither `undefined` nor `null`), and
 * then `env` is not called. Otherwise `env` is read; with nothing from either source, `DEFAULT_BASE_URL` is used.
 * A given value is checked in order and returned as origin + path with every trailing `/` removed.
 */
export function resolveBaseUrl(option: unknown, env: () => string | undefined): string {
  let value: unknown;
  let source: BaseUrlSource;
  if (option !== undefined && option !== null) {
    source = "option";
    value = option;
  } else {
    source = "env";
    value = env();
    if (value === undefined) return DEFAULT_BASE_URL;
  }
  if (typeof value !== "string") throw fail(baseUrlMessages.notString);
  if (value === "") throw fail(baseUrlMessages.empty(source));
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw fail(baseUrlMessages.notUrl(source));
  }
  const loopbackHttp = url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname);
  if (url.protocol !== "https:" && !loopbackHttp) throw fail(baseUrlMessages.protocol(source));
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw fail(baseUrlMessages.extraParts(source));
  }
  return (url.origin + url.pathname).replace(/\/+$/, "");
}
