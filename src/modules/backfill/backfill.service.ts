import { ConflictException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BackfillRun, BackfillRunStatus } from './entities/backfill-run.entity';

export type BackfillJob = (run: BackfillRun) => Promise<{ processed: number; failed?: number }>;

@Injectable()
export class BackfillService {
  private readonly jobs = new Map<string, BackfillJob>();

  constructor(@InjectRepository(BackfillRun) private readonly runs: Repository<BackfillRun>) {}

  /**
   * Registers the job to run for a backfill key, replacing any job already registered under it.
   *
   * @param jobKey - Key that identifies the backfill job.
   * @param job - Function that does the work for a run and resolves with how many items it
   *   processed and, optionally, how many failed.
   * @returns Nothing. The job is only kept in memory, so it is lost when the service restarts.
   */
  register(jobKey: string, job: BackfillJob): void { this.jobs.set(jobKey, job); }

  /**
   * Runs the registered job for a backfill key and records the outcome.
   *
   * Reuses the run record that already exists for the key, and creates a RUNNING one if there is
   * none. If the job throws, this method does not: the run is saved as FAILED with the error message.
   *
   * @param jobKey - Key the job was registered under.
   * @returns The saved run: COMPLETED with its processed and failed counts, or FAILED with the
   *   error message. Both set `completedAt`.
   * @throws Error if no job is registered under `jobKey`.
   * @throws ConflictException if the backfill for `jobKey` has already completed.
   * @throws Whatever the repository throws if the run cannot be loaded or saved.
   */
  async run(jobKey: string): Promise<BackfillRun> {
    const job = this.jobs.get(jobKey);
    if (!job) throw new Error(`Unknown backfill job: ${jobKey}`);
    const existing = await this.runs.findOne({ where: { jobKey } });
    if (existing?.status === BackfillRunStatus.COMPLETED) throw new ConflictException('Backfill already completed');
    const run = existing || await this.runs.save(this.runs.create({ jobKey, status: BackfillRunStatus.RUNNING }));
    try {
      const result = await job(run);
      run.processedCount = result.processed;
      run.failedCount = result.failed || 0;
      run.status = BackfillRunStatus.COMPLETED;
      run.completedAt = new Date();
    } catch (error) {
      run.status = BackfillRunStatus.FAILED;
      run.errorMessage = error instanceof Error ? error.message : String(error);
      run.completedAt = new Date();
    }
    return this.runs.save(run);
  }

  /**
   * Lists every recorded backfill run, newest first.
   *
   * @returns All runs, ordered by `startedAt` from latest to earliest.
   */
  list(): Promise<BackfillRun[]> { return this.runs.find({ order: { startedAt: 'DESC' } }); }
}
