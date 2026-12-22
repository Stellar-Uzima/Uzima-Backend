
import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Logger,
} from '@nestjs/common';
import { Observable, of, from, throwError } from 'rxjs';
import { tap, catchError, switchMap, concatMap, map } from 'rxjs/operators';
import { Reflector } from '@nestjs/core';

import { CacheService } from '../../shared/cache/cache.service';
import {
  CACHE_KEY_METADATA,
  CACHE_INVALIDATE_METADATA,
} from '../decorators/cache.decorator';

interface CacheMetadata {
  key: string;
  ttl: number;
}

interface CacheRequest {
  method: string;
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  user?: {
    id?: string | number;
    userId?: string | number;
  };
}

/**
 * Interceptor that automatically caches GET endpoint responses
 * and invalidates cache on write operations.
 *
 * Features:
 * - Automatic caching of GET requests using @Cache.
 * - Dynamic cache key generation.
 * - Automatic invalidation using @CacheInvalidate.
 * - Graceful fallback when cache operations fail.
 * - Stale cache fallback when available.
 */
@Injectable()
export class CacheInterceptor implements NestInterceptor {
  private readonly logger = new Logger(CacheInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly cacheService: CacheService,
  ) {}

  /**
   * Intercepts incoming requests and applies caching policies.
   *
   * If the handler has `@CacheInvalidate` patterns, the handler runs first and the matching
   * cache keys are cleared after it succeeds, whatever the HTTP method. Otherwise, a GET request
   * whose handler has `@Cache` metadata is answered from the cache when possible; on a miss the
   * handler runs and its response is cached, and if the handler fails, stale cached data is
   * returned when available. Any other request passes straight through to the handler.
   *
   * @param context - The current execution context, used to read the HTTP request and the
   *   handler's cache metadata.
   * @param next - The call handler that invokes the route handler.
   * @returns An Observable of the response: the cached value on a cache hit, otherwise the
   *   route handler's response (or stale cached data if the handler fails).
   * @throws Does not throw synchronously; when the handler fails and no stale cached data
   *   exists, the handler's error is propagated through the returned Observable.
   */
  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    const request = context.switchToHttp().getRequest<CacheRequest>();

    // Handle cache invalidation for write operations.
    const invalidatePatterns = this.reflector.get<string[]>(
      CACHE_INVALIDATE_METADATA,
      context.getHandler(),
    );

    if (invalidatePatterns?.length) {
      return this.handleInvalidation(
        next,
        invalidatePatterns,
        request,
      );
    }

    // Handle caching for GET requests.
    const cacheMetadata = this.reflector.get<CacheMetadata>(
      CACHE_KEY_METADATA,
      context.getHandler(),
    );

    if (request.method === 'GET' && cacheMetadata) {
      return this.handleCaching(
        next,
        cacheMetadata,
        request,
        context,
      );
    }

    return next.handle();
  }

  /**
   * Retrieves cached responses or executes the request handler.
   */
  private handleCaching(
    next: CallHandler,
    cacheMetadata: CacheMetadata,
    request: CacheRequest,
    context: ExecutionContext,
  ): Observable<unknown> {
    const cacheKey = this.generateCacheKey(
      cacheMetadata.key,
      request,
      context,
    );

    return from(this.cacheService.get(cacheKey)).pipe(
      catchError((error: unknown) => {
        // Continue without caching when cache retrieval fails.
        this.logger.error(
          `Cache get failed for ${cacheKey}: ${this.getErrorMessage(error)}`,
        );

        return of(null);
      }),

      switchMap((cached) => {
        if (cached !== null) {
          this.logger.debug(`Cache hit: ${cacheKey}`);
          return of(cached);
        }

        this.logger.debug(`Cache miss: ${cacheKey}`);

        return next.handle().pipe(
          tap((data) => {
            // Cache the successful response without blocking it.
            this.cacheService
              .set(cacheKey, data, { ttl: cacheMetadata.ttl })
              .catch((error: unknown) => {
                this.logger.error(
                  `Failed to cache response for ${cacheKey}: ${this.getErrorMessage(error)}`,
                );
              });
          }),

          catchError((error: unknown) =>
            this.getStaleCache(cacheKey, error),
          ),
        );
      }),
    );
  }

  /**
   * Attempts to retrieve stale cached data when request processing fails.
   */
  private getStaleCache(
    cacheKey: string,
    originalError: unknown,
  ): Observable<unknown> {
    return from(this.cacheService.get(cacheKey)).pipe(
      switchMap((stale) => {
        if (stale !== null) {
          this.logger.warn(
            `Returning stale data for ${cacheKey} due to request failure`,
          );

          return of(stale);
        }

        return throwError(() => originalError);
      }),

      catchError(() => {
        // Preserve the original handler error if stale retrieval fails.
        return throwError(() => originalError);
      }),
    );
  }

  /**
   * Invalidates matching cache entries after successful write operations.
   */
  private handleInvalidation(
    next: CallHandler,
    patterns: string[],
    request: CacheRequest,
  ): Observable<unknown> {
    return next.handle().pipe(
      concatMap((response) =>
        from(this.invalidateCachePatterns(patterns, request)).pipe(
          map(() => response),
        ),
      ),
    );
  }

  /**
   * Clears all cache entries matching the configured patterns.
   */
  private async invalidateCachePatterns(
    patterns: string[],
    request: CacheRequest,
  ): Promise<void> {
    for (const pattern of patterns) {
      const resolvedPattern = this.generateCacheKey(
        pattern,
        request,
        null,
      );

      try {
        const count = await this.cacheService.clearPattern(
          resolvedPattern,
        );

        if (count > 0) {
          this.logger.log(
            `Invalidated ${count} cache keys matching pattern: ${resolvedPattern}`,
          );
        }
      } catch (error: unknown) {
        // Cache invalidation failures should not fail successful requests.
        this.logger.error(
          `Failed to invalidate cache pattern ${resolvedPattern}: ${this.getErrorMessage(error)}`,
        );
      }
    }
  }

  /**
   * Generates cache keys using route parameters, query parameters,
   * authenticated user information, and available request arguments.
   */
  private generateCacheKey(
    template: string,
    request: CacheRequest,
    context: ExecutionContext | null,
  ): string {
    let key = template;

    // Replace route parameters.
    if (request.params) {
      key = this.replacePlaceholders(key, request.params);
    }

    // Replace query parameters.
    if (request.query) {
      key = this.replacePlaceholders(key, request.query);
    }

    // Replace authenticated user identifiers.
    const userId = request.user?.id ?? request.user?.userId;

    if (userId !== undefined && userId !== null) {
      key = key
        .replace(/:userId/g, String(userId))
        .replace(/{userId}/g, String(userId));
    }

    // Replace values from available execution arguments.
    if (context) {
      const args = context.getArgs();

      for (const arg of args) {
        if (arg && typeof arg === 'object' && !Array.isArray(arg)) {
          key = this.replacePlaceholders(
            key,
            arg as Record<string, unknown>,
          );
        }
      }
    }

    return key;
  }

  /**
   * Replaces named placeholders in a cache key template.
   */
  private replacePlaceholders(
    template: string,
    values: Record<string, unknown>,
  ): string {
    let key = template;

    for (const [param, value] of Object.entries(values)) {
      if (value === undefined || value === null) {
        continue;
      }

      const replacement = String(value);

      key = key
        .replace(new RegExp(`:${param}`, 'g'), replacement)
        .replace(new RegExp(`\\{${param}\\}`, 'g'), replacement);
    }

    return key;
  }

  /**
   * Extracts a readable message from an unknown error.
   */
  private getErrorMessage(error: unknown): string {
    return error instanceof Error
      ? error.message
      : String(error);
  }
}
