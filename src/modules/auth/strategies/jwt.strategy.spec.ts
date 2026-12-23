import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { JwtStrategy, JwtPayload } from './jwt.strategy';
import { TokenBlacklist, TokenType } from '@/database/entities/token-blacklist.entity';

describe('JwtStrategy', () => {
  const validSecret = 'a-very-secure-jwt-secret-with-at-least-32-chars';

  function createStrategy(blacklistResult: Partial<TokenBlacklist> | null = null) {
    const configService = {
      get: jest.fn((key: string, defaultValue?: string) => {
        if (key === 'JWT_SECRET') return validSecret;
        if (key === 'JWT_ISSUER') return 'stellar-uzima';
        if (key === 'JWT_AUDIENCE') return 'stellar-uzima-api';
        return defaultValue;
      }),
    } as unknown as ConfigService;

    const tokenBlacklistRepo = {
      findOne: jest.fn().mockResolvedValue(blacklistResult),
    } as unknown as Repository<TokenBlacklist>;

    return {
      strategy: new JwtStrategy(configService, tokenBlacklistRepo),
      tokenBlacklistRepo,
    };
  }

  it('throws if JWT_SECRET is missing or shorter than 32 characters', () => {
    const shortConfig = {
      get: jest.fn().mockReturnValue('too-short'),
    } as unknown as ConfigService;
    const repo = { findOne: jest.fn() } as unknown as Repository<TokenBlacklist>;

    expect(() => new JwtStrategy(shortConfig, repo)).toThrow(
      'JWT_SECRET must be configured with at least 32 characters',
    );
  });

  it('returns user context for a valid non-revoked payload', async () => {
    const { strategy, tokenBlacklistRepo } = createStrategy(null);
    const payload: JwtPayload = {
      sub: 'user-123',
      email: 'user@example.com',
      role: 'patient',
      jti: 'jti-abc',
      iat: 1700000000,
      exp: 1700003600,
    };

    const result = await strategy.validate({} as Request, payload);

    expect(tokenBlacklistRepo.findOne).toHaveBeenCalledWith({
      where: { token: 'jti-abc', tokenType: TokenType.ACCESS },
      select: ['id'],
    });
    expect(result).toEqual({
      userId: 'user-123',
      email: 'user@example.com',
      role: 'patient',
      jti: 'jti-abc',
      iat: 1700000000,
      exp: 1700003600,
    });
  });

  it('throws UnauthorizedException when the access token jti is blacklisted', async () => {
    const { strategy } = createStrategy({ id: 'revoked-1' });
    const payload: JwtPayload = {
      sub: 'user-123',
      email: 'user@example.com',
      jti: 'revoked-jti',
    };

    await expect(strategy.validate({} as Request, payload)).rejects.toThrow(
      new UnauthorizedException('Access token has been revoked'),
    );
  });
});
