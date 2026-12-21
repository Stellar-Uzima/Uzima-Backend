
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { PERMISSIONS_KEY } from '../decorators/permissions.decorator';
import { Permission } from '../enums/permission.enum';

/**
 * Enforces granular permission-based access control.
 *
 * Retrieves required permissions from the @Permissions() decorator
 * and verifies that the authenticated user possesses all of them.
 *
 * Routes without permission requirements are allowed through.
 * Access is denied when the user is unauthenticated or lacks
 * any of the required permissions.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
  ) {}

  /**
   * Determines whether the authenticated user has all required permissions.
   */
  canActivate(context: ExecutionContext): boolean {
    const requiredPermissions = this.reflector.getAllAndOverride<
      Permission[]
    >(PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // Allow access when no permissions are required.
    if (!requiredPermissions?.length) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      user?: {
        permissions?: Permission[];
      };
    }>();

    const user = request.user;

    // Deny access when the authenticated user is unavailable.
    if (!user) {
      return false;
    }

    const userPermissions = user.permissions ?? [];

    // Verify that the user possesses every required permission.
    const hasAllPermissions = requiredPermissions.every(
      (permission) => userPermissions.includes(permission),
    );

    if (!hasAllPermissions) {
      throw new ForbiddenException(
        'Insufficient permissions for this resource',
      );
    }

    return true;
  }
}
