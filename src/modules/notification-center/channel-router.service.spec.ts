import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bull';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { ChannelRouterService, RetryJobData } from './channel-router.service';
import {
  DeliveryChannel,
  InAppNotification,
  NotificationTypeEnum,
} from './entities/in-app-notification.entity';
import {
  DeliveryStatus,
  NotificationDeliveryLog,
} from './entities/notification-delivery-log.entity';
import { NotificationPreference } from '../../notifications/entities/notification-preference.entity';
import { User } from '../../entities/user.entity';
import { SmsService } from '../../shared/sms/sms.service';
import { PushNotificationService } from '../../shared/notifications/services/push-notification.service';
import { EmailTemplateService } from '../../shared/notifications/services/email-template.service';
import { MetricsService } from '../../shared/metrics/metrics.service';
import { NOTIFICATION_CENTER_QUEUE } from './constants/notification-center.constants';

const makeNotification = (overrides: Partial<InAppNotification> = {}): InAppNotification =>
  ({
    id: 'notification-1',
    userId: 'user-1',
    type: NotificationTypeEnum.SYSTEM,
    title: 'System update',
    body: 'Your account was updated.',
    data: { source: 'test' },
    deliveredChannels: [DeliveryChannel.IN_APP],
    ...overrides,
  }) as InAppNotification;

const makeUser = (overrides: Partial<User> = {}): User =>
  ({
    id: 'user-1',
    email: 'student@example.com',
    phone: '+2348000000000',
    fcmToken: 'fcm-token',
    firstName: 'Test',
    ...overrides,
  }) as unknown as User;

const makePreferences = (overrides: Partial<NotificationPreference> = {}): NotificationPreference =>
  ({
    userId: 'user-1',
    emailNotifications: true,
    pushNotifications: true,
    smsNotifications: true,
    channelPreferences: {},
    ...overrides,
  }) as NotificationPreference;

describe('ChannelRouterService', () => {
  let service: ChannelRouterService;
  let preferenceRepo: Record<string, jest.Mock>;
  let userRepo: Record<string, jest.Mock>;
  let deliveryLogRepo: Record<string, jest.Mock | Record<string, jest.Mock>>;
  let retryQueue: Record<string, jest.Mock>;
  let smsService: Record<string, jest.Mock>;
  let pushNotificationService: Record<string, jest.Mock>;
  let emailTemplateService: Record<string, jest.Mock>;

  beforeEach(async () => {
    const queryBuilder = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    preferenceRepo = { findOne: jest.fn() };
    userRepo = { findOne: jest.fn().mockResolvedValue(makeUser()) };
    deliveryLogRepo = {
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => ({ ...value, id: 'delivery-log-1' })),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      manager: { createQueryBuilder: jest.fn().mockReturnValue(queryBuilder) },
    };
    retryQueue = { add: jest.fn().mockResolvedValue(undefined) };
    smsService = { sendSms: jest.fn().mockResolvedValue(undefined) };
    pushNotificationService = { sendPushNotification: jest.fn().mockResolvedValue(true) };
    emailTemplateService = { render: jest.fn().mockResolvedValue('<p>System update</p>') };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ChannelRouterService,
        { provide: getRepositoryToken(NotificationPreference), useValue: preferenceRepo },
        { provide: getRepositoryToken(User), useValue: userRepo },
        { provide: getRepositoryToken(NotificationDeliveryLog), useValue: deliveryLogRepo },
        { provide: getQueueToken(NOTIFICATION_CENTER_QUEUE), useValue: retryQueue },
        { provide: SmsService, useValue: smsService },
        { provide: PushNotificationService, useValue: pushNotificationService },
        { provide: EmailTemplateService, useValue: emailTemplateService },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        {
          provide: MetricsService,
          useValue: {
            recordNotificationDelivery: jest.fn(),
            setNotificationCircuitOpen: jest.fn(),
            incrementNotificationDeliveryRetries: jest.fn(),
            recordPermanentProviderFailure: jest.fn(),
            recordTerminalDeliveryFailure: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get(ChannelRouterService);
  });

  it('is defined', () => {
    expect(service).toBeDefined();
  });

  describe('route', () => {
    it('dispatches to every enabled email, push, and SMS channel', async () => {
      const notification = makeNotification();
      const user = makeUser();

      await service.route({
        notification,
        user,
        preferences: makePreferences(),
      });

      expect(emailTemplateService.render).toHaveBeenCalledWith('notification', {
        title: notification.title,
        body: notification.body,
        firstName: user.firstName,
      });
      expect(pushNotificationService.sendPushNotification).toHaveBeenCalledWith(
        user.fcmToken,
        notification.title,
        notification.body,
        { source: 'test' }
      );
      expect(smsService.sendSms).toHaveBeenCalledWith(
        user.phone,
        `${notification.title}: ${notification.body}`
      );
      expect(deliveryLogRepo.create).toHaveBeenCalledTimes(3);
      expect(deliveryLogRepo.update).toHaveBeenCalledTimes(3);
      expect(deliveryLogRepo.update).toHaveBeenCalledWith(
        'delivery-log-1',
        expect.objectContaining({ status: DeliveryStatus.SENT, attempts: 1 })
      );
    });

    it('skips channels disabled by global preferences', async () => {
      await service.route({
        notification: makeNotification(),
        user: makeUser(),
        preferences: makePreferences({
          emailNotifications: false,
          pushNotifications: true,
          smsNotifications: false,
        }),
      });

      expect(pushNotificationService.sendPushNotification).toHaveBeenCalledTimes(1);
      expect(emailTemplateService.render).not.toHaveBeenCalled();
      expect(smsService.sendSms).not.toHaveBeenCalled();
      expect(deliveryLogRepo.create).toHaveBeenCalledTimes(1);
      expect(deliveryLogRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ channel: DeliveryChannel.PUSH })
      );
    });

    it('uses a notification-specific preference over the global setting', async () => {
      await service.route({
        notification: makeNotification({ type: NotificationTypeEnum.TASK_REMINDER }),
        user: makeUser(),
        preferences: makePreferences({
          emailNotifications: true,
          channelPreferences: {
            [NotificationTypeEnum.TASK_REMINDER]: { email: false },
          },
        }),
      });

      expect(emailTemplateService.render).not.toHaveBeenCalled();
      expect(pushNotificationService.sendPushNotification).toHaveBeenCalledTimes(1);
      expect(smsService.sendSms).toHaveBeenCalledTimes(1);
    });
  });

  describe('retryDelivery', () => {
    it('retries a pending delivery and marks it sent after a successful dispatch', async () => {
      const data: RetryJobData = {
        notificationId: 'notification-1',
        logId: 'delivery-log-1',
        channel: DeliveryChannel.PUSH,
        userId: 'user-1',
        title: 'System update',
        body: 'Your account was updated.',
        attempt: 2,
      };

      await service.retryDelivery(data);

      expect(userRepo.findOne).toHaveBeenCalledWith({ where: { id: data.userId } });
      expect(pushNotificationService.sendPushNotification).toHaveBeenCalledWith(
        'fcm-token',
        data.title,
        data.body,
        {}
      );
      expect(deliveryLogRepo.update).toHaveBeenCalledWith(
        data.logId,
        expect.objectContaining({ status: DeliveryStatus.SENT, attempts: data.attempt })
      );
      expect(retryQueue.add).not.toHaveBeenCalled();
    });

    it('marks a retry failed without dispatching when the user no longer exists', async () => {
      userRepo.findOne.mockResolvedValueOnce(null);

      await service.retryDelivery({
        notificationId: 'notification-1',
        logId: 'delivery-log-1',
        channel: DeliveryChannel.EMAIL,
        userId: 'missing-user',
        title: 'System update',
        body: 'Your account was updated.',
        attempt: 3,
      });

      expect(emailTemplateService.render).not.toHaveBeenCalled();
      expect(deliveryLogRepo.update).toHaveBeenCalledWith(
        'delivery-log-1',
        expect.objectContaining({ status: DeliveryStatus.FAILED, attempts: 3 })
      );
    });
  });
});
