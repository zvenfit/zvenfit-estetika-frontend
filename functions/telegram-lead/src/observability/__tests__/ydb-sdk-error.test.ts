import assert from 'node:assert/strict';
import test from 'node:test';

import { memoryLogger, recordByEvent, tracePhase } from './ydb-test-helpers';
import { runReadOnlyYdbOperation } from '../../ydb/read-operation';

type CreateSession = (attempt: number, signal: AbortSignal) => Promise<never>;

async function grpcError(status: 'UNAVAILABLE' | 'DEADLINE_EXCEEDED' | 'PERMISSION_DENIED') {
  const { ClientError, Status } = await import('nice-grpc');

  return new ClientError('/Ydb.Query.V1.QueryService/CreateSession', Status[status], 'SELECT private details');
}

function hang(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

// Real SDK query, pool and retry loop; only the CreateSession transport is synthetic.
// By default the query timeout ends the first read attempt at 500 ms, the fallback
// pauses for 500 ms, and the budget ends the second attempt at 1200 ms.
async function failedRead(createSession: CreateSession, { timeoutMs = 500, budgetMs = 1_200 } = {}) {
  const { query } = await import('@ydbjs/query');
  const logger = memoryLogger();
  let attempts = 0;
  const client = {
    createSession(_request: unknown, { signal }: { signal: AbortSignal }) {
      attempts += 1;

      return createSession(attempts, signal);
    },
  };
  const driver = { identity: {}, async ready() {}, createClient: () => client };
  const sql = query(driver as unknown as Parameters<typeof query>[0]);
  try {
    await assert.rejects(
      runReadOnlyYdbOperation(
        'list_telegram_candidates',
        logger,
        async () => {},
        async signal => sql`SELECT 1;`.idempotent(true).signal(signal).timeout(timeoutMs),
        budgetMs,
      ),
    );
  } finally {
    await sql[Symbol.asyncDispose]();
  }
  assert.doesNotMatch(JSON.stringify(logger.records), /SELECT|private details/);

  return { attempts, failure: recordByEvent(logger.records, 'ydb_operation_failed') };
}

function assertUnavailable(sdkError: unknown) {
  const { failed_phase_duration_ms: durationMs, ...fields } = sdkError as Record<string, unknown>;
  assert.equal(typeof durationMs, 'number');
  assert.deepEqual(fields, {
    error_type: 'ClientError',
    error_code: 'UNAVAILABLE',
    status_code: 14,
    retry_source: 'sdk',
    phase: 'session_create',
    phase_source: 'error_trace',
  });
}

test('an exhausted read budget keeps the UNAVAILABLE that the SDK kept retrying', async context => {
  context.mock.method(Math, 'random', () => 0);
  const unavailable = await grpcError('UNAVAILABLE');
  const { attempts, failure } = await failedRead(async () => {
    throw unavailable;
  });

  // Same shape as the 2 December incident: the outcome alone hides the cause.
  assert.ok(attempts > 1);
  assert.equal(failure.error_code, 'ydb_read_budget_exhausted');
  assert.equal(failure.phase, 'unknown');
  assert.equal(failure.query_execute_attempts, 0);
  assert.equal((failure.prior_error as { error_code: string }).error_code, 'ABORT_ERR');
  assertUnavailable(failure.sdk_error);
});

test('a read that ends before its budget keeps the SDK error behind our own abort', async context => {
  context.mock.method(Math, 'random', () => 0);
  const unavailable = await grpcError('UNAVAILABLE');
  // No room for a fallback pause: the query timeout interrupts the SDK's backoff.
  const { failure } = await failedRead(
    async () => {
      throw unavailable;
    },
    { timeoutMs: 200, budgetMs: 400 },
  );

  assert.equal(failure.error_code, 'ABORT_ERR');
  assertUnavailable(failure.sdk_error);
});

test('a later hanging attempt does not replace the error of the first one', async context => {
  context.mock.method(Math, 'random', () => 0);
  const unavailable = await grpcError('UNAVAILABLE');
  const { attempts, failure } = await failedRead(async (attempt, signal) => {
    if (attempt === 1) {
      throw unavailable;
    }

    return hang(signal);
  });

  assert.ok(attempts > 2);
  assert.equal(failure.error_code, 'ydb_read_budget_exhausted');
  // The previous application attempt ended with our own timeout.
  assert.equal((failure.prior_error as { error_code: string }).error_code, 'TimeoutError');
  assertUnavailable(failure.sdk_error);
});

test('an error the SDK hands over to the read fallback is kept too', async context => {
  context.mock.method(Math, 'random', () => 0);
  const deadline = await grpcError('DEADLINE_EXCEEDED');
  const { attempts, failure } = await failedRead(
    async (attempt, signal) => {
      if (attempt === 1) {
        throw deadline;
      }

      return hang(signal);
    },
    { timeoutMs: 5_000 },
  );

  assert.equal(attempts, 2);
  assert.equal(failure.error_code, 'ydb_read_budget_exhausted');
  const sdkError = failure.sdk_error as Record<string, unknown>;
  assert.equal(sdkError.error_code, 'DEADLINE_EXCEEDED');
  assert.equal(sdkError.status_code, 4);
});

for (const [name, timeoutMs] of [
  ['query timeout', 500],
  ['read budget', 5_000],
] as const) {
  test(`our own ${name} is never reported as an SDK error`, async context => {
    context.mock.method(Math, 'random', () => 0);
    const { failure } = await failedRead(async (_attempt, signal) => hang(signal), { timeoutMs });

    assert.equal(failure.error_code, 'ydb_read_budget_exhausted');
    assert.equal('sdk_error' in failure, false);
  });
}

test('an SDK error that ends the operation is not repeated', async () => {
  const denied = await grpcError('PERMISSION_DENIED');
  const { attempts, failure } = await failedRead(async () => {
    throw denied;
  });

  assert.equal(attempts, 1);
  assert.equal(failure.phase, 'session_create');
  assert.equal('sdk_error' in failure, false);
});

test('concurrent reads keep their own SDK errors', async context => {
  context.mock.method(Math, 'random', () => 0);
  const unavailable = await grpcError('UNAVAILABLE');
  const [failed, stalled] = await Promise.all([
    failedRead(async () => {
      throw unavailable;
    }),
    failedRead(async (_attempt, signal) => hang(signal)),
  ]);

  assertUnavailable(failed.failure.sdk_error);
  assert.equal('sdk_error' in stalled.failure, false);
});

// Attempts fail with the given statuses in turn, then one hangs until the budget.
async function sdkErrorAfter(...codes: number[]) {
  const { retry } = await import('@ydbjs/retry');
  const logger = memoryLogger();
  let attempts = 0;
  await assert.rejects(
    runReadOnlyYdbOperation(
      'get_telegram_queue_health',
      logger,
      async () => {},
      signal =>
        retry({ retry: true, strategy: 0, signal }, attemptSignal =>
          tracePhase('query.execute', async () => {
            const code = codes[attempts];
            attempts += 1;
            if (code !== undefined) {
              throw Object.assign(new Error('private issues'), { name: 'YDBError', code });
            }

            return hang(attemptSignal);
          }),
        ),
      100,
    ),
    { code: 'ydb_read_budget_exhausted' },
  );
  assert.equal(attempts, codes.length + 1);
  assert.doesNotMatch(JSON.stringify(logger.records), /private/);

  return recordByEvent(logger.records, 'ydb_operation_failed').sdk_error as Record<string, unknown> | undefined;
}

test('a YDB status keeps its own numeric code and phase', async () => {
  const sdkError = await sdkErrorAfter(400060);

  assert.equal(sdkError?.error_code, 'OVERLOADED');
  assert.equal(sdkError?.status_code, 400060);
  assert.equal(sdkError?.phase, 'query_execute');
});

test('a wrapped YDB status is read from the cause', async context => {
  context.mock.method(Math, 'random', () => 0);
  const aborted = Object.assign(new Error('private issues'), { name: 'YDBError', code: 400040 });
  const wrapped = Object.assign(new Error('private wrapper', { cause: aborted }), { name: 'CommitError' });
  const { failure } = await failedRead(
    async (attempt, signal) => {
      if (attempt === 1) {
        throw wrapped;
      }

      return hang(signal);
    },
    { timeoutMs: 5_000 },
  );

  const sdkError = failure.sdk_error as Record<string, unknown>;
  assert.equal(sdkError.error_code, 'ABORTED');
  assert.equal(sdkError.status_code, 400040);
});

test('the last of several SDK errors is kept', async () => {
  assert.equal((await sdkErrorAfter(10, 14))?.status_code, 14);
});

for (const [name, code] of [
  ['a cancelled RPC', 1],
  ['an occupied rate-limit slot', 400120],
] as const) {
  test(`${name} is neither reported nor replaces an earlier SDK error`, async () => {
    assert.equal(await sdkErrorAfter(code), undefined);
    assert.equal((await sdkErrorAfter(14, code))?.status_code, 14);
  });
}
