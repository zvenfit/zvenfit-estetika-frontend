import { errorChain } from '../error-chain';
import { createHash } from 'node:crypto';

import type { JsonObject } from '../types';

interface SafeErrorFieldOptions {
  fallbackCode: string;
  retriable?: boolean;
}

const RETRIABLE_CODE =
  /(abort|deadline_exceeded|timeout|unavailable|resource_exhausted|overload|connection|econn|etimedout|eai_again|rate_limit|internal)/i;
const SAFE_MESSAGE_CODES = [
  'DEADLINE_EXCEEDED',
  'RESOURCE_EXHAUSTED',
  'UNAVAILABLE',
  'ABORTED',
  'INTERNAL',
  'EAI_AGAIN',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
] as const;
const GRPC_CODE_NAMES = new Map<number, string>([
  [4, 'DEADLINE_EXCEEDED'],
  [8, 'RESOURCE_EXHAUSTED'],
  [10, 'ABORTED'],
  [13, 'INTERNAL'],
  [14, 'UNAVAILABLE'],
]);
// Ydb.StatusIds.StatusCode is separate from gRPC Status. Preserve stable
// protocol codes even when the SDK message contains private query issues.
const YDB_CODE_NAMES = new Map<number, string>([
  [400010, 'BAD_REQUEST'],
  [400020, 'UNAUTHORIZED'],
  [400030, 'INTERNAL_ERROR'],
  [400040, 'ABORTED'],
  [400050, 'UNAVAILABLE'],
  [400060, 'OVERLOADED'],
  [400070, 'SCHEME_ERROR'],
  [400080, 'GENERIC_ERROR'],
  [400090, 'TIMEOUT'],
  [400100, 'BAD_SESSION'],
  [400120, 'PRECONDITION_FAILED'],
  [400130, 'ALREADY_EXISTS'],
  [400140, 'NOT_FOUND'],
  [400150, 'SESSION_EXPIRED'],
  [400160, 'CANCELLED'],
  [400170, 'UNDETERMINED'],
  [400180, 'UNSUPPORTED'],
  [400190, 'SESSION_BUSY'],
  [400200, 'EXTERNAL_ERROR'],
]);
const GENERIC_ERROR_NAMES = new Set(['ClientError', 'TransportError']);

function errorRecord(error: unknown): Record<string, unknown> | undefined {
  return error && typeof error === 'object' ? (error as Record<string, unknown>) : undefined;
}


function allowlistedMessageCode(error: unknown): string | undefined {
  for (const item of errorChain(error)) {
    const record = errorRecord(item);
    const description = [
      record?.name,
      item instanceof Error ? item.constructor?.name : undefined,
      record?.details,
      record?.message,
    ]
      .filter(value => typeof value === 'string')
      .join(' ');

    const match = SAFE_MESSAGE_CODES.find(code =>
      new RegExp(`(?:^|[^A-Z0-9_])${code}(?:$|[^A-Z0-9_])`, 'i').test(description),
    );
    if (match) {
      return match;
    }
  }

  return undefined;
}

function normalizeIdentifier(value: unknown, fallback: string): string {
  if (typeof value !== 'string') {
    return fallback;
  }

  const normalized = value
    .trim()
    .replace(/[^a-zA-Z0-9_.-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 64);

  return normalized || fallback;
}

function upstreamStatus(error: unknown): number | null {
  const record = errorRecord(error);
  const cause = errorRecord(record?.cause);
  const candidate = record?.status ?? cause?.status;

  return Number.isInteger(candidate) && Number(candidate) >= 100 && Number(candidate) <= 599
    ? Number(candidate)
    : null;
}

/** Raw gRPC or YDB status, without DOMException's unrelated legacy codes. */
export function numericStatusCode(error: unknown): number | undefined {
  return errorChain(error)
    .filter(item => !(item instanceof DOMException && ['AbortError', 'TimeoutError'].includes(item.name)))
    .map(item => errorRecord(item)?.code)
    .find((value): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
}

function numericErrorCode(error: unknown): string | undefined {
  const code = errorRecord(error)?.code;
  if (typeof code !== 'number' || !Number.isSafeInteger(code) || code < 0) {
    return undefined;
  }

  // AbortSignal uses legacy DOM codes (20/23), not gRPC or YDB statuses.
  if (error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return error.name;
  }

  return GRPC_CODE_NAMES.get(code) ?? YDB_CODE_NAMES.get(code) ?? String(code);
}

function errorCode(error: unknown, fallback: string): string {
  const chain = errorChain(error);
  const explicitCode = chain
    .map(item => errorRecord(item)?.code)
    .find(value => typeof value === 'string' && value.trim());
  const numericCode = chain.map(numericErrorCode).find(value => value !== undefined);
  const namedError = error instanceof Error && error.name !== 'Error' ? error.name : undefined;
  const specificNamedError =
    namedError && !GENERIC_ERROR_NAMES.has(namedError) ? namedError : undefined;

  return normalizeIdentifier(
    explicitCode ??
      numericCode ??
      specificNamedError ??
      allowlistedMessageCode(error) ??
      namedError,
    fallback,
  );
}

function errorType(error: unknown): string {
  if (!(error instanceof Error)) {
    return 'UnknownError';
  }

  return normalizeIdentifier(error.name || error.constructor?.name, 'Error');
}

function stackFingerprint(error: unknown): string | null {
  if (!(error instanceof Error) || !error.stack) {
    return null;
  }

  const stackFrames = error.stack.split('\n').slice(1).join('\n') || error.name;

  return createHash('sha256').update(stackFrames).digest('hex').slice(0, 16);
}

function inferRetriable(error: unknown, status: number | null, code: string): boolean {
  const record = errorRecord(error);
  if (typeof record?.retriable === 'boolean') {
    return record.retriable;
  }

  return (
    status === 408 ||
    status === 425 ||
    status === 429 ||
    (status !== null && status >= 500) ||
    RETRIABLE_CODE.test(code)
  );
}

export function safeErrorFields(error: unknown, options: SafeErrorFieldOptions): JsonObject {
  const code = errorCode(error, options.fallbackCode);
  const status = upstreamStatus(error);
  const telegramPhase = errorRecord(error)?.telegram_phase;

  return {
    error_type: errorType(error),
    error_code: code,
    retriable: options.retriable ?? inferRetriable(error, status, code),
    upstream_status: status,
    stack_fingerprint: stackFingerprint(error),
    ...(telegramPhase === 'route_probe' || telegramPhase === 'send_message'
      ? { telegram_phase: telegramPhase }
      : {}),
  };
}

export const _private = {
  allowlistedMessageCode,
  errorChain,
  errorCode,
  errorType,
  inferRetriable,
  normalizeIdentifier,
  stackFingerprint,
  upstreamStatus,
};
