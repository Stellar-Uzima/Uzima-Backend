import { Logger } from '@nestjs/common';

/**
 * Wraps a query function and logs when it exceeds a latency threshold,
 * so slow search/filter queries can be identified and monitored over time.
 */
const DEFAULT_THRESHOLD_MS = 200;
const logger = new Logger('SlowQueryLogger');

export async function withSlowQueryLogging<T>(
  label: string,
  query: () => Promise<T>,
  thresholdMs: number = DEFAULT_THRESHOLD_MS,
): Promise<T> {
  const start = Date.now();
  try {
    return await query();
  } finally {
    const durationMs = Date.now() - start;
    if (durationMs > thresholdMs) {
      logger.warn(`[slow-query] ${label} took ${durationMs}ms (threshold ${thresholdMs}ms)`);
    }
  }
}
