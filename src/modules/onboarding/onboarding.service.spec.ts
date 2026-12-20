/// <reference types="jest" />
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException } from '@nestjs/common';
import { OnboardingService } from './onboarding.service';
import {
  DEFAULT_ONBOARDING_STEPS,
  OnboardingProgress,
} from './entities/onboarding-progress.entity';

describe('OnboardingService', () => {
  let service: OnboardingService;

  const progressRepo = {
    findOne: jest.fn(),
    create: jest.fn((value) => value),
    save: jest.fn(async (value) => ({ id: 'progress-1', ...value })),
    update: jest.fn(),
  };

  const userId = 'user-1';

  const freshSteps = () =>
    DEFAULT_ONBOARDING_STEPS.map((s) => ({
      ...s,
      done: false,
      completedAt: null as string | null,
    }));

  const makeProgress = (overrides: Record<string, unknown> = {}) => ({
    id: 'progress-1',
    userId,
    steps: freshSteps(),
    currentStep: 0,
    completed: false,
    completedAt: null,
    ...overrides,
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    progressRepo.create.mockImplementation((value) => value);
    progressRepo.save.mockImplementation(async (value) => ({ id: 'progress-1', ...value }));

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OnboardingService,
        { provide: getRepositoryToken(OnboardingProgress), useValue: progressRepo },
      ],
    }).compile();

    service = module.get(OnboardingService);
  });

  describe('getProgress', () => {
    it('returns existing progress with the completion percentage and next step', async () => {
      const steps = freshSteps();
      steps[0].done = true;
      steps[1].done = true;
      progressRepo.findOne.mockResolvedValue(makeProgress({ steps, currentStep: 2 }));

      const result = (await service.getProgress(userId)) as unknown as Record<string, unknown>;

      expect(progressRepo.save).not.toHaveBeenCalled();
      expect(result.completionPercent).toBe(40);
      expect(result.nextStep).toBe('preferences');
    });

    it('initializes the default checklist for a user who has none', async () => {
      progressRepo.findOne.mockResolvedValue(null);

      const result = (await service.getProgress(userId)) as unknown as Record<string, unknown>;

      expect(progressRepo.save).toHaveBeenCalledTimes(1);
      const created = progressRepo.create.mock.calls[0][0];
      expect(created.userId).toBe(userId);
      expect(created.steps.map((s: { id: string }) => s.id)).toEqual(
        DEFAULT_ONBOARDING_STEPS.map((s) => s.id)
      );
      expect(created.steps.every((s: { done: boolean }) => s.done === false)).toBe(true);
      expect(result.completionPercent).toBe(0);
      expect(result.nextStep).toBe('profile');
    });

    it('reports no next step once the pointer is past the last step', async () => {
      progressRepo.findOne.mockResolvedValue(
        makeProgress({ currentStep: DEFAULT_ONBOARDING_STEPS.length })
      );

      const result = (await service.getProgress(userId)) as unknown as Record<string, unknown>;

      expect(result.nextStep).toBeNull();
    });
  });

  describe('completeStep', () => {
    it('marks the step done and advances to the next unfinished step', async () => {
      const progress = makeProgress();
      progressRepo.findOne.mockResolvedValueOnce(progress);
      progressRepo.findOne.mockResolvedValueOnce(progress);

      await service.completeStep(userId, 'profile');

      expect(progressRepo.update).toHaveBeenCalledTimes(1);
      const [id, patch] = progressRepo.update.mock.calls[0];
      expect(id).toBe('progress-1');
      expect(patch.steps.find((s: { id: string }) => s.id === 'profile').done).toBe(true);
      expect(patch.steps.find((s: { id: string }) => s.id === 'profile').completedAt).toEqual(
        expect.any(String)
      );
      expect(patch.currentStep).toBe(1);
      expect(patch.completed).toBe(false);
    });

    it('marks onboarding completed once the last required step is done', async () => {
      const steps = freshSteps().map((s) => ({
        ...s,
        done: s.required && s.id !== 'first_task',
      }));
      const progress = makeProgress({ steps });
      progressRepo.findOne.mockResolvedValueOnce(progress);
      progressRepo.findOne.mockResolvedValueOnce(progress);

      await service.completeStep(userId, 'first_task');

      const patch = progressRepo.update.mock.calls[0][1];
      expect(patch.completed).toBe(true);
      expect(patch.completedAt).toBeInstanceOf(Date);
    });

    it('does not write anything when the step was already done', async () => {
      const steps = freshSteps();
      steps[0].done = true;
      const progress = makeProgress({ steps });
      progressRepo.findOne.mockResolvedValue(progress);

      await service.completeStep(userId, 'profile');

      expect(progressRepo.update).not.toHaveBeenCalled();
    });

    it('rejects an unknown step id with BadRequestException', async () => {
      progressRepo.findOne.mockResolvedValue(makeProgress());

      await expect(service.completeStep(userId, 'not_a_step')).rejects.toThrow(BadRequestException);
      expect(progressRepo.update).not.toHaveBeenCalled();
    });

    it('initializes the checklist first when the user has no progress yet', async () => {
      progressRepo.findOne.mockResolvedValueOnce(null);
      progressRepo.findOne.mockResolvedValueOnce(makeProgress());

      await service.completeStep(userId, 'profile');

      expect(progressRepo.save).toHaveBeenCalledTimes(1);
      expect(progressRepo.update).toHaveBeenCalledTimes(1);
    });
  });

  describe('completeAll', () => {
    it('marks every step done and onboarding completed', async () => {
      const steps = freshSteps();
      steps[0].done = true;
      steps[0].completedAt = '2026-01-01T00:00:00.000Z';
      const progress = makeProgress({ steps });
      progressRepo.findOne.mockResolvedValueOnce(progress);
      progressRepo.findOne.mockResolvedValueOnce(progress);

      await service.completeAll(userId);

      const [id, patch] = progressRepo.update.mock.calls[0];
      expect(id).toBe('progress-1');
      expect(patch.steps.every((s: { done: boolean }) => s.done)).toBe(true);
      expect(patch.steps[0].completedAt).toBe('2026-01-01T00:00:00.000Z');
      expect(patch.steps[1].completedAt).toEqual(expect.any(String));
      expect(patch.currentStep).toBe(DEFAULT_ONBOARDING_STEPS.length);
      expect(patch.completed).toBe(true);
      expect(patch.completedAt).toBeInstanceOf(Date);
    });

    it('initializes the checklist first when the user has no progress yet', async () => {
      progressRepo.findOne.mockResolvedValueOnce(null);
      progressRepo.findOne.mockResolvedValueOnce(makeProgress());

      await service.completeAll(userId);

      expect(progressRepo.save).toHaveBeenCalledTimes(1);
      expect(progressRepo.update).toHaveBeenCalledTimes(1);
    });
  });

  describe('isCompleted', () => {
    it('is false for a user who has not finished onboarding', async () => {
      progressRepo.findOne.mockResolvedValue(makeProgress());

      await expect(service.isCompleted(userId)).resolves.toEqual({ completed: false });
    });

    it('is true once onboarding is completed', async () => {
      progressRepo.findOne.mockResolvedValue(makeProgress({ completed: true }));

      await expect(service.isCompleted(userId)).resolves.toEqual({ completed: true });
    });
  });
});
