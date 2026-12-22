import { Logger } from '@nestjs/common';
import { withSlowQueryLogging } from './slow-query-logger.util';

describe('withSlowQueryLogging', () => {
  let warn: jest.SpyInstance;
  let now: jest.SpyInstance;
  let consoleSpies: jest.SpyInstance[];

  /** The next two Date.now() calls: when the query starts and when it ends. */
  const clock = (start: number, end: number) => now.mockReturnValueOnce(start).mockReturnValueOnce(end);

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    now = jest.spyOn(Date, 'now');
    consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      jest.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('warns through the Nest logger when the query is slower than the threshold', async () => {
    clock(1000, 1500);

    await withSlowQueryLogging('search', async () => 'rows');

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[slow-query] search took 500ms (threshold 200ms)');
  });

  it('uses the threshold it is given', async () => {
    clock(0, 80);

    await withSlowQueryLogging('filter', async () => 'rows', 50);

    expect(warn).toHaveBeenCalledWith('[slow-query] filter took 80ms (threshold 50ms)');
  });

  it('stays quiet for a fast query and for one exactly at the threshold', async () => {
    clock(0, 50);
    await withSlowQueryLogging('fast', async () => 'rows');
    clock(0, 200);
    await withSlowQueryLogging('at-threshold', async () => 'rows');

    expect(warn).not.toHaveBeenCalled();
  });

  it('returns what the query returns', async () => {
    clock(0, 10);

    await expect(withSlowQueryLogging('search', async () => ({ rows: 3 }))).resolves.toEqual({ rows: 3 });
  });

  it('still logs, and rethrows, when a slow query fails', async () => {
    clock(0, 300);

    await expect(
      withSlowQueryLogging('search', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(warn).toHaveBeenCalledWith('[slow-query] search took 300ms (threshold 200ms)');
  });

  it('warns one millisecond over the threshold (boundary)', async () => {
    clock(0, 201);

    await withSlowQueryLogging('boundary', async () => 'ok', 200);

    expect(warn).toHaveBeenCalledWith('[slow-query] boundary took 201ms (threshold 200ms)');
  });

  it('returns null and undefined results unchanged', async () => {
    clock(0, 10);
    await expect(withSlowQueryLogging<null>('nullResult', async () => null, 200)).resolves.toBeNull();
    clock(0, 10);
    await expect(
      withSlowQueryLogging<undefined>('undefinedResult', async () => undefined, 200),
    ).resolves.toBeUndefined();

    expect(warn).not.toHaveBeenCalled();
  });

  it('handles an empty label and an empty array result', async () => {
    clock(0, 500);

    await expect(withSlowQueryLogging('', async () => [], 200)).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledWith('[slow-query]  took 500ms (threshold 200ms)');
  });

  it('warns for any positive duration when the threshold is 0 (boundary)', async () => {
    clock(0, 1);

    await withSlowQueryLogging('zeroThreshold', async () => 'ok', 0);

    expect(warn).toHaveBeenCalledWith('[slow-query] zeroThreshold took 1ms (threshold 0ms)');
  });

  it('rethrows without logging when a fast query fails', async () => {
    clock(0, 10);

    await expect(
      withSlowQueryLogging(
        'failing',
        async () => {
          throw new Error('query failed');
        },
        200,
      ),
    ).rejects.toThrow('query failed');

    expect(warn).not.toHaveBeenCalled();
  });

  it('never writes to the console', async () => {
    clock(0, 900);

    await withSlowQueryLogging('search', async () => 'rows');

    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});
