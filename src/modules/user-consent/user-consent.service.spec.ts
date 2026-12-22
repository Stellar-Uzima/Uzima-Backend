/// <reference types="jest" />
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NotFoundException } from '@nestjs/common';
import { UserConsentService } from './user-consent.service';
import {
  ConsentSource,
  ConsentStatus,
  ConsentType,
  UserConsentRecord,
} from './entities/user-consent-record.entity';
import { UserPreferences } from '../../database/entities/user-preferences.entity';

describe('UserConsentService', () => {
  let service: UserConsentService;

  const consentRepo = {
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn((value) => value),
    save: jest.fn(async (value) => value),
  };
  const preferencesRepo = {
    findOne: jest.fn(),
  };

  const userId = '11111111-1111-4111-8111-111111111111';

  beforeEach(async () => {
    jest.clearAllMocks();
    consentRepo.create.mockImplementation((value) => value);
    consentRepo.save.mockImplementation(async (value) => value);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserConsentService,
        { provide: getRepositoryToken(UserConsentRecord), useValue: consentRepo },
        { provide: getRepositoryToken(UserPreferences), useValue: preferencesRepo },
      ],
    }).compile();

    service = module.get(UserConsentService);
  });

  describe('recordConsent', () => {
    it('creates a granted record with the default source and version when none exists', async () => {
      consentRepo.findOne.mockResolvedValue(null);

      const result = await service.recordConsent({
        userId,
        consentType: ConsentType.ANALYTICS,
        granted: true,
      });

      expect(consentRepo.findOne).toHaveBeenCalledWith({
        where: { userId, consentType: ConsentType.ANALYTICS },
      });
      expect(result.status).toBe(ConsentStatus.GRANTED);
      expect(result.source).toBe(ConsentSource.API);
      expect(result.version).toBe('1.0');
      expect(result.grantedAt).toBeInstanceOf(Date);
      expect(result.withdrawnAt).toBeNull();
    });

    it('updates the existing record instead of creating a duplicate when granting again', async () => {
      const existing = {
        userId,
        consentType: ConsentType.ANALYTICS,
        status: ConsentStatus.WITHDRAWN,
        withdrawnAt: new Date('2026-01-01'),
        reason: 'changed my mind',
        source: ConsentSource.API,
        version: '1.0',
      };
      consentRepo.findOne.mockResolvedValue(existing);

      const result = await service.recordConsent({
        userId,
        consentType: ConsentType.ANALYTICS,
        granted: true,
        source: ConsentSource.SETTINGS,
        version: '2.0',
      });

      expect(consentRepo.create).not.toHaveBeenCalled();
      expect(result.status).toBe(ConsentStatus.GRANTED);
      expect(result.withdrawnAt).toBeNull();
      expect(result.reason).toBeNull();
      expect(result.source).toBe(ConsentSource.SETTINGS);
      expect(result.version).toBe('2.0');
    });

    it('marks a previously granted consent as withdrawn and keeps the reason', async () => {
      consentRepo.findOne.mockResolvedValue({
        userId,
        consentType: ConsentType.MARKETING_EMAIL,
        status: ConsentStatus.GRANTED,
        source: ConsentSource.ONBOARDING,
        version: '1.0',
      });

      const result = await service.recordConsent({
        userId,
        consentType: ConsentType.MARKETING_EMAIL,
        granted: false,
        reason: 'too many emails',
      });

      expect(result.status).toBe(ConsentStatus.WITHDRAWN);
      expect(result.withdrawnAt).toBeInstanceOf(Date);
      expect(result.reason).toBe('too many emails');
    });

    it('records a refusal as denied when there is no earlier grant', async () => {
      consentRepo.findOne.mockResolvedValue(null);

      const result = await service.recordConsent({
        userId,
        consentType: ConsentType.THIRD_PARTY_SHARING,
        granted: false,
      });

      expect(result.status).toBe(ConsentStatus.DENIED);
      expect(result.grantedAt).toBeNull();
      expect(result.withdrawnAt).toBeNull();
      expect(result.reason).toBeNull();
    });

    it('keeps an already denied record as denied rather than withdrawn', async () => {
      consentRepo.findOne.mockResolvedValue({
        userId,
        consentType: ConsentType.MARKETING_SMS,
        status: ConsentStatus.DENIED,
        source: ConsentSource.API,
        version: '1.0',
      });

      const result = await service.recordConsent({
        userId,
        consentType: ConsentType.MARKETING_SMS,
        granted: false,
        source: ConsentSource.LEGAL,
      });

      expect(result.status).toBe(ConsentStatus.DENIED);
      expect(result.source).toBe(ConsentSource.LEGAL);
      expect(result.withdrawnAt).toBeUndefined();
    });
  });

  describe('getConsents', () => {
    it("returns the user's records ordered by consent type", async () => {
      const records = [{ consentType: ConsentType.ANALYTICS }];
      consentRepo.find.mockResolvedValue(records);

      await expect(service.getConsents(userId)).resolves.toBe(records);
      expect(consentRepo.find).toHaveBeenCalledWith({
        where: { userId },
        order: { consentType: 'ASC' },
      });
    });
  });

  describe('hasConsent', () => {
    it('is true only when the record is granted', async () => {
      consentRepo.findOne.mockResolvedValue({ status: ConsentStatus.GRANTED });

      await expect(service.hasConsent(userId, ConsentType.ANALYTICS)).resolves.toBe(true);
      expect(consentRepo.findOne).toHaveBeenCalledWith({
        where: { userId, consentType: ConsentType.ANALYTICS },
      });
    });

    it('is false for a withdrawn or denied record', async () => {
      consentRepo.findOne.mockResolvedValueOnce({ status: ConsentStatus.WITHDRAWN });
      consentRepo.findOne.mockResolvedValueOnce({ status: ConsentStatus.DENIED });

      await expect(service.hasConsent(userId, ConsentType.ANALYTICS)).resolves.toBe(false);
      await expect(service.hasConsent(userId, ConsentType.ANALYTICS)).resolves.toBe(false);
    });

    it('is false when no record exists', async () => {
      consentRepo.findOne.mockResolvedValue(null);

      await expect(service.hasConsent(userId, ConsentType.ANALYTICS)).resolves.toBe(false);
    });
  });

  describe('exportSnapshot', () => {
    it('throws NotFoundException when the user has no preferences and no consents', async () => {
      preferencesRepo.findOne.mockResolvedValue(null);
      consentRepo.find.mockResolvedValue([]);

      await expect(service.exportSnapshot(userId)).rejects.toThrow(NotFoundException);
    });

    it('exports preferences and consents with ISO timestamps', async () => {
      preferencesRepo.findOne.mockResolvedValue({
        theme: 'dark',
        language: 'en',
        notifications: { email: true },
        privacy: { shareData: false },
        accessibility: { largeText: true },
        app: { version: '1' },
      });
      consentRepo.find.mockResolvedValue([
        {
          consentType: ConsentType.ANALYTICS,
          status: ConsentStatus.GRANTED,
          source: ConsentSource.SETTINGS,
          version: '2.0',
          grantedAt: new Date('2026-02-03T04:05:06.000Z'),
          withdrawnAt: null,
        },
      ]);

      const snapshot = await service.exportSnapshot(userId);

      expect(snapshot.userId).toBe(userId);
      expect(typeof snapshot.exportedAt).toBe('string');
      expect(snapshot.preferences).toEqual({
        theme: 'dark',
        language: 'en',
        notifications: { email: true },
        privacy: { shareData: false },
        accessibility: { largeText: true },
        app: { version: '1' },
      });
      expect(snapshot.consents).toEqual([
        {
          consentType: ConsentType.ANALYTICS,
          status: ConsentStatus.GRANTED,
          source: ConsentSource.SETTINGS,
          version: '2.0',
          grantedAt: '2026-02-03T04:05:06.000Z',
          withdrawnAt: null,
        },
      ]);
    });

    it('exports null preferences when only consent records exist', async () => {
      preferencesRepo.findOne.mockResolvedValue(null);
      consentRepo.find.mockResolvedValue([
        {
          consentType: ConsentType.DATA_PROCESSING,
          status: ConsentStatus.DENIED,
          source: ConsentSource.API,
          version: '1.0',
          grantedAt: null,
          withdrawnAt: null,
        },
      ]);

      const snapshot = await service.exportSnapshot(userId);

      expect(snapshot.preferences).toBeNull();
      expect(snapshot.consents).toHaveLength(1);
    });
  });
});
