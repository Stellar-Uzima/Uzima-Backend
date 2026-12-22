import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { TwoFactorController } from './two-factor.controller';
import { TwoFactorService } from './services/two-factor.service';

// The real service is not needed: these tests only check what the controller hands to it.
jest.mock('./services/two-factor.service', () => ({ TwoFactorService: class TwoFactorService {} }));

describe('TwoFactorController', () => {
  const service = {
    setupTwoFactor: jest.fn(),
    confirmTwoFactor: jest.fn(),
    disableTwoFactor: jest.fn(),
    verifyBackupCode: jest.fn(),
    getStatus: jest.fn(),
  };
  const req = { user: { sub: 'user-1' } };
  let controller: TwoFactorController;

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef = await Test.createTestingModule({
      controllers: [TwoFactorController],
      providers: [{ provide: TwoFactorService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = moduleRef.get(TwoFactorController);
  });

  it('is behind the JWT guard', () => {
    expect(Reflect.getMetadata('__guards__', TwoFactorController)).toContain(JwtAuthGuard);
  });

  it('setup passes the signed-in user id and returns the service result', async () => {
    service.setupTwoFactor.mockResolvedValue({ secret: 's' });

    await expect(controller.setup(req)).resolves.toEqual({ secret: 's' });
    expect(service.setupTwoFactor).toHaveBeenCalledWith('user-1');
  });

  it('confirm passes the user id and the code', async () => {
    service.confirmTwoFactor.mockResolvedValue({ enabled: true });

    await expect(controller.confirm(req, { code: '123456' })).resolves.toEqual({ enabled: true });
    expect(service.confirmTwoFactor).toHaveBeenCalledWith('user-1', '123456');
  });

  it('disable passes the user id and the code', async () => {
    service.disableTwoFactor.mockResolvedValue({ enabled: false });

    await expect(controller.disable(req, { code: '654321' })).resolves.toEqual({ enabled: false });
    expect(service.disableTwoFactor).toHaveBeenCalledWith('user-1', '654321');
  });

  it('recover passes the user id and the backup code', async () => {
    service.verifyBackupCode.mockResolvedValue({ valid: true });

    await expect(controller.recover(req, { backupCode: 'abcd-efgh' })).resolves.toEqual({ valid: true });
    expect(service.verifyBackupCode).toHaveBeenCalledWith('user-1', 'abcd-efgh');
  });

  it('status passes the user id and returns the service result', async () => {
    service.getStatus.mockResolvedValue({ enabled: true });

    await expect(controller.status(req)).resolves.toEqual({ enabled: true });
    expect(service.getStatus).toHaveBeenCalledWith('user-1');
  });
});
