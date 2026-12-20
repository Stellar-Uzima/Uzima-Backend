import { withSlowQueryLogging } from './slow-query-logger.util';

describe('slow-query-logger.util', () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /**
   * Controls Date.now so the measured duration is deterministic:
   * the first call (start) returns 0, the second call (end) returns durationMs.
   */
  const mockDuration = (durationMs: number) => {
    jest.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValue(durationMs);
  };

  describe('withSlowQueryLogging', () => {
    it('returns the query result and does not log when the query is under the threshold', async () => {
      mockDuration(50);
      const query = jest.fn().mockResolvedValue([{ id: 1 }]);

      const result = await withSlowQueryLogging('findUsers', query, 200);

      expect(result).toEqual([{ id: 1 }]);
      expect(query).toHaveBeenCalledTimes(1);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('logs a warning when the query exceeds the threshold', async () => {
      mockDuration(350);

      const result = await withSlowQueryLogging('searchRecords', async () => 'ok', 200);

      expect(result).toBe('ok');
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        '[slow-query] searchRecords took 350ms (threshold 200ms)'
      );
    });

    it('uses the default threshold of 200ms when none is provided', async () => {
      mockDuration(250);

      await withSlowQueryLogging('defaultThreshold', async () => 'ok');

      expect(warnSpy).toHaveBeenCalledWith(
        '[slow-query] defaultThreshold took 250ms (threshold 200ms)'
      );
    });

    it('does not log when the default threshold is not exceeded', async () => {
      mockDuration(150);

      await withSlowQueryLogging('defaultThreshold', async () => 'ok');

      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('does not log when the duration is exactly equal to the threshold (boundary)', async () => {
      mockDuration(200);

      await withSlowQueryLogging('boundary', async () => 'ok', 200);

      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('logs when the duration is one millisecond over the threshold (boundary)', async () => {
      mockDuration(201);

      await withSlowQueryLogging('boundary', async () => 'ok', 200);

      expect(warnSpy).toHaveBeenCalledWith('[slow-query] boundary took 201ms (threshold 200ms)');
    });

    it('returns null results unchanged', async () => {
      mockDuration(10);

      const result = await withSlowQueryLogging<null>('nullResult', async () => null, 200);

      expect(result).toBeNull();
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('returns undefined results unchanged', async () => {
      mockDuration(10);

      const result = await withSlowQueryLogging<undefined>(
        'undefinedResult',
        async () => undefined,
        200
      );

      expect(result).toBeUndefined();
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('handles an empty label and an empty array result', async () => {
      mockDuration(500);

      const result = await withSlowQueryLogging('', async () => [], 200);

      expect(result).toEqual([]);
      expect(warnSpy).toHaveBeenCalledWith('[slow-query]  took 500ms (threshold 200ms)');
    });

    it('logs every query when the threshold is 0 (boundary)', async () => {
      mockDuration(1);

      await withSlowQueryLogging('zeroThreshold', async () => 'ok', 0);

      expect(warnSpy).toHaveBeenCalledWith('[slow-query] zeroThreshold took 1ms (threshold 0ms)');
    });

    it('rethrows errors from the query', async () => {
      mockDuration(10);
      const error = new Error('query failed');

      await expect(
        withSlowQueryLogging(
          'failing',
          async () => {
            throw error;
          },
          200
        )
      ).rejects.toThrow('query failed');
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('still logs a slow query when the query rejects', async () => {
      mockDuration(400);

      await expect(
        withSlowQueryLogging(
          'slowFailure',
          async () => {
            throw new Error('timeout');
          },
          200
        )
      ).rejects.toThrow('timeout');
      expect(warnSpy).toHaveBeenCalledWith('[slow-query] slowFailure took 400ms (threshold 200ms)');
    });
  });
});
