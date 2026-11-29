import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

export class AddFailedRewardJobErrorContext1814000000000 implements MigrationInterface {
  name = 'AddFailedRewardJobErrorContext1814000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('failed_reward_jobs'))) {
      return;
    }

    const columns = [
      new TableColumn({
        name: 'errorCode',
        type: 'varchar',
        length: '64',
        isNullable: true,
      }),
      new TableColumn({
        name: 'failureCategory',
        type: 'varchar',
        length: '32',
        default: "'unknown'",
      }),
      new TableColumn({
        name: 'maxAttempts',
        type: 'int',
        default: 3,
      }),
    ];

    for (const column of columns) {
      if (!(await queryRunner.hasColumn('failed_reward_jobs', column.name))) {
        await queryRunner.addColumn('failed_reward_jobs', column);
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('failed_reward_jobs'))) {
      return;
    }

    for (const name of ['maxAttempts', 'failureCategory', 'errorCode']) {
      if (await queryRunner.hasColumn('failed_reward_jobs', name)) {
        await queryRunner.dropColumn('failed_reward_jobs', name);
      }
    }
  }
}
