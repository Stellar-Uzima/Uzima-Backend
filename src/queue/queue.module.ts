import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bull';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { redisConfig } from '../config/redis.config';
import {
  BACKGROUND_DEAD_LETTER_QUEUE,
  REWARD_QUEUE,
  NOTIFICATION_QUEUE,
  TASK_VERIFICATION_QUEUE,
  PROOF_VERIFICATION_QUEUE,
  USER_ACTIVITY_QUEUE,
  DATA_PROCESSING_QUEUE,
  REWARD_DEAD_LETTER_QUEUE,
} from './queue.constants';
import {
  buildBullBackoffOptions,
  calculateRetryDelay,
  CUSTOM_BACKOFF_STRATEGY,
  DEFAULT_RETRY_POLICY,
  resolveRetryPolicy,
} from './queue-policy';

@Module({
  imports: [
    BullModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => {
        const redisConfigObj = redisConfig(configService);

        return {
          redis: {
            host: redisConfigObj.host,
            port: redisConfigObj.port,
            password: redisConfigObj.password,
            db: redisConfigObj.db,
            tls: redisConfigObj.tls ? {} : undefined,
          },
          defaultJobOptions: {
            attempts: DEFAULT_RETRY_POLICY.maxAttempts,
            backoff: buildBullBackoffOptions(DEFAULT_RETRY_POLICY),
            removeOnComplete: true,
            removeOnFail: false,
          },
          settings: {
            backoffStrategies: {
              [CUSTOM_BACKOFF_STRATEGY]: (
                attemptsMade: number,
                _error: Error,
                options?: {
                  delay?: number;
                  strategy?: 'fixed' | 'exponential';
                  maxDelayMs?: number;
                  jitterRatio?: number;
                }
              ) =>
                calculateRetryDelay(
                  attemptsMade,
                  resolveRetryPolicy({
                    baseDelayMs: options?.delay,
                    strategy: options?.strategy,
                    maxDelayMs: options?.maxDelayMs,
                    jitterRatio: options?.jitterRatio,
                  })
                ),
            },
          },
          prefix: 'uzima', // Redis key prefix
        };
      },
      inject: [ConfigService],
    }),
    // Register individual queues
    BullModule.registerQueue({
      name: REWARD_QUEUE,
      limiter: {
        max: 100, // max 100 jobs processed per duration
        duration: 1000, // per 1000ms (1 second)
      },
    }),
    BullModule.registerQueue({
      name: NOTIFICATION_QUEUE,
      limiter: {
        max: 50,
        duration: 1000,
      },
    }),
    BullModule.registerQueue({
      name: TASK_VERIFICATION_QUEUE,
      limiter: {
        max: 30,
        duration: 1000,
      },
    }),
    BullModule.registerQueue({
      name: PROOF_VERIFICATION_QUEUE,
      limiter: {
        max: 50,
        duration: 1000,
      },
    }),
    BullModule.registerQueue({
      name: USER_ACTIVITY_QUEUE,
      limiter: {
        max: 200,
        duration: 1000,
      },
    }),
    BullModule.registerQueue({
      name: DATA_PROCESSING_QUEUE,
      limiter: {
        max: 25,
        duration: 1000,
      },
    }),
    // Dead Letter Queue for failed reward jobs - no limiter, all failed jobs go here
    BullModule.registerQueue({
      name: REWARD_DEAD_LETTER_QUEUE,
    }),
    BullModule.registerQueue({
      name: BACKGROUND_DEAD_LETTER_QUEUE,
      defaultJobOptions: {
        removeOnComplete: false,
        removeOnFail: false,
      },
    }),
  ],
  exports: [BullModule],
})
export class QueueModule {}
