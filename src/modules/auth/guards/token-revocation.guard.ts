
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import {
  TokenBlacklist,
  TokenType,
} from '@/database/entities/token-blacklist.entity';

/**
 * Guard that checks whether an access token has been revoked.
 *
 * Works alongside JwtAuthGuard to provide immediate token revocation.
 */
@Injectable()
export class TokenRevocationGuard implements CanActivate {
  private readonly logger = new Logger(TokenRevocationGuard.name);

  private readonly bearerPrefix = 'Bearer ';

  constructor(
    @InjectRepository(TokenBlacklist)
    private readonly tokenBlacklistRepo: Repository<TokenBlacklist>,
  ) {}

  /**
   * Determines whether the incoming request can proceed.
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      headers?: {
        authorization?: string;
      };
      url?: string;
    }>();

    const authHeader = request.headers?.authorization;

    // Allow JwtAuthGuard to handle missing or invalid tokens.
    if (!authHeader?.startsWith(this.bearerPrefix)) {
      return true;
    }

    const token = authHeader.slice(this.bearerPrefix.length);

    try {
      const blacklisted = await this.tokenBlacklistRepo.findOne({
        where: {
          token,
          tokenType: TokenType.ACCESS,
        },
        select: ['id'],
      });

      if (blacklisted) {
        this.logger.warn(
          `Rejected revoked access token for request to ${request.url}`,
        );

        throw new UnauthorizedException(
          'Access token has been revoked',
        );
      }

      return true;
    } catch (error: unknown) {
      // Preserve unauthorized responses for revoked tokens.
      if (error instanceof UnauthorizedException) {
        throw error;
      }

      // Fail open when the blacklist database is unavailable.
      this.logger.error(
        `Token revocation check failed: ${this.getErrorMessage(error)}`,
      );

      return true;
    }
  }

  /**
   * Safely extracts an error message.
   */
  private getErrorMessage(error: unknown): string {
    return error instanceof Error
      ? error.message
      : String(error);
  }
}
