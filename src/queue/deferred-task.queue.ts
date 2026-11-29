import {
  calculateRetryDelay,
  DEFAULT_BACKOFF_MS,
  DEFAULT_JOB_ATTEMPTS,
  RetryPolicy,
  FailureCategory,
  buildSafeErrorContext,
  resolveRetryPolicy,
} from './queue-policy';

/**
 * Minimal async job queue for deferring non-critical work off the request path.
 * Addresses: accept jobs asynchronously, retry/dead-letter policy, inspectable status.
 */
export interface QueuedJob {
  id: string;
  attempts: number;
  status: 'pending' | 'completed' | 'dead-letter';
  /** Total attempts this job is allowed, captured at enqueue time. */
  maxAttempts: number;
  /** Message from the most recent failed attempt, if any. */
  lastError?: string;
  errorCode?: string;
  /** Classification of {@link lastError}, so dead letters can be grouped by cause. */
  failureCategory?: FailureCategory;
  /** Epoch ms of the scheduled next attempt while the job is backing off. */
  nextRetryAt?: number;
  /** Epoch ms the job reached a terminal state (`completed` / `dead-letter`). */
  finishedAt?: number;
}

export interface DeferredTaskQueueOptions {
  /** Attempts per job, including the first. Defaults to the shared policy value. */
  maxAttempts?: number;
  /** Base delay for exponential backoff, in ms. */
  baseBackoffMs?: number;
  /** Upper bound for a single backoff delay, in ms. */
  maxBackoffMs?: number;
  /** Full per-queue override of the shared retry and backoff defaults. */
  retryPolicy?: Partial<RetryPolicy>;
  /**
   * Injectable sleeper. Tests pass a recorder so the retry schedule can be
   * asserted without actually waiting; production uses `setTimeout`.
   */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  ms > 0
    ? new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      })
    : Promise.resolve();

export class DeferredTaskQueue {
  private readonly jobs = new Map<string, QueuedJob>();
  private readonly deadLetters = new Map<string, QueuedJob>();
  private readonly inFlight = new Set<Promise<void>>();
  private readonly retryPolicy: RetryPolicy;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: DeferredTaskQueueOptions = {}) {
    this.retryPolicy = resolveRetryPolicy({
      ...options.retryPolicy,
      maxAttempts: options.maxAttempts ?? options.retryPolicy?.maxAttempts ?? DEFAULT_JOB_ATTEMPTS,
      baseDelayMs: options.baseBackoffMs ?? options.retryPolicy?.baseDelayMs ?? DEFAULT_BACKOFF_MS,
      maxDelayMs: options.maxBackoffMs ?? options.retryPolicy?.maxDelayMs,
    });
    this.sleep = options.sleep ?? defaultSleep;
  }

  enqueue(id: string, task: () => Promise<void>): void {
    const job: QueuedJob = {
      id,
      attempts: 0,
      status: 'pending',
      maxAttempts: this.retryPolicy.maxAttempts,
    };
    this.jobs.set(id, job);

    const run = this.run(job, task).catch(() => undefined);
    this.inFlight.add(run);
    void run.then(() => {
      this.inFlight.delete(run);
    });
  }

  private async run(job: QueuedJob, task: () => Promise<void>): Promise<void> {
    while (job.attempts < job.maxAttempts) {
      job.attempts += 1;
      try {
        await task();
        job.status = 'completed';
        job.finishedAt = Date.now();
        job.nextRetryAt = undefined;
        return;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const errorContext = buildSafeErrorContext(message);
        job.lastError = errorContext.message;
        job.errorCode = errorContext.errorCode;
        job.failureCategory = errorContext.failureCategory;

        if (job.attempts >= job.maxAttempts) {
          job.status = 'dead-letter';
          job.finishedAt = Date.now();
          job.nextRetryAt = undefined;
          this.deadLetters.set(job.id, job);
          return;
        }

        const delay = calculateRetryDelay(job.attempts, this.retryPolicy);
        job.nextRetryAt = Date.now() + delay;
        await this.sleep(delay);
      }
    }
  }

  /** Waits for every in-flight job to reach a terminal state. */
  async drain(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.all(Array.from(this.inFlight));
    }
  }

  getStatus(id: string): QueuedJob | undefined {
    return this.jobs.get(id);
  }

  listAll(): QueuedJob[] {
    return Array.from(this.jobs.values());
  }

  /** Jobs that exhausted every attempt, retained with their last error. */
  getDeadLetters(): QueuedJob[] {
    return Array.from(this.deadLetters.values());
  }
}
