
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { ROLES_KEY } from '../decorators/roles.decorator';
import { Role } from '../enums/role.enum';

/**
 * Enforces role-based access control.
 *
 * Retrieves required roles from the @Roles() decorator
 * and validates them against the authenticated user's role.
 *
 * Routes without role requirements are allowed through.
 * Access is denied when the authenticated user is missing,
 * has no assigned role, or does not meet the role requirements.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
  ) {}

  /**
   * Determines whether the authenticated user has the required role.
   */
  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<Role[]>(
      ROLES_KEY,
      [
        context.getHandler(),
        context.getClass(),
      ],
    );

    // Allow access when no roles are required.
    if (!requiredRoles?.length) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      user?: {
        role?: Role;
      };
    }>();

    const userRole = request.user?.role;

    // Deny access when the user is missing or lacks a required role.
    if (!userRole || !requiredRoles.includes(userRole)) {
      throw new ForbiddenException(
        'You do not have permission (role required)',
      );
    }

    return true;
  }
}
