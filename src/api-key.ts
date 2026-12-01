import { OpamiProtectError } from "./errors.js";

export type ApiKeySource = "option" | "env";

const SOURCE_LABEL: Record<ApiKeySource, string> = {
  option: "apiKey option",
  env: "OPAMI_API_KEY environment variable",
};

/**
 * Resolves the API key. `env` is called only when the option is not given
 * (neither `undefined` nor `null`). No message contains the key.
 */
export function resolveApiKey(option: unknown, env: () => string | undefined): string {
  const given = option !== undefined && option !== null;
  if (given && typeof option !== "string") {
    throw new OpamiProtectError(
      "The apiKey option must be a string. Pass the key as a string, or leave the option out to use OPAMI_API_KEY.",
    );
  }
  const source: ApiKeySource = given ? "option" : "env";
  const key = given ? option : env();
  if (key === undefined) {
    throw new OpamiProtectError(
      "Missing API key. Pass it as the apiKey option (new OpamiProtect({ apiKey })) or set the OPAMI_API_KEY environment variable.",
    );
  }
  if (key === "") {
    throw new OpamiProtectError(
      `The API key is empty (from the ${SOURCE_LABEL[source]}). Pass a key as the apiKey option or set OPAMI_API_KEY.`,
    );
  }
  if (!/^[\x21-\x7E]+$/.test(key)) {
    throw new OpamiProtectError(
      `The API key (from the ${SOURCE_LABEL[source]}) contains a character that is not allowed in an HTTP header, such as a space or a line break. Check the apiKey option or OPAMI_API_KEY.`,
    );
  }
  return key;
}
