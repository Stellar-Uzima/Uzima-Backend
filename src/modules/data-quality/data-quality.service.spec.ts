import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import {
  DataQualityReport,
  DataQualitySeverity,
  DataQualityStatus,
} from './entities/data-quality-report.entity';
import { DataQualityService } from './data-quality.service';

describe('DataQualityService', () => {
  let service: DataQualityService;

  const mockDataSource = {
    query: jest.fn(),
  };
  const mockQueryBuilder = {
    orderBy: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    getOne: jest.fn(),
  };
  const mockReportRepository = {
    create: jest.fn(),
    save: jest.fn(),
    createQueryBuilder: jest.fn().mockReturnValue(mockQueryBuilder),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DataQualityService,
        {
          provide: getDataSourceToken(),
          useValue: mockDataSource,
        },
        {
          provide: getRepositoryToken(DataQualityReport),
          useValue: mockReportRepository,
        },
      ],
    }).compile();

    service = module.get<DataQualityService>(DataQualityService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('runAll', () => {
    it('runs the checks and persists one report for each outcome', async () => {
      mockDataSource.query.mockImplementation((query: string) =>
        Promise.resolve(
          query.includes('COUNT(') ? [{ total: 3 }] : [],
        ),
      );
      mockReportRepository.create.mockImplementation((report) => report);
      mockReportRepository.save.mockImplementation((report) =>
        Promise.resolve(report),
      );
      const windowStart = new Date('2026-01-01T00:00:00.000Z');
      const windowEnd = new Date('2026-01-02T00:00:00.000Z');

      const outcomes = await service.runAll(windowStart, windowEnd);

      expect(outcomes).toHaveLength(7);
      expect(outcomes.map(({ jobName }) => jobName)).toEqual([
        'users.duplicate_emails',
        'users.unverified_stale',
        'referrals.duplicate_claims',
        'notifications.stale_unread',
        'deliveries.stuck_pending',
        'rewards.stale_pending',
        'rewards.invalid_amount',
      ]);
      expect(mockReportRepository.create).toHaveBeenCalledTimes(7);
      expect(mockReportRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          jobName: 'users.duplicate_emails',
          severity: DataQualitySeverity.CRITICAL,
          status: DataQualityStatus.PASSED,
          checkedCount: 3,
          anomalyCount: 0,
          anomalies: null,
          windowStart,
          windowEnd,
        }),
      );
      expect(mockReportRepository.save).toHaveBeenCalledTimes(7);
    });
  });

  describe('getLatestReport', () => {
    it('returns the latest report for the requested job', async () => {
      const report = { jobName: 'users.duplicate_emails' } as DataQualityReport;
      mockQueryBuilder.getOne.mockResolvedValue(report);

      const result = await service.getLatestReport('users.duplicate_emails');

      expect(mockReportRepository.createQueryBuilder).toHaveBeenCalledWith(
        'dqr',
      );
      expect(mockQueryBuilder.orderBy).toHaveBeenCalledWith(
        'dqr.windowEnd',
        'DESC',
      );
      expect(mockQueryBuilder.where).toHaveBeenCalledWith(
        'dqr.jobName = :jobName',
        { jobName: 'users.duplicate_emails' },
      );
      expect(mockQueryBuilder.getOne).toHaveBeenCalledTimes(1);
      expect(result).toBe(report);
    });
  });
});
