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

  it('never writes to the console', async () => {
    clock(0, 900);

    await withSlowQueryLogging('search', async () => 'rows');

    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});
