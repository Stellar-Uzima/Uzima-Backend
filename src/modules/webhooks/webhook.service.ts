
import {
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { LessThanOrEqual, Repository } from 'typeorm';
import * as crypto from 'crypto';

import {
  WebhookEvent,
  WebhookEventStatus,
} from './entities/webhook-event.entity';

@Injectable()
export class WebhookService {
  private readonly logger = new Logger(WebhookService.name);

  private readonly provider = 'stellar';
  private readonly defaultMaxAttempts = 5;
  private readonly maxRetryDelay = 60 * 60 * 1000;
  private readonly retryBaseDelay = 1000;
  private readonly retryBatchSize = 100;

  constructor(
    @InjectRepository(WebhookEvent)
    private readonly events: Repository<WebhookEvent>,

    private readonly config: ConfigService,
    private readonly emitter: EventEmitter2,
  ) {}

  /**
   * Receives, validates, and processes incoming webhook events.
   */
  async receive(
    rawBody: Buffer,
    signature: string,
    payload: Record<string, unknown>,
  ) {
    this.verifySignature(rawBody, signature);

    const eventId = this.eventId(payload);
    const eventType = String(payload.type || payload.event || 'unknown');

    const existing = await this.events.findOne({
      where: {
        provider: this.provider,
        eventId,
      },
    });

    if (existing) {
      return {
        accepted: true,
        duplicate: true,
        eventId: existing.eventId,
      };
    }

    const event = await this.events.save(
      this.events.create({
        provider: this.provider,
        eventId,
        eventType,
        payload,
        status: WebhookEventStatus.RECEIVED,
        attemptCount: 0,
      }),
    );

    await this.process(event);

    return {
      accepted: true,
      duplicate: false,
      eventId: event.eventId,
    };
  }

  /**
   * Processes webhook events whose retry time has elapsed.
   */
  async retryDue(): Promise<number> {
    const dueEvents = await this.events.find({
      where: {
        status: WebhookEventStatus.RETRYING,
        nextAttemptAt: LessThanOrEqual(new Date()),
      },
      take: this.retryBatchSize,
    });

    for (const event of dueEvents) {
      await this.process(event);
    }

    return dueEvents.length;
  }

  /**
   * Executes webhook processing and handles retry scheduling.
   */
  private async process(event: WebhookEvent): Promise<void> {
    try {
      event.attemptCount += 1;

      await this.events.save(event);

      await this.emitter.emitAsync(
        `webhook.${event.eventType}`,
        event.payload,
      );

      event.status = WebhookEventStatus.PROCESSED;
      event.lastError = null;
      event.nextAttemptAt = null;
    } catch (error: unknown) {
      const message = this.getErrorMessage(error);

      event.lastError = message;

      if (event.attemptCount >= this.getMaxAttempts()) {
        event.status = WebhookEventStatus.FAILED;
        this.logger.error(
          `Webhook ${event.eventId} permanently failed: ${message}`,
        );
      } else {
        event.status = WebhookEventStatus.RETRYING;
        event.nextAttemptAt = new Date(
          Date.now() + this.getRetryDelay(event.attemptCount),
        );

        this.logger.warn(
          `Webhook ${event.eventId} failed. Retry attempt ${event.attemptCount} scheduled.`,
        );
      }
    }

    await this.events.save(event);
  }

  /**
   * Validates the incoming webhook signature.
   */
  private verifySignature(rawBody: Buffer, signature: string): void {
    const secret = this.config.get<string>('STELLAR_WEBHOOK_SECRET');

    if (!secret || !signature) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest();

    const providedSignature = Buffer.from(
      signature.replace(/^sha256=/, ''),
      'hex',
    );

    if (
      providedSignature.length !== expectedSignature.length ||
      !crypto.timingSafeEqual(providedSignature, expectedSignature)
    ) {
      throw new UnauthorizedException('Invalid webhook signature');
    }
  }

  /**
   * Generates or extracts a unique webhook event identifier.
   */
  private eventId(payload: Record<string, unknown>): string {
    const suppliedId =
      payload.id || payload.eventId || payload.event_id;

    if (suppliedId) {
      return String(suppliedId);
    }

    return crypto
      .createHash('sha256')
      .update(JSON.stringify(payload))
      .digest('hex');
  }

  /**
   * Calculates exponential retry delay with a maximum limit.
   */
  private getRetryDelay(attemptCount: number): number {
    return Math.min(
      this.maxRetryDelay,
      this.retryBaseDelay * 2 ** attemptCount,
    );
  }

  /**
   * Returns the configured maximum webhook processing attempts.
   */
  private getMaxAttempts(): number {
    return this.config.get<number>(
      'WEBHOOK_MAX_ATTEMPTS',
      this.defaultMaxAttempts,
    );
  }

  /**
   * Safely extracts an error message.
   */
  private getErrorMessage(error: unknown): string {
    return error instanceof Error
      ? error.message
      : String(error);
  }
}
