import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '@modules/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/guards/roles.guard';
import { Roles } from '@modules/auth/decorators/roles.decorator';
import { Role } from '@modules/auth/enums/role.enum';
import { QueueService } from '@/shared/queue/queue.service';
import { ListFailedJobsDto } from './rewards/dto/failed-reward-job.dto';

@ApiTags('Admin - Queue Management')
@ApiBearerAuth()
@ApiSecurity('bearer')
@Controller('admin/queues')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
export class QueueDeadLetterController {
  constructor(private readonly queueService: QueueService) {}

  @Get('dead-letters')
  @ApiOperation({
    summary: 'List retained background job dead letters',
    description:
      'Returns sanitized failure context for exhausted jobs. Only administrators can review these records.',
  })
  @ApiResponse({ status: 200, description: 'Paginated dead-letter records' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden - requires ADMIN role' })
  async listDeadLetters(@Query() query: ListFailedJobsDto) {
    return this.queueService.listDeadLetters(query.page ?? 1, query.limit ?? 20);
  }
}
