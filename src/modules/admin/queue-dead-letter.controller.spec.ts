import { JwtAuthGuard } from '@modules/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/guards/roles.guard';
import { ROLES_KEY } from '@modules/auth/decorators/roles.decorator';
import { Role } from '@modules/auth/enums/role.enum';
import { QueueService } from '@/shared/queue/queue.service';
import { QueueDeadLetterController } from './queue-dead-letter.controller';

describe('QueueDeadLetterController', () => {
  const queueService = {
    listDeadLetters: jest.fn().mockResolvedValue({ data: [], total: 0 }),
  };
  let controller: QueueDeadLetterController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new QueueDeadLetterController(queueService as unknown as QueueService);
  });

  it('requires an authenticated administrator for dead-letter review', () => {
    expect(Reflect.getMetadata('__guards__', QueueDeadLetterController)).toEqual([
      JwtAuthGuard,
      RolesGuard,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, QueueDeadLetterController)).toEqual([Role.ADMIN]);
  });

  it('uses the bounded pagination defaults when listing dead letters', async () => {
    await controller.listDeadLetters({});

    expect(queueService.listDeadLetters).toHaveBeenCalledWith(1, 20);
  });
});
