
import { Injectable, Logger, Optional } from '@nestjs/common';
import { MetricsService } from '../metrics/metrics.service';

/**
 * Retry and circuit-breaker configuration for downstream operations.
 */
export interface RetryPolicyOptions {
  /** Maximum attempts, including the initial attempt. Default: 3. */
  attempts?: number;

  /** Initial backoff delay in milliseconds. Default: 500. */
  baseDelayMs?: number;

  /** Maximum backoff delay in milliseconds. Default: 8000. */
  maxDelayMs?: number;

  /** Maximum execution time for an individual operation. */
  timeoutMs?: number;

  /** Adds random jitter to retry delays. Default: true. */
  jitter?: boolean;

  /** Circuit-breaker configuration. */
  circuit?: {
    /** Consecutive failures required to open the circuit. Default: 5. */
    failureThreshold?: number;

    /** Duration before allowing another provider attempt. Default: 30000. */
    openDurationMs?: number;
  };
}

/**
 * Error raised when a downstream operation exhausts its retries
 * or its circuit breaker is open.
 */
export class ThirdPartyApiError extends Error {
  constructor(
    message: string,
    public readonly downstream: string,
    public readonly attempts: number,
  ) {
    super(message);
    this.name = 'ThirdPartyApiError';
  }
}

interface CircuitState {
  open: boolean;
  openedAt: number;
  failures: number;
  openDurationMs: number;
}

/**
 * Provides resilience for third-party API interactions.
 *
 * Features:
 * - Per-operation timeout protection.
 * - Exponential backoff with optional jitter.
 * - Circuit breaking to prevent repeated provider failures.
 * - Typed errors for graceful failure handling.
 *
 * Circuit state is maintained in memory per application process.
 */
@Injectable()
export class ResilienceService {
  private readonly logger = new Logger(ResilienceService.name);

  private readonly circuits = new Map<string, CircuitState>();

  private readonly defaultAttempts = 3;
  private readonly defaultBaseDelayMs = 500;
  private readonly defaultMaxDelayMs = 8000;
  private readonly defaultFailureThreshold = 5;
  private readonly defaultOpenDurationMs = 30_000;
  private readonly jitterFactor = 0.4;

  constructor(
    @Optional()
    private readonly metricsService?: MetricsService,
  ) {}

  /**
   * Executes a downstream operation using the configured resilience policy.
   */
  async execute<T>(
    key: string,
    operation: () => Promise<T>,
    options: RetryPolicyOptions = {},
  ): Promise<T> {
    const {
      attempts = this.defaultAttempts,
      baseDelayMs = this.defaultBaseDelayMs,
      maxDelayMs = this.defaultMaxDelayMs,
      timeoutMs,
      jitter = true,
      circuit,
    } = options;

    const failureThreshold =
      circuit?.failureThreshold ?? this.defaultFailureThreshold;

    const openDurationMs =
      circuit?.openDurationMs ?? this.defaultOpenDurationMs;

    if (circuit && this.isCircuitOpen(key, openDurationMs)) {
      this.logger.warn(`Circuit OPEN for "${key}" — failing fast`);

      throw new ThirdPartyApiError(
        `Circuit open for ${key}`,
        key,
        0,
      );
    }

    let lastError: unknown;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const result = timeoutMs
          ? await this.withTimeout(operation(), timeoutMs)
          : await operation();

        if (circuit) {
          this.onSuccess(key);
        }

        this.logger.debug(
          `Resilience call "${key}" succeeded on attempt ${attempt}`,
        );

        return result;
      } catch (error: unknown) {
        lastError = error;

        if (circuit) {
          this.onFailure(key, failureThreshold, openDurationMs);
        }

        const message = this.getErrorMessage(error);

        this.logger.warn(
          `Resilience call "${key}" failed (${attempt}/${attempts}): ${message}`,
        );

        if (attempt < attempts) {
          const delay = this.calculateBackoff(
            attempt,
            baseDelayMs,
            maxDelayMs,
            jitter,
          );

          await this.sleep(delay);
        }
      }
    }

    const reason = this.getErrorMessage(lastError);

    throw new ThirdPartyApiError(
      `Downstream "${key}" failed after ${attempts} attempts: ${reason}`,
      key,
      attempts,
    );
  }

  /**
   * Executes a promise with a maximum allowed execution time.
   */
  async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  /**
   * Checks whether the circuit is currently open.
   *
   * Once the configured open duration expires, another
   * downstream operation is allowed to test the provider.
   */
  private isCircuitOpen(
    key: string,
    openDurationMs: number,
  ): boolean {
    const state = this.circuits.get(key);

    if (!state) {
      return false;
    }

    if (
      state.open &&
      Date.now() - state.openedAt >= openDurationMs
    ) {
      // Allow a new attempt after the circuit cooldown.
      state.open = false;
      return false;
    }

    return state.open;
  }

  /**
   * Resets circuit state following a successful operation.
   */
  private onSuccess(key: string): void {
    const state = this.circuits.get(key);

    if (!state) {
      return;
    }

    state.open = false;
    state.failures = 0;
  }

  /**
   * Records a failure and opens the circuit when the
   * configured failure threshold is reached.
   */
  private onFailure(
    key: string,
    threshold: number,
    openDurationMs: number,
  ): void {
    let state = this.circuits.get(key);

    if (!state) {
      state = {
        open: false,
        openedAt: 0,
        failures: 0,
        openDurationMs,
      };

      this.circuits.set(key, state);
    }

    state.failures += 1;
    state.openDurationMs = openDurationMs;

    if (!state.open && state.failures >= threshold) {
      state.open = true;
      state.openedAt = Date.now();

      this.logger.error(
        `Operational alert: circuit OPEN for downstream "${key}" after ${state.failures} consecutive failures`,
      );
    }
  }

  /**
   * Calculates exponential backoff with optional jitter.
   */
  private calculateBackoff(
    attempt: number,
    baseDelayMs: number,
    maxDelayMs: number,
    jitterEnabled: boolean,
  ): number {
    const backoff = Math.min(
      baseDelayMs * 2 ** (attempt - 1),
      maxDelayMs,
    );

    if (!jitterEnabled) {
      return backoff;
    }

    const jitter = Math.round(
      backoff * Math.random() * this.jitterFactor,
    );

    return backoff + jitter;
  }

  /**
   * Extracts a readable message from an unknown error.
   */
  private getErrorMessage(error: unknown): string {
    return error instanceof Error
      ? error.message
      : String(error);
  }

  /**
   * Delays execution for the specified duration.
   */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
