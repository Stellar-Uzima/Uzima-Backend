/// <reference types="jest" />
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NotFoundException } from '@nestjs/common';
import { SupportService } from './support.service';
import { SupportCase, SupportCaseStatus } from './entities/support-case.entity';

describe('SupportService', () => {
  let service: SupportService;

  const casesRepo = {
    create: jest.fn((value) => value),
    save: jest.fn(async (value) => value),
    find: jest.fn(),
    findOne: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    casesRepo.create.mockImplementation((value) => value);
    casesRepo.save.mockImplementation(async (value) => value);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SupportService,
        { provide: getRepositoryToken(SupportCase), useValue: casesRepo },
      ],
    }).compile();

    service = module.get(SupportService);
  });

  describe('create', () => {
    it('saves a trimmed, open case with no notes', async () => {
      const result = await service.create('user-1', {
        subject: '  Cannot log in  ',
        description: '  Password reset email never arrives  ',
        category: '  account  ',
      });

      expect(casesRepo.save).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        userId: 'user-1',
        subject: 'Cannot log in',
        description: 'Password reset email never arrives',
        category: 'account',
        notes: [],
        status: SupportCaseStatus.OPEN,
      });
    });

    it('stores a null category when none or only whitespace is given', async () => {
      const withoutCategory = await service.create('user-1', { subject: 'a', description: 'b' });
      const blankCategory = await service.create('user-1', {
        subject: 'a',
        description: 'b',
        category: '   ',
      });

      expect(withoutCategory.category).toBeNull();
      expect(blankCategory.category).toBeNull();
    });
  });

  describe('list', () => {
    it('queries by the given filters, most recently updated first', async () => {
      const rows = [{ id: 'case-1' }];
      casesRepo.find.mockResolvedValue(rows);

      const result = await service.list({
        status: SupportCaseStatus.OPEN,
        userId: 'user-1',
      });

      expect(result).toBe(rows);
      expect(casesRepo.find).toHaveBeenCalledWith({
        where: { status: SupportCaseStatus.OPEN, userId: 'user-1' },
        order: { updatedAt: 'DESC' },
      });
    });

    it('passes undefined filters through when none are given', async () => {
      casesRepo.find.mockResolvedValue([]);

      await service.list({});

      expect(casesRepo.find).toHaveBeenCalledWith({
        where: { status: undefined, userId: undefined },
        order: { updatedAt: 'DESC' },
      });
    });
  });

  describe('update', () => {
    it('throws NotFoundException when the case does not exist', async () => {
      casesRepo.findOne.mockResolvedValue(null);

      await expect(service.update('missing', { status: SupportCaseStatus.CLOSED })).rejects.toThrow(
        NotFoundException
      );
      expect(casesRepo.save).not.toHaveBeenCalled();
    });

    it('sets resolvedAt when the case is resolved or closed', async () => {
      casesRepo.findOne.mockResolvedValueOnce({
        id: 'c1',
        status: SupportCaseStatus.OPEN,
        resolvedAt: null,
      });
      casesRepo.findOne.mockResolvedValueOnce({
        id: 'c2',
        status: SupportCaseStatus.OPEN,
        resolvedAt: null,
      });

      const resolved = await service.update('c1', { status: SupportCaseStatus.RESOLVED });
      const closed = await service.update('c2', { status: SupportCaseStatus.CLOSED });

      expect(resolved.status).toBe(SupportCaseStatus.RESOLVED);
      expect(resolved.resolvedAt).toBeInstanceOf(Date);
      expect(closed.resolvedAt).toBeInstanceOf(Date);
    });

    it('clears resolvedAt when a case is reopened', async () => {
      casesRepo.findOne.mockResolvedValue({
        id: 'c1',
        status: SupportCaseStatus.RESOLVED,
        resolvedAt: new Date('2026-01-01'),
      });

      const result = await service.update('c1', { status: SupportCaseStatus.IN_PROGRESS });

      expect(result.status).toBe(SupportCaseStatus.IN_PROGRESS);
      expect(result.resolvedAt).toBeNull();
    });

    it('trims the category, stores null for a blank one and leaves it alone when omitted', async () => {
      casesRepo.findOne.mockResolvedValueOnce({ id: 'c1', category: 'old' });
      casesRepo.findOne.mockResolvedValueOnce({ id: 'c2', category: 'old' });
      casesRepo.findOne.mockResolvedValueOnce({ id: 'c3', category: 'old' });

      const trimmed = await service.update('c1', { category: '  billing ' });
      const blank = await service.update('c2', { category: '   ' });
      const untouched = await service.update('c3', {});

      expect(trimmed.category).toBe('billing');
      expect(blank.category).toBeNull();
      expect(untouched.category).toBe('old');
    });
  });

  describe('addNote', () => {
    it('appends a trimmed note with the author and a timestamp, keeping earlier notes', async () => {
      const earlier = { authorId: 'a0', body: 'first', createdAt: '2026-01-01T00:00:00.000Z' };
      casesRepo.findOne.mockResolvedValue({ id: 'c1', notes: [earlier] });

      const result = await service.addNote('c1', 'agent-1', '  Called the user  ');

      expect(result.notes).toHaveLength(2);
      expect(result.notes[0]).toEqual(earlier);
      expect(result.notes[1]).toEqual({
        authorId: 'agent-1',
        body: 'Called the user',
        createdAt: expect.any(String),
      });
      expect(Number.isNaN(Date.parse(result.notes[1].createdAt))).toBe(false);
    });

    it('starts a notes list when the case has none yet', async () => {
      casesRepo.findOne.mockResolvedValue({ id: 'c1', notes: undefined });

      const result = await service.addNote('c1', 'agent-1', 'hello');

      expect(result.notes).toHaveLength(1);
    });

    it('throws NotFoundException when the case does not exist', async () => {
      casesRepo.findOne.mockResolvedValue(null);

      await expect(service.addNote('missing', 'agent-1', 'hello')).rejects.toThrow(
        NotFoundException
      );
      expect(casesRepo.save).not.toHaveBeenCalled();
    });
  });
});
