import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  CacheInvalidationEvent,
  CacheInvalidationService,
} from './cache-invalidation.service';
import { CacheService } from './cache.service';

describe('CacheInvalidationService', () => {
  let service: CacheInvalidationService;

  let cacheServiceMock: {
    clearPattern: jest.Mock;
    del: jest.Mock;
    invalidateLeaderboardCache: jest.Mock;
  };
  let eventEmitterMock: {
    on: jest.Mock;
    emit: jest.Mock;
  };

  /** Collect the handlers registered during construction, keyed by event name. */
  let registeredHandlers: Map<string, (...args: any[]) => void>;

  beforeEach(() => {
    jest.clearAllMocks();

    // Silence the Nest logger during tests
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    cacheServiceMock = {
      clearPattern: jest.fn().mockResolvedValue(0),
      del: jest.fn().mockResolvedValue(undefined),
      invalidateLeaderboardCache: jest.fn().mockResolvedValue(0),
    };

    registeredHandlers = new Map();
    eventEmitterMock = {
      on: jest.fn((event: string, handler: (...args: any[]) => void) => {
        registeredHandlers.set(event, handler);
        return eventEmitterMock as unknown as EventEmitter2;
      }),
      emit: jest.fn().mockReturnValue(true),
    };

    service = new CacheInvalidationService(
      cacheServiceMock as unknown as CacheService,
      eventEmitterMock as unknown as EventEmitter2,
    );
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Constructor: event listener registration
  // ──────────────────────────────────────────────────────────────────────────
  describe('constructor (event listener registration)', () => {
    it('registers a listener for every cache invalidation event', () => {
      const expectedEvents: string[] = Object.values(CacheInvalidationEvent);

      expect(eventEmitterMock.on).toHaveBeenCalledTimes(expectedEvents.length);
      for (const event of expectedEvents) {
        expect(eventEmitterMock.on).toHaveBeenCalledWith(event, expect.any(Function));
      }
    });

    it('registers each distinct event exactly once', () => {
      const registeredEvents = eventEmitterMock.on.mock.calls.map(call => call[0]);
      const uniqueEvents = new Set(registeredEvents);

      expect(registeredEvents.length).toBe(uniqueEvents.size);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // invalidateUserCache
  // ──────────────────────────────────────────────────────────────────────────
  describe('invalidateUserCache', () => {
    it('clears all user-related cache patterns for the given user', async () => {
      cacheServiceMock.clearPattern.mockResolvedValue(2);

      await service.invalidateUserCache('user-123');

      expect(cacheServiceMock.clearPattern).toHaveBeenCalledTimes(5);
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('user:user-123:*');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('user:profile:user-123');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('user:activity:user-123:*');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('tasks:user:user-123:*');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('health-profile:user-123:*');
    });

    it('swallows errors from clearPattern instead of throwing', async () => {
      cacheServiceMock.clearPattern.mockRejectedValue(new Error('redis down'));

      await expect(service.invalidateUserCache('user-123')).resolves.toBeUndefined();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // invalidateTaskCache
  // ──────────────────────────────────────────────────────────────────────────
  describe('invalidateTaskCache', () => {
    it('clears the user task-list cache patterns', async () => {
      cacheServiceMock.clearPattern.mockResolvedValue(1);

      await service.invalidateTaskCache('user-456');

      expect(cacheServiceMock.clearPattern).toHaveBeenCalledTimes(2);
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('tasks:user:user-456:*');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('tasks:list:user-456:*');
    });

    it('swallows errors from clearPattern instead of throwing', async () => {
      cacheServiceMock.clearPattern.mockRejectedValue(new Error('redis down'));

      await expect(service.invalidateTaskCache('user-456')).resolves.toBeUndefined();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // invalidateTaskDetail
  // ──────────────────────────────────────────────────────────────────────────
  describe('invalidateTaskDetail', () => {
    it('deletes the task key and clears its dependent pattern', async () => {
      await service.invalidateTaskDetail('task-789');

      expect(cacheServiceMock.del).toHaveBeenCalledTimes(1);
      expect(cacheServiceMock.del).toHaveBeenCalledWith('task:task-789');

      expect(cacheServiceMock.clearPattern).toHaveBeenCalledTimes(1);
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('task:task-789:*');
    });

    it('swallows errors from the cache service instead of throwing', async () => {
      cacheServiceMock.del.mockRejectedValue(new Error('del failed'));

      await expect(service.invalidateTaskDetail('task-789')).resolves.toBeUndefined();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // invalidateLeaderboardCache
  // ──────────────────────────────────────────────────────────────────────────
  describe('invalidateLeaderboardCache', () => {
    it('delegates to the cache service with the "leaderboard:*" pattern', async () => {
      cacheServiceMock.invalidateLeaderboardCache.mockResolvedValue(3);

      await service.invalidateLeaderboardCache();

      expect(cacheServiceMock.invalidateLeaderboardCache).toHaveBeenCalledTimes(1);
      expect(cacheServiceMock.invalidateLeaderboardCache).toHaveBeenCalledWith('leaderboard:*');
    });

    it('swallows errors from the cache service instead of throwing', async () => {
      cacheServiceMock.invalidateLeaderboardCache.mockRejectedValue(new Error('redis down'));

      await expect(service.invalidateLeaderboardCache()).resolves.toBeUndefined();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // invalidateHealthProfileCache
  // ──────────────────────────────────────────────────────────────────────────
  describe('invalidateHealthProfileCache', () => {
    it('clears the health profile cache patterns for the given user', async () => {
      cacheServiceMock.clearPattern.mockResolvedValue(1);

      await service.invalidateHealthProfileCache('user-abc');

      expect(cacheServiceMock.clearPattern).toHaveBeenCalledTimes(2);
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('health-profile:user-abc:*');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('health-tasks:user:user-abc:*');
    });

    it('swallows errors from clearPattern instead of throwing', async () => {
      cacheServiceMock.clearPattern.mockRejectedValue(new Error('redis down'));

      await expect(
        service.invalidateHealthProfileCache('user-abc'),
      ).resolves.toBeUndefined();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // invalidatePatterns
  // ──────────────────────────────────────────────────────────────────────────
  describe('invalidatePatterns', () => {
    it('clears every pattern and returns the total number of invalidated entries', async () => {
      cacheServiceMock.clearPattern.mockImplementation(async (pattern: string) => {
        if (pattern === 'a:*') return 2;
        if (pattern === 'b:*') return 3;
        return 0;
      });

      const total = await service.invalidatePatterns(['a:*', 'b:*']);

      expect(cacheServiceMock.clearPattern).toHaveBeenCalledTimes(2);
      expect(total).toBe(5);
    });

    it('continues over failing patterns and still returns the successful count', async () => {
      cacheServiceMock.clearPattern
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValueOnce(4);

      const total = await service.invalidatePatterns(['bad:*', 'good:*']);

      expect(total).toBe(4);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // emitEvent
  // ──────────────────────────────────────────────────────────────────────────
  describe('emitEvent', () => {
    it('emits the given cache invalidation event with its payload', () => {
      const payload = { userId: 'user-1' };

      service.emitEvent(CacheInvalidationEvent.USER_UPDATED, payload);

      expect(eventEmitterMock.emit).toHaveBeenCalledTimes(1);
      expect(eventEmitterMock.emit).toHaveBeenCalledWith('user.updated', payload);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Event listener wiring: registered handlers trigger invalidation
  // ──────────────────────────────────────────────────────────────────────────
  describe('event listener wiring', () => {
    /** Fire a registered handler, then flush pending microtasks so async
     * invalidation methods (which the handler does not await) complete. */
    const fire = async (event: CacheInvalidationEvent, payload?: any) => {
      const handler = registeredHandlers.get(event as string);
      expect(handler).toBeDefined();
      handler!(payload);
      await new Promise<void>(resolve => setImmediate(resolve));
    };

    it('invalidates user cache on USER_UPDATED', async () => {
      await fire(CacheInvalidationEvent.USER_UPDATED, { userId: 'u1' });

      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('user:u1:*');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('user:profile:u1');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('health-profile:u1:*');
    });

    it('invalidates user cache on USER_DELETED', async () => {
      await fire(CacheInvalidationEvent.USER_DELETED, { userId: 'u2' });

      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('user:u2:*');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('user:activity:u2:*');
    });

    it('invalidates task cache on TASK_CREATED', async () => {
      await fire(CacheInvalidationEvent.TASK_CREATED, { userId: 'u3' });

      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('tasks:user:u3:*');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('tasks:list:u3:*');
    });

    it('invalidates task cache and task detail on TASK_UPDATED', async () => {
      await fire(CacheInvalidationEvent.TASK_UPDATED, { userId: 'u4', taskId: 't4' });

      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('tasks:user:u4:*');
      expect(cacheServiceMock.del).toHaveBeenCalledWith('task:t4');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('task:t4:*');
    });

    it('invalidates task cache and task detail on TASK_DELETED', async () => {
      await fire(CacheInvalidationEvent.TASK_DELETED, { userId: 'u5', taskId: 't5' });

      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('tasks:user:u5:*');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('tasks:list:u5:*');
      expect(cacheServiceMock.del).toHaveBeenCalledWith('task:t5');
    });

    it('invalidates task cache, task detail, and the leaderboard on TASK_COMPLETED', async () => {
      await fire(CacheInvalidationEvent.TASK_COMPLETED, { userId: 'u6', taskId: 't6' });

      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('tasks:user:u6:*');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('tasks:list:u6:*');
      expect(cacheServiceMock.del).toHaveBeenCalledWith('task:t6');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('task:t6:*');
      expect(cacheServiceMock.invalidateLeaderboardCache).toHaveBeenCalledWith('leaderboard:*');
    });

    it('invalidates the leaderboard on LEADERBOARD_UPDATED', async () => {
      await fire(CacheInvalidationEvent.LEADERBOARD_UPDATED);
      expect(cacheServiceMock.invalidateLeaderboardCache).toHaveBeenCalledWith('leaderboard:*');
    });

    it('invalidates health profile cache on HEALTH_PROFILE_UPDATED', async () => {
      await fire(CacheInvalidationEvent.HEALTH_PROFILE_UPDATED, { userId: 'u7' });

      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('health-profile:u7:*');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('health-tasks:user:u7:*');
    });

    it('invalidates user cache and the leaderboard on REWARD_GRANTED', async () => {
      await fire(CacheInvalidationEvent.REWARD_GRANTED, { userId: 'u8' });

      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('user:u8:*');
      expect(cacheServiceMock.invalidateLeaderboardCache).toHaveBeenCalledWith('leaderboard:*');
    });

    it('invalidates user cache for both the referee and referrer on REFERRAL_USED', async () => {
      await fire(CacheInvalidationEvent.REFERRAL_USED, { userId: 'u9', referrerId: 'u10' });

      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('user:u9:*');
      expect(cacheServiceMock.clearPattern).toHaveBeenCalledWith('user:u10:*');
    });
  });
});
