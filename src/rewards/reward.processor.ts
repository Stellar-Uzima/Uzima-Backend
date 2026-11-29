import { Process, Processor, OnQueueFailed } from '@nestjs/bull';
import { Job } from 'bull';
import { InjectQueue } from '@nestjs/bull';
import { Queue } from 'bull';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Logger, Injectable } from '@nestjs/common';
import {
  REWARD_QUEUE,
  REWARD_DISTRIBUTION_JOB,
  REWARD_DEAD_LETTER_QUEUE,
  REWARD_DEAD_LETTER_JOB,
} from '../queue/queue.constants';
import {
  buildDeadLetterJobId,
  buildSafeErrorContext,
  DEFAULT_JOB_ATTEMPTS,
  FailureCategory,
  isRetryExhausted,
} from '../queue/queue-policy';
import { RewardService } from './reward.service';

interface RewardJobData {
  completionId: string;
  userId: string;
  xlmAmount: number;
}

interface DeadLetterJobData {
  userId: string;
  xlmAmount: number;
  taskCompletionId?: string;
  errorMessage: string;
  /** Classified root cause, so dead letters can be grouped by failure kind. */
  failureCategory?: FailureCategory;
  errorCode?: string;
  jobId?: string;
  attemptsMade: number;
  maxAttempts?: number;
  jobType: string;
  jobData: Record<string, unknown>;
}

@Processor(REWARD_QUEUE)
@Injectable()
export class RewardProcessor {
  private readonly logger = new Logger(RewardProcessor.name);

  constructor(
    private readonly rewardService: RewardService,
    private readonly eventEmitter: EventEmitter2,
    @InjectQueue(REWARD_DEAD_LETTER_QUEUE) private readonly dlq: Queue<DeadLetterJobData>
  ) {}

  @Process({ name: REWARD_DISTRIBUTION_JOB, concurrency: 5 })
  async handleRewardDistribution(job: Job<RewardJobData>) {
    this.logger.log(`Processing job ${job.id} for completion ${job.data.completionId}`);
    const { completionId, userId, xlmAmount } = job.data;
    await this.rewardService.processRewardJob(completionId, userId, xlmAmount);
  }

  @OnQueueFailed()
  async onFailed(job: Job<RewardJobData>, error: Error) {
    const maxAttempts = job.opts.attempts ?? DEFAULT_JOB_ATTEMPTS;
    const errorContext = buildSafeErrorContext(error?.message);

    this.logger.error(
      `Job ${job.id} failed [${errorContext.failureCategory}${errorContext.errorCode ? `/${errorContext.errorCode}` : ''}]. Attempts made: ${job.attemptsMade}/${maxAttempts}`
    );

    // If we've reached max attempts limit, move to dead letter queue
    if (isRetryExhausted(job.attemptsMade, maxAttempts)) {
      // Add to dead letter queue for persistence and admin review. The
      // category is what lets on-call group a burst of failures by root cause
      // instead of reading every stack trace.
      await this.dlq.add(
        REWARD_DEAD_LETTER_JOB,
        {
          userId: job.data.userId,
          xlmAmount: job.data.xlmAmount,
          taskCompletionId: job.data.completionId,
          errorMessage: errorContext.message,
          failureCategory: errorContext.failureCategory,
          errorCode: errorContext.errorCode,
          jobId: job.id?.toString(),
          attemptsMade: job.attemptsMade,
          maxAttempts,
          jobType: REWARD_DISTRIBUTION_JOB,
          jobData: job.data as unknown as Record<string, unknown>,
        },
        {
          jobId: buildDeadLetterJobId(REWARD_QUEUE, job.id?.toString() ?? 'unknown'),
          removeOnComplete: false,
          removeOnFail: false,
        }
      );
      await job.remove();
      await this.rewardService.handleRewardFailure(job.data.completionId);

      // Emit failure event for notification service
      this.eventEmitter.emit('reward.failed', {
        userId: job.data.userId,
        completionId: job.data.completionId,
        error: errorContext.message,
        errorCode: errorContext.errorCode,
      });

      this.logger.warn(
        `Job ${job.id} moved to dead letter queue after ${job.attemptsMade}/${maxAttempts} attempts [${errorContext.failureCategory}${errorContext.errorCode ? `/${errorContext.errorCode}` : ''}]`
      );
    }
  }
}
