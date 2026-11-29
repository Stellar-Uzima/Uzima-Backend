import { createHash } from 'crypto';

/**
 * Shared retry and dead-letter policy.
 *
 * The backoff a job is enqueued with, the check that decides it has exhausted
 * its attempts, and the record written when a job is dead-lettered all live
 * here so they cannot drift apart. The Bull-backed `QueueService`, the reward
 * processor / dead-letter processor and the in-process `DeferredTaskQueue` all
 * read their limits from this module.
 */

/** Default attempts (initial try + retries) for a queue job. */
export const DEFAULT_JOB_ATTEMPTS = 3;

/** Base delay (ms) for exponential backoff — the pause before the first retry. */
export const DEFAULT_BACKOFF_MS = 1000;

/**
 * Hard cap (ms) on a single backoff delay, so a job that has been retried many
 * times cannot schedule the next attempt hours into the future.
 */
export const MAX_BACKOFF_MS = 60_000;

export type RetryBackoffStrategy = 'fixed' | 'exponential';

export interface RetryPolicy {
  /** Total processing attempts, including the initial attempt. */
  maxAttempts: number;
  strategy: RetryBackoffStrategy;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Random delay variation as a fraction of the computed delay, between 0 and 1. */
  jitterRatio: number;
}

export const DEFAULT_RETRY_POLICY: Readonly<RetryPolicy> = {
  maxAttempts: DEFAULT_JOB_ATTEMPTS,
  strategy: 'exponential',
  baseDelayMs: DEFAULT_BACKOFF_MS,
  maxDelayMs: MAX_BACKOFF_MS,
  jitterRatio: 0,
};

export const CUSTOM_BACKOFF_STRATEGY = 'uzima-policy';

export function buildBullBackoffOptions(policy: RetryPolicy) {
  return Object.assign(
    {
      type: CUSTOM_BACKOFF_STRATEGY,
      delay: policy.baseDelayMs,
    },
    {
      strategy: policy.strategy,
      maxDelayMs: policy.maxDelayMs,
      jitterRatio: policy.jitterRatio,
    }
  );
}

/** How a failure is classified, so dead letters can be grouped by root cause. */
export type FailureCategory =
  'timeout' | 'network' | 'rate-limit' | 'validation' | 'contract' | 'unknown';

/** Every category, in report order. Keeps summary objects shape-stable. */
export const FAILURE_CATEGORIES: FailureCategory[] = [
  'timeout',
  'network',
  'rate-limit',
  'validation',
  'contract',
  'unknown',
];

export function isFailureCategory(value: string): value is FailureCategory {
  return FAILURE_CATEGORIES.some((category) => category === value);
}

/** A zeroed counter per category, for building failure summaries. */
export function emptyFailureCategoryCounts(): Record<FailureCategory, number> {
  return {
    timeout: 0,
    network: 0,
    'rate-limit': 0,
    validation: 0,
    contract: 0,
    unknown: 0,
  };
}

/**
 * Exponential backoff with a hard cap.
 *
 * `attempt` is the 1-based retry number: `attempt = 1` is the pause before the
 * first retry and returns `baseMs`, `attempt = 2` returns `2 * baseMs`, and so
 * on until `maxMs`. The schedule is deterministic on purpose — tests assert it,
 * and incident timelines are easier to reconstruct without jitter.
 */
export function computeBackoffDelay(
  attempt: number,
  baseMs: number = DEFAULT_BACKOFF_MS,
  maxMs: number = MAX_BACKOFF_MS
): number {
  const safeBase = Number.isFinite(baseMs) && baseMs > 0 ? baseMs : DEFAULT_BACKOFF_MS;
  const safeMax = Number.isFinite(maxMs) && maxMs > 0 ? maxMs : MAX_BACKOFF_MS;
  const retryIndex = Math.max(1, Math.floor(attempt)) - 1;
  const delay = safeBase * 2 ** Math.min(retryIndex, 30);
  return Math.min(Math.max(delay, safeBase), safeMax);
}

export function calculateRetryDelay(
  attempt: number,
  policy: Pick<RetryPolicy, 'strategy' | 'baseDelayMs' | 'maxDelayMs' | 'jitterRatio'>,
  random: () => number = Math.random
): number {
  const safeBase =
    Number.isFinite(policy.baseDelayMs) && policy.baseDelayMs > 0
      ? policy.baseDelayMs
      : DEFAULT_BACKOFF_MS;
  const safeMax =
    Number.isFinite(policy.maxDelayMs) && policy.maxDelayMs > 0
      ? policy.maxDelayMs
      : MAX_BACKOFF_MS;
  const retryIndex = Math.max(1, Math.floor(attempt)) - 1;
  const unboundedDelay =
    policy.strategy === 'fixed' ? safeBase : safeBase * 2 ** Math.min(retryIndex, 30);
  const delay = Math.min(unboundedDelay, safeMax);
  const jitterRatio = Number.isFinite(policy.jitterRatio)
    ? Math.min(1, Math.max(0, policy.jitterRatio))
    : 0;
  const jitteredDelay =
    jitterRatio === 0 ? delay : delay * (1 - jitterRatio + 2 * jitterRatio * random());

  return Math.round(Math.min(Math.max(jitteredDelay, 0), safeMax));
}

export function resolveRetryPolicy(overrides: Partial<RetryPolicy> = {}): RetryPolicy {
  const policy = { ...DEFAULT_RETRY_POLICY, ...overrides };
  return {
    maxAttempts:
      Number.isFinite(policy.maxAttempts) && policy.maxAttempts >= 1
        ? Math.floor(policy.maxAttempts)
        : DEFAULT_RETRY_POLICY.maxAttempts,
    strategy:
      policy.strategy === 'fixed' || policy.strategy === 'exponential'
        ? policy.strategy
        : DEFAULT_RETRY_POLICY.strategy,
    baseDelayMs:
      Number.isFinite(policy.baseDelayMs) && policy.baseDelayMs > 0
        ? policy.baseDelayMs
        : DEFAULT_RETRY_POLICY.baseDelayMs,
    maxDelayMs:
      Number.isFinite(policy.maxDelayMs) && policy.maxDelayMs > 0
        ? policy.maxDelayMs
        : DEFAULT_RETRY_POLICY.maxDelayMs,
    jitterRatio: Number.isFinite(policy.jitterRatio)
      ? Math.min(1, Math.max(0, policy.jitterRatio))
      : DEFAULT_RETRY_POLICY.jitterRatio,
  };
}

/** True when no attempts remain, i.e. `attemptsMade` has reached `maxAttempts`. */
export function isRetryExhausted(
  attemptsMade: number,
  maxAttempts: number = DEFAULT_JOB_ATTEMPTS
): boolean {
  const attempts =
    Number.isFinite(maxAttempts) && maxAttempts > 0 ? maxAttempts : DEFAULT_JOB_ATTEMPTS;
  const made = Number.isFinite(attemptsMade) ? Math.floor(attemptsMade) : 0;
  return made >= attempts;
}

/** Failure messages that mean the transport never reached its destination. */
const NETWORK_FAILURE_PATTERN =
  /econnrefused|econnreset|enotfound|eai_again|socket hang up|network|unreachable|fetch failed/;

/** Classify a failure message so operators can group dead letters by root cause. */
export function classifyFailure(message: string | undefined | null): FailureCategory {
  const text = (message ?? '').toLowerCase();
  if (text.trim().length === 0) return 'unknown';
  if (/timeout|timed out|etimedout/.test(text)) return 'timeout';
  if (/rate.?limit|too many requests|\b429\b/.test(text)) return 'rate-limit';
  if (NETWORK_FAILURE_PATTERN.test(text)) return 'network';
  if (/validation|invalid|bad request|\b400\b/.test(text)) return 'validation';
  if (/contract|soroban|stellar|insufficient|\btx_/.test(text)) return 'contract';
  return 'unknown';
}

export interface SafeErrorContext {
  failureCategory: FailureCategory;
  errorCode?: string;
  message: string;
}

const SAFE_ERROR_CODES = [
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'EPIPE',
  'HTTP_400',
  'HTTP_401',
  'HTTP_403',
  'HTTP_404',
  'HTTP_408',
  'HTTP_409',
  'HTTP_429',
  'HTTP_500',
  'HTTP_502',
  'HTTP_503',
  'HTTP_504',
] as const;

const SAFE_ERROR_CODE_PATTERN =
  /\b(ECONNABORTED|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|EPIPE|HTTP[\s_-]?(?:400|401|403|404|408|409|429|500|502|503|504)|(?:400|401|403|404|408|409|429|500|502|503|504))\b/i;

const SAFE_FAILURE_MESSAGES: Record<FailureCategory, string> = {
  timeout: 'Job failed because a dependency timed out.',
  network: 'Job failed because a dependency was unreachable.',
  'rate-limit': 'Job failed because a dependency rate-limited the request.',
  validation: 'Job failed because the request was rejected as invalid.',
  contract: 'Job failed during an external contract operation.',
  unknown: 'Job failed with an unclassified error.',
};

export function sanitizeErrorCode(value: string | undefined | null): string | undefined {
  if (!value) {
    return undefined;
  }

  const candidate = value.toUpperCase().replace(/[\s-]/g, '_');
  const normalized = candidate.startsWith('HTTP')
    ? candidate.replace(/^HTTP_?/, 'HTTP_')
    : `HTTP_${candidate}`;
  if ((SAFE_ERROR_CODES as readonly string[]).includes(candidate)) {
    return candidate;
  }
  return (SAFE_ERROR_CODES as readonly string[]).includes(normalized) ? normalized : undefined;
}

export function buildSafeErrorContext(reason: string | undefined | null): SafeErrorContext {
  const failureCategory = classifyFailure(reason);
  const match = (reason ?? '').match(SAFE_ERROR_CODE_PATTERN);

  return {
    failureCategory,
    errorCode: sanitizeErrorCode(match?.[1]),
    message: SAFE_FAILURE_MESSAGES[failureCategory],
  };
}

export function buildDeadLetterJobId(queueName: string, jobId: string): string {
  const digest = createHash('sha256').update(`${queueName}:${jobId}`).digest('hex');
  return `dead-letter-${digest}`;
}

export interface DeadLetterRecord {
  originalQueue: string;
  originalJobId: string;
  originalJobName: string;
  failedReason: string;
  failureCategory: FailureCategory;
  errorCode?: string;
  attemptsMade: number;
  maxAttempts: number;
  timestamp?: number;
  failedAt: number;
}

/**
 * Build the payload written to the dead-letter queue.
 *
 * Pure and synchronous so the record an operator will later inspect can be
 * asserted without a Redis instance.
 */
export function buildDeadLetterRecord(input: {
  queueName: string;
  jobId: string;
  jobName: string;
  reason?: string;
  attemptsMade: number;
  maxAttempts?: number;
  timestamp?: number;
  now?: number;
}): DeadLetterRecord {
  const errorContext = buildSafeErrorContext(input.reason);
  return {
    originalQueue: input.queueName,
    originalJobId: input.jobId,
    originalJobName: input.jobName,
    failedReason: errorContext.message,
    failureCategory: errorContext.failureCategory,
    errorCode: errorContext.errorCode,
    attemptsMade: input.attemptsMade,
    maxAttempts: input.maxAttempts ?? DEFAULT_JOB_ATTEMPTS,
    timestamp: input.timestamp,
    failedAt: input.now ?? Date.now(),
  };
}
