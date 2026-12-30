import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { PermissionsGuard } from './permissions.guard';
import { Permission } from '../enums/permission.enum';
import { PERMISSIONS_KEY } from '../decorators/permissions.decorator';

describe('PermissionsGuard', () => {
  let guard: PermissionsGuard;
  let reflector: Reflector;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PermissionsGuard,
        {
          provide: Reflector,
          useValue: { getAllAndOverride: jest.fn() },
        },
      ],
    }).compile();

    guard = module.get<PermissionsGuard>(PermissionsGuard);
    reflector = module.get<Reflector>(Reflector);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  function createMockContext(user?: Record<string, unknown>): ExecutionContext {
    return {
      getHandler: jest.fn(),
      getClass: jest.fn(),
      switchToHttp: jest.fn().mockReturnValue({
        getRequest: jest.fn().mockReturnValue({ user }),
      }),
    } as unknown as ExecutionContext;
  }

  it('should allow access when no permissions are required', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
    const context = createMockContext({ permissions: [] });

    expect(guard.canActivate(context)).toBe(true);
  });

  it('should allow access when required permissions array is empty', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([]);
    const context = createMockContext({ permissions: [] });

    expect(guard.canActivate(context)).toBe(true);
  });

  it('should allow access when user has all required permissions', () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValue([Permission.READ_RECORDS, Permission.WRITE_RECORDS]);
    const context = createMockContext({
      permissions: [Permission.READ_RECORDS, Permission.WRITE_RECORDS, Permission.READ_USERS],
    });

    expect(guard.canActivate(context)).toBe(true);
  });

  it('should deny access when no user is on the request', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Permission.READ_RECORDS]);
    const context = createMockContext(undefined);

    expect(guard.canActivate(context)).toBe(false);
  });

  it('should throw ForbiddenException when user lacks a required permission', () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValue([Permission.READ_RECORDS, Permission.DELETE_RECORDS]);
    const context = createMockContext({
      permissions: [Permission.READ_RECORDS],
    });

    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
    expect(() => guard.canActivate(context)).toThrow('Insufficient permissions for this resource');
  });

  it('should throw ForbiddenException when user has no permissions property', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Permission.ACCESS_ADMIN]);
    const context = createMockContext({});

    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
  });

  it('should call reflector with correct metadata key and context targets', () => {
    const spy = jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
    const context = createMockContext({ permissions: [] });

    guard.canActivate(context);

    expect(spy).toHaveBeenCalledWith(PERMISSIONS_KEY, [context.getHandler(), context.getClass()]);
  });
});
