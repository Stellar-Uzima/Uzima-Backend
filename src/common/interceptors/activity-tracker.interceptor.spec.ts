import { CallHandler, ExecutionContext, Logger } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { firstValueFrom } from 'rxjs';

const redisMock = {
  exists: jest.fn(),
  setex: jest.fn(),
};

jest.mock('ioredis', () => jest.fn().mockImplementation(() => redisMock));
jest.mock('../../config/redis.config', () => ({
  redisConfig: jest.fn().mockReturnValue({ host: 'localhost', port: 6379 }),
  getRedisUrl: jest.fn().mockReturnValue('redis://localhost:6379'),
}));

import { ActivityTrackerInterceptor } from './activity-tracker.interceptor';

describe('ActivityTrackerInterceptor', () => {
  let interceptor: ActivityTrackerInterceptor;
  let usersService: { updateLastActiveAt: jest.Mock };
  let configService: { get: jest.Mock };

  const createContext = (user?: { id?: string } | undefined) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ user }),
      }),
    }) as unknown as ExecutionContext;

  const createCallHandler = (result: any = { ok: true }): CallHandler => ({
    handle: () => of(result),
  });

  // The tracking is deliberately fire-and-forget: intercept() returns the handler
  // observable without waiting for Redis or the database. Let the queued microtasks
  // and the resolved Redis promises run before asserting on them.
  const flushTracking = () =>
    new Promise<void>((resolve) => setImmediate(resolve));

  beforeEach(() => {
    jest.clearAllMocks();
    usersService = { updateLastActiveAt: jest.fn().mockResolvedValue(undefined) };
    configService = { get: jest.fn().mockReturnValue(undefined) };
    redisMock.exists.mockResolvedValue(0);
    redisMock.setex.mockResolvedValue('OK');

    interceptor = new ActivityTrackerInterceptor(
      configService as any,
      usersService as any,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should be defined', () => {
    expect(interceptor).toBeDefined();
  });

  describe('intercept - normal path', () => {
    it('returns the handler result unchanged', async () => {
      const payload = { data: 'handler-result' };
      const context = createContext({ id: 'user-1' });
      const next: CallHandler = { handle: () => of(payload) };

      const result = await firstValueFrom(interceptor.intercept(context, next));

      expect(result).toEqual(payload);
    });

    it('tracks activity for the authenticated user on the first request', async () => {
      redisMock.exists.mockResolvedValue(0);
      const context = createContext({ id: 'user-1' });
      const next = createCallHandler();

      await firstValueFrom(interceptor.intercept(context, next));
      await flushTracking();

      expect(redisMock.exists).toHaveBeenCalledWith('activity:user-1');
      expect(redisMock.setex).toHaveBeenCalledWith(
        'activity:user-1',
        300,
        'active',
      );
      expect(usersService.updateLastActiveAt).toHaveBeenCalledWith('user-1');
    });

    it('still tracks activity when the handler itself fails', async () => {
      redisMock.exists.mockResolvedValue(0);
      const context = createContext({ id: 'user-2' });
      const next: CallHandler = {
        handle: () => throwError(() => new Error('handler boom')),
      };

      await expect(
        firstValueFrom(interceptor.intercept(context, next)),
      ).rejects.toThrow('handler boom');
      await flushTracking();

      expect(redisMock.setex).toHaveBeenCalledWith(
        'activity:user-2',
        300,
        'active',
      );
      expect(usersService.updateLastActiveAt).toHaveBeenCalledWith('user-2');
    });
  });

  describe('intercept - debounce path', () => {
    it('skips the update while the debounce key is still set', async () => {
      redisMock.exists.mockResolvedValue(1);
      const context = createContext({ id: 'user-1' });
      const next = createCallHandler();

      await firstValueFrom(interceptor.intercept(context, next));
      await flushTracking();

      expect(redisMock.exists).toHaveBeenCalledWith('activity:user-1');
      expect(redisMock.setex).not.toHaveBeenCalled();
      expect(usersService.updateLastActiveAt).not.toHaveBeenCalled();
    });
  });

  describe('intercept - unauthenticated requests', () => {
    it('does not touch redis when there is no user on the request', async () => {
      const context = createContext(undefined);
      const next = createCallHandler();

      const result = await firstValueFrom(
        interceptor.intercept(context, next),
      );
      await flushTracking();

      expect(result).toEqual({ ok: true });
      expect(redisMock.exists).not.toHaveBeenCalled();
      expect(redisMock.setex).not.toHaveBeenCalled();
      expect(usersService.updateLastActiveAt).not.toHaveBeenCalled();
    });

    it('does not touch redis when the user has no id', async () => {
      const context = createContext({});
      const next = createCallHandler();

      await firstValueFrom(interceptor.intercept(context, next));
      await flushTracking();

      expect(redisMock.exists).not.toHaveBeenCalled();
      expect(usersService.updateLastActiveAt).not.toHaveBeenCalled();
    });
  });

  describe('intercept - edge and error paths', () => {
    it('logs and swallows a redis failure so the request still succeeds', async () => {
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      redisMock.exists.mockRejectedValue(new Error('redis down'));
      const context = createContext({ id: 'user-3' });
      const next = createCallHandler({ ok: 'still-delivered' });

      const result = await firstValueFrom(
        interceptor.intercept(context, next),
      );
      await flushTracking();

      expect(result).toEqual({ ok: 'still-delivered' });
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to track activity for user user-3'),
      );
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('redis down'),
      );
      expect(usersService.updateLastActiveAt).not.toHaveBeenCalled();
    });

    it('logs a database failure from updateLastActiveAt without failing the request', async () => {
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      redisMock.exists.mockResolvedValue(0);
      usersService.updateLastActiveAt.mockRejectedValue(
        new Error('db unreachable'),
      );
      const context = createContext({ id: 'user-4' });
      const next = createCallHandler({ ok: 'delivered' });

      const result = await firstValueFrom(
        interceptor.intercept(context, next),
      );
      await flushTracking();

      expect(result).toEqual({ ok: 'delivered' });
      expect(redisMock.setex).toHaveBeenCalledWith(
        'activity:user-4',
        300,
        'active',
      );
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to track activity for user user-4'),
      );
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('db unreachable'),
      );
    });
  });
});
