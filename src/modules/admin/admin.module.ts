import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { HealthModule } from '@/health/health.module';
import { HealthTasksModule } from '@modules/health-tasks/health-tasks.module';
import { TaskAssignmentModule } from '@/tasks/assignment/task-assignment.module';
import { AuditModule } from '@/audit/audit.module';
import { AuthModule } from '@modules/auth/auth.module';
import { CacheModule } from '@/shared/cache/cache.module';
import { AdminController } from './admin.controller';
import { AdminTasksController } from './admin-tasks.controller';
import { AdminUsersController } from './admin-users.controller';
import { FailedRewardJobController } from './rewards/failed-reward-job.controller';
import { QueueModule } from '@/queue/queue.module';
import { QueueService } from '@/shared/queue/queue.service';
import { AdminService } from './services/admin.service';
import { AdminUsersService } from './services/admin-users.service';
import { AdminImpersonationService } from './services/admin-impersonation.service';
import { FailedRewardJobService } from './rewards/failed-reward-job.service';
import { UserDirectoryService } from './services/user-directory.service';
import { UserDeactivationService } from './services/user-deactivation.service';
import { UserDirectoryController } from './controllers/user-directory.controller';
import { User } from '@/entities/user.entity';
import { UserStatusLog } from '@/entities/user-status-log.entity';
import { Session } from '@/database/entities/session.entity';
import { TaskCompletion } from '@/tasks/entities/task-completion.entity';
import { RewardTransaction } from '@/rewards/entities/reward-transaction.entity';
import { TasksScheduler } from '@/tasks/tasks.scheduler';
import { RewardsScheduler } from '@/rewards/rewards.scheduler';
import { ReportsModule } from '@modules/reports/reports.module';
import { ReferralModule } from '@/referral/referral.module';
import { ReferralRiskReviewController } from './referral-risk-review.controller';
import { QueueDeadLetterController } from './queue-dead-letter.controller';

import { StreaksModule } from '@/streaks/streaks.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, UserStatusLog, Session, TaskCompletion, RewardTransaction]),
    AuditModule,
    TaskAssignmentModule,
    HealthTasksModule,
    HealthModule,
    AuthModule,
    ReportsModule,
    QueueModule,
    StreaksModule,
    ReferralModule,
  ],
  controllers: [
    AdminController,
    AdminUsersController,
    AdminTasksController,
    FailedRewardJobController,
    UserDirectoryController,
    ReferralRiskReviewController,
    QueueDeadLetterController,
  ],
  providers: [
    AdminService,
    AdminUsersService,
    AdminImpersonationService,
    UserDirectoryService,
    UserDeactivationService,
    TasksScheduler,
    RewardsScheduler,
    FailedRewardJobService,
    QueueService,
    CacheModule,
  ],
})
export class AdminModule {}
