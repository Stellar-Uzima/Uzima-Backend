import { QueueService } from './queue.service';
import {
  BACKGROUND_DEAD_LETTER_QUEUE,
  REWARD_QUEUE,
  NOTIFICATION_QUEUE,
  TASK_VERIFICATION_QUEUE,
  PROOF_VERIFICATION_QUEUE,
  USER_ACTIVITY_QUEUE,
  DATA_PROCESSING_QUEUE,
  REWARD_DEAD_LETTER_QUEUE,
  BULK_TASK_ASSIGNMENT_JOB,
} from '../../queue/queue.constants';
import {
  DEFAULT_BACKOFF_MS,
  DEFAULT_JOB_ATTEMPTS,
  CUSTOM_BACKOFF_STRATEGY,
} from '../../queue/queue-policy';

describe('QueueService', () => {
  let queueService: QueueService;
  let queues: Record<string, any>;
  let deadLetterQueue: any;
  let backgroundDeadLetterQueue: any;

  const makeMockQueue = () => ({
    add: jest.fn(),
    getJob: jest.fn(),
    getWaiting: jest.fn().mockResolvedValue([]),
    getWaitingCount: jest.fn().mockResolvedValue(0),
    getActive: jest.fn().mockResolvedValue([]),
    getCompleted: jest.fn().mockResolvedValue([]),
    getFailed: jest.fn().mockResolvedValue([]),
    getDelayed: jest.fn().mockResolvedValue([]),
    getPausedCount: jest.fn().mockResolvedValue(0),
    getJobs: jest.fn().mockResolvedValue([]),
    pause: jest.fn(),
    resume: jest.fn(),
    clean: jest.fn(),
    on: jest.fn(),
  });

  beforeEach(() => {
    deadLetterQueue = makeMockQueue();
    backgroundDeadLetterQueue = makeMockQueue();
    queues = {
      [REWARD_QUEUE]: makeMockQueue(),
      [NOTIFICATION_QUEUE]: makeMockQueue(),
      [TASK_VERIFICATION_QUEUE]: makeMockQueue(),
      [PROOF_VERIFICATION_QUEUE]: makeMockQueue(),
      [USER_ACTIVITY_QUEUE]: makeMockQueue(),
      [DATA_PROCESSING_QUEUE]: makeMockQueue(),
      [REWARD_DEAD_LETTER_QUEUE]: deadLetterQueue,
      [BACKGROUND_DEAD_LETTER_QUEUE]: backgroundDeadLetterQueue,
    };

    // @ts-ignore - constructor injection in tests
    queueService = new QueueService(
      queues[REWARD_QUEUE],
      queues[NOTIFICATION_QUEUE],
      queues[TASK_VERIFICATION_QUEUE],
      queues[PROOF_VERIFICATION_QUEUE],
      queues[USER_ACTIVITY_QUEUE],
      queues[DATA_PROCESSING_QUEUE],
      deadLetterQueue,
      backgroundDeadLetterQueue
    );
  });

  it('enqueues bulk task assignment on the data processing queue', async () => {
    const mockQueue = queues[DATA_PROCESSING_QUEUE];
    mockQueue.add.mockResolvedValue({ id: 'bulk-1' });

    const job = await queueService.enqueueBulkTaskAssignment({
      userIds: ['user-1'],
      taskIds: ['task-1'],
      assignedDate: '2026-06-01',
    });

    expect(mockQueue.add).toHaveBeenCalledWith(
      BULK_TASK_ASSIGNMENT_JOB,
      {
        userIds: ['user-1'],
        taskIds: ['task-1'],
        assignedDate: '2026-06-01',
      },
      expect.any(Object)
    );
    expect(job).toEqual({ id: 'bulk-1' });
  });

  it('passes per-job retry policy through to bull add', async () => {
    const mockQueue = queues[NOTIFICATION_QUEUE];
    mockQueue.add.mockResolvedValue({ id: '1' });

    const job = await queueService.addJob(
      NOTIFICATION_QUEUE,
      'reminder',
      { foo: 'bar' },
      {
        retryPolicy: {
          maxAttempts: 5,
          strategy: 'fixed',
          baseDelayMs: 2000,
          maxDelayMs: 5000,
          jitterRatio: 0.1,
        },
      }
    );

    expect(mockQueue.add).toHaveBeenCalledTimes(1);
    const [[name, data, opts]] = mockQueue.add.mock.calls;
    expect(name).toBe('reminder');
    expect(data).toEqual({ foo: 'bar' });
    expect(opts.attempts).toBe(5);
    expect(opts.backoff).toBeDefined();
    expect(opts.backoff.type).toBe(CUSTOM_BACKOFF_STRATEGY);
    expect(opts.backoff.delay).toBe(2000);
    expect(opts.backoff.strategy).toBe('fixed');
    expect(opts.backoff.maxDelayMs).toBe(5000);
    expect(opts.backoff.jitterRatio).toBe(0.1);
    expect(opts.removeOnFail).toBe(false);
    expect(job).toEqual({ id: '1' });
  });

  it('falls back to the shared retry policy when no options are given', async () => {
    const mockQueue = queues[NOTIFICATION_QUEUE];
    mockQueue.add.mockResolvedValue({ id: 'n1' });

    await queueService.addJob(NOTIFICATION_QUEUE, 'reminder', {});

    const [, , opts] = mockQueue.add.mock.calls[0];
    expect(opts.attempts).toBe(DEFAULT_JOB_ATTEMPTS);
    expect(opts.backoff).toMatchObject({
      type: CUSTOM_BACKOFF_STRATEGY,
      delay: DEFAULT_BACKOFF_MS,
      strategy: 'exponential',
    });
  });

  it('records a classified root cause when moving a job to the dead letter queue', async () => {
    const job = {
      id: 'job-9',
      name: 'data-export',
      data: { userId: 'u1' },
      failedReason: 'connect ECONNREFUSED 127.0.0.1:6379',
      attemptsMade: 3,
      opts: { attempts: 3 },
      timestamp: 111,
      remove: jest.fn().mockResolvedValue(undefined),
    };
    queues[DATA_PROCESSING_QUEUE].getJob.mockResolvedValue(job);
    backgroundDeadLetterQueue.add.mockResolvedValue({ id: 'dl-1' });

    await queueService.moveToDeadLetter(DATA_PROCESSING_QUEUE, 'job-9');

    expect(backgroundDeadLetterQueue.add).toHaveBeenCalledTimes(1);
    const [name, record, opts] = backgroundDeadLetterQueue.add.mock.calls[0];
    expect(name).toBe('failed-job');
    expect(record).toMatchObject({
      originalQueue: DATA_PROCESSING_QUEUE,
      originalJobId: 'job-9',
      originalJobName: 'data-export',
      failedReason: 'Job failed because a dependency was unreachable.',
      failureCategory: 'network',
      errorCode: 'ECONNREFUSED',
      attemptsMade: 3,
      maxAttempts: 3,
    });
    expect(record).not.toHaveProperty('originalData');
    expect(record).not.toHaveProperty('stacktrace');
    expect(opts).toMatchObject({
      jobId: expect.stringMatching(/^dead-letter-/),
      removeOnComplete: false,
      removeOnFail: false,
    });
    expect(job.remove).toHaveBeenCalledTimes(1);
  });

  it('does not send reward jobs through the generic dead letter queue', async () => {
    await expect(
      queueService.moveToDeadLetter(REWARD_QUEUE, 'reward-1')
    ).rejects.toThrow(`Cannot use the generic dead-letter queue for ${REWARD_QUEUE}`);

    expect(queues[REWARD_QUEUE].getJob).not.toHaveBeenCalled();
    expect(backgroundDeadLetterQueue.add).not.toHaveBeenCalled();
  });

  it('reaps only the jobs that have exhausted their attempts', async () => {
    const exhausted = {
      id: 'e1',
      name: 'email-notification',
      data: {},
      failedReason: 'Request timed out',
      attemptsMade: 3,
      opts: { attempts: 3 },
      timestamp: 1,
      remove: jest.fn().mockResolvedValue(undefined),
    };
    const retrying = {
      id: 'r1',
      name: 'email-notification',
      data: {},
      failedReason: 'Request timed out',
      attemptsMade: 1,
      opts: { attempts: 3 },
      timestamp: 1,
      remove: jest.fn().mockResolvedValue(undefined),
    };
    queues[NOTIFICATION_QUEUE].getFailed.mockResolvedValue([exhausted, retrying]);
    queues[NOTIFICATION_QUEUE].getJob.mockResolvedValue(exhausted);
    backgroundDeadLetterQueue.add.mockResolvedValue({ id: 'dl' });

    const result = await queueService.reapExhaustedJobs(NOTIFICATION_QUEUE);

    expect(result).toEqual({ inspected: 2, moved: ['e1'] });
    expect(queues[NOTIFICATION_QUEUE].getJob).toHaveBeenCalledTimes(0);
    expect(backgroundDeadLetterQueue.add).toHaveBeenCalledTimes(1);
  });

  it('does not reap reward jobs through the generic dead letter queue', async () => {
    await expect(queueService.reapExhaustedJobs(REWARD_QUEUE)).rejects.toThrow(
      `Cannot reap exhausted jobs from ${REWARD_QUEUE}`
    );

    expect(queues[REWARD_QUEUE].getFailed).not.toHaveBeenCalled();
    expect(backgroundDeadLetterQueue.add).not.toHaveBeenCalled();
  });

  it('automatically dead-letters exhausted background jobs with safe context', async () => {
    const job = {
      id: 'mail-1',
      name: 'email-notification',
      failedReason: 'HTTP 429 for patient@example.com token=secret',
      attemptsMade: 3,
      opts: { attempts: 3 },
      timestamp: 100,
      remove: jest.fn().mockResolvedValue(undefined),
    };
    backgroundDeadLetterQueue.add.mockResolvedValue({ id: 'dl' });
    const failedHandler = queues[NOTIFICATION_QUEUE].on.mock.calls[0][1];

    failedHandler(job, new Error(job.failedReason));
    await new Promise<void>((resolve) => setImmediate(resolve));

    const [, record] = backgroundDeadLetterQueue.add.mock.calls[0];
    expect(record).toMatchObject({
      originalQueue: NOTIFICATION_QUEUE,
      originalJobId: 'mail-1',
      failureCategory: 'rate-limit',
      errorCode: 'HTTP_429',
      failedReason: 'Job failed because a dependency rate-limited the request.',
      attemptsMade: 3,
      maxAttempts: 3,
    });
    expect(JSON.stringify(record)).not.toMatch(/patient@example|secret/);
    expect(job.remove).toHaveBeenCalledTimes(1);
  });

  it('lists only safe dead-letter context for administrative review', async () => {
    backgroundDeadLetterQueue.getWaiting.mockResolvedValue([
      {
        id: 'dl-1',
        data: {
          originalQueue: NOTIFICATION_QUEUE,
          originalJobId: 'mail-1',
          originalJobName: 'email-notification',
          failedReason: 'Job failed because a dependency was unreachable.',
          failureCategory: 'network',
          errorCode: 'ECONNRESET',
          attemptsMade: 3,
          maxAttempts: 3,
          timestamp: 100,
          failedAt: 200,
          secret: 'must not be exposed',
          originalData: { email: 'patient@example.com' },
          stacktrace: ['secret'],
        },
      },
    ]);
    backgroundDeadLetterQueue.getWaitingCount.mockResolvedValue(1);

    const result = await queueService.listDeadLetters(1, 10);

    expect(backgroundDeadLetterQueue.getWaiting).toHaveBeenCalledWith(0, 9);
    expect(result).toMatchObject({
      page: 1,
      limit: 10,
      total: 1,
      data: [
        {
          originalQueue: NOTIFICATION_QUEUE,
          errorCode: 'ECONNRESET',
          failedAt: 200,
        },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/patient@example|secret|stacktrace/);
  });

  it('groups exhausted and retrying failures by root cause', async () => {
    queues[REWARD_QUEUE].getFailed.mockResolvedValue([
      {
        id: 1,
        name: 'reward-distribution',
        failedReason: 'Request timed out',
        attemptsMade: 3,
        opts: { attempts: 3 },
        finishedOn: 10,
      },
      {
        id: 2,
        name: 'reward-distribution',
        failedReason: 'ETIMEDOUT while calling Stellar',
        attemptsMade: 3,
        opts: { attempts: 3 },
        finishedOn: 11,
      },
      {
        id: '3',
        name: 'reward-distribution',
        failedReason: 'insufficient balance',
        attemptsMade: 1,
        opts: { attempts: 3 },
        finishedOn: 12,
      },
      {
        id: '4',
        name: 'reward-distribution',
        failedReason: undefined,
        attemptsMade: 2,
        opts: undefined,
        finishedOn: undefined,
      },
    ]);

    const report = await queueService.getFailureReport(REWARD_QUEUE);

    expect(queues[REWARD_QUEUE].getFailed).toHaveBeenCalledWith(0, 500);
    expect(report.queue).toBe(REWARD_QUEUE);
    expect(report.total).toBe(4);
    expect(report.exhausted).toBe(2);
    expect(report.retrying).toBe(2);
    expect(report.byCategory).toMatchObject({ timeout: 2, contract: 1, unknown: 1 });
    expect(report.records[0]).toMatchObject({
      id: '1',
      failureCategory: 'timeout',
      exhausted: true,
      failedAt: 10,
      failedReason: 'Job failed because a dependency timed out.',
    });
    expect(report.records[3]).toMatchObject({
      id: '4',
      failedReason: 'Unknown failure',
      maxAttempts: DEFAULT_JOB_ATTEMPTS,
      exhausted: false,
      failedReason: 'Job failed with an unclassified error.',
    });
  });
});
