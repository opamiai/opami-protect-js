// Public symbols are re-exported here. Named exports only: no default export.
export { OpamiProtect } from "./client.js";
export type { ClientOptions, FetchLike } from "./client.js";
export {
  OpamiProtectError,
  APIError,
  UnauthorizedError,
  KeyExpiredError,
  NotAdmittedError,
  AccountBlockedError,
  AccountNotActiveError,
  ForbiddenError,
  EvaluationCapReachedError,
  InvalidRequestError,
  UnknownModelError,
  UnknownCategoryError,
  InvalidTextError,
  TextTooLongError,
  RequestTooLargeError,
  RequestTimeoutError,
  InsufficientCreditError,
  IdempotencyKeyReusedError,
  RateLimitedError,
  ModelBusyError,
  ModelUnavailableError,
  ServiceUnavailableError,
  AccessCheckUnavailableError,
  APIConnectionError,
  APITimeoutError,
} from "./errors.js";
export type { OpamiProtectErrorOptions, APIErrorCode, APIErrorInit } from "./errors.js";
export { restore } from "./restore.js";
export type { RestorePlaceholder, RestoreLabels } from "./restore.js";
export type {
  DetectParams,
  DetectOutput,
  DetectLocale,
  DetectResult,
  DetectResultBase,
  PlaceholdersDetectResult,
  ReplaceDetectResult,
  Detection,
  DetectUsage,
  Placeholder,
  Replacement,
  LabelEntry,
  LabelTable,
} from "./detect-types.js";
export type { ProtectOptions, ProtectResult } from "./protect.js";
export { Session } from "./session.js";
export type { SessionOptions, SessionProtectResult, SessionData } from "./session.js";
export { Conversation } from "./conversation.js";
export type { ConversationOptions, ConversationProtectOptions, ConversationProtectResult } from "./conversation.js";
