import { CallHandler, ConflictException, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
import { IdempotencyInterceptor } from './idempotency.interceptor';

describe('IdempotencyInterceptor', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const NOW = new Date('2026-01-01T00:00:00.000Z');

  const idempotencyService = {
    find: jest.fn(),
    save: jest.fn(),
    deleteById: jest.fn(),
  };
  const response = { status: jest.fn() };
  const next = { handle: jest.fn() };

  const interceptor = new IdempotencyInterceptor(idempotencyService as any);

  const createRequest = (overrides: Record<string, unknown> = {}) => ({
    method: 'POST',
    path: '/orders',
    headers: { 'idempotency-key': 'key-1' },
    query: {},
    body: { amount: 10, currency: 'XLM' },
    user: { id: 'user-1' },
    ...overrides,
  });

  const createContext = (request: unknown) =>
    ({
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
      getHandler: () => () => undefined,
    }) as unknown as ExecutionContext;

  const run = async (request: unknown) =>
    lastValueFrom(await interceptor.intercept(createContext(request), next as CallHandler));

  /** Sends a first request and returns the record the interceptor stored for it. */
  const storeFirstResponse = async () => {
    await run(createRequest());
    const record = { id: 'record-1', ...idempotencyService.save.mock.calls[0][0] };
    jest.clearAllMocks();
    return record;
  };

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers().setSystemTime(NOW);
    idempotencyService.find.mockResolvedValue(null);
    next.handle.mockReturnValue(of({ orderId: 'order-1' }));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    ['the header is missing', { headers: {} }],
    ['the header is blank', { headers: { 'idempotency-key': '   ' } }],
    ['the method does not change data', { method: 'GET' }],
  ])('passes the request straight through when %s', async (_reason, overrides) => {
    await expect(run(createRequest(overrides))).resolves.toEqual({ orderId: 'order-1' });

    expect(next.handle).toHaveBeenCalledTimes(1);
    expect(idempotencyService.find).not.toHaveBeenCalled();
    expect(idempotencyService.save).not.toHaveBeenCalled();
  });

  it('runs the handler and stores the response for a new key', async () => {
    await expect(run(createRequest())).resolves.toEqual({ orderId: 'order-1' });

    expect(idempotencyService.find).toHaveBeenCalledWith('user-1', 'POST', '/orders', 'key-1');
    expect(next.handle).toHaveBeenCalledTimes(1);
    expect(idempotencyService.save).toHaveBeenCalledWith({
      key: 'key-1',
      userId: 'user-1',
      method: 'POST',
      path: '/orders',
      requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      statusCode: 201,
      responseBody: { orderId: 'order-1' },
      expiresAt: new Date(NOW.getTime() + DAY_MS),
    });
  });

  it('replays the stored response when the same request is repeated', async () => {
    const record = await storeFirstResponse();
    idempotencyService.find.mockResolvedValue(record);

    // Same payload with its properties in a different order.
    const repeated = createRequest({ body: { currency: 'XLM', amount: 10 } });

    await expect(run(repeated)).resolves.toEqual({ orderId: 'order-1' });
    expect(response.status).toHaveBeenCalledWith(201);
    expect(next.handle).not.toHaveBeenCalled();
    expect(idempotencyService.save).not.toHaveBeenCalled();
  });

  it('rejects a key that is reused with a different payload', async () => {
    const record = await storeFirstResponse();
    idempotencyService.find.mockResolvedValue(record);

    const changed = createRequest({ body: { amount: 999, currency: 'XLM' } });

    await expect(run(changed)).rejects.toThrow(ConflictException);
    expect(next.handle).not.toHaveBeenCalled();
    expect(idempotencyService.save).not.toHaveBeenCalled();
  });

  it('deletes an expired record and handles the request as new', async () => {
    const record = await storeFirstResponse();
    idempotencyService.find.mockResolvedValue(record);
    jest.setSystemTime(NOW.getTime() + DAY_MS);

    await expect(run(createRequest())).resolves.toEqual({ orderId: 'order-1' });

    expect(idempotencyService.deleteById).toHaveBeenCalledWith('record-1');
    expect(next.handle).toHaveBeenCalledTimes(1);
    expect(idempotencyService.save).toHaveBeenCalledTimes(1);
  });

  it('does not store anything when the handler fails', async () => {
    next.handle.mockReturnValue(throwError(() => new Error('handler failed')));

    await expect(run(createRequest())).rejects.toThrow('handler failed');
    expect(idempotencyService.save).not.toHaveBeenCalled();
  });

  it('still returns the response when storing it fails', async () => {
    idempotencyService.save.mockRejectedValue(new Error('database unavailable'));

    await expect(run(createRequest())).resolves.toEqual({ orderId: 'order-1' });
    expect(idempotencyService.save).toHaveBeenCalledTimes(1);
  });
});
