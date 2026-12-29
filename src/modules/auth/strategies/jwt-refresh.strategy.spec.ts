import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtRefreshStrategy, JwtRefreshPayload } from './jwt-refresh.strategy';

describe('JwtRefreshStrategy', () => {
  const validRefreshSecret = 'a-very-secure-refresh-secret-at-least-32-chars';

  function createStrategy() {
    const configService = {
      get: jest.fn((key: string) => {
        if (key === 'JWT_REFRESH_SECRET') return validRefreshSecret;
        if (key === 'jwt') return undefined;
        return undefined;
      }),
    } as unknown as ConfigService;

    return new JwtRefreshStrategy(configService);
  }

  it('throws if neither JWT_REFRESH_SECRET nor JWT_SECRET is >= 32 characters', () => {
    const shortConfig = {
      get: jest.fn((key: string) => (key === 'JWT_REFRESH_SECRET' ? 'short' : undefined)),
    } as unknown as ConfigService;

    expect(() => new JwtRefreshStrategy(shortConfig)).toThrow(
      'JWT_REFRESH_SECRET or JWT_SECRET must be configured with at least 32 characters',
    );
  });

  it('returns the expected payload for a valid refresh token payload', async () => {
    const strategy = createStrategy();
    const payload: JwtRefreshPayload = {
      sub: 'user-456',
      email: 'refresh@example.com',
      role: 'clinician',
      tokenId: 'session-token-1',
      jti: 'refresh-jti-1',
      exp: Math.floor(Date.now() / 1000) + 3600,
    };

    const result = await strategy.validate(payload);

    expect(result).toEqual({
      sub: 'user-456',
      email: 'refresh@example.com',
      role: 'clinician',
      tokenId: 'session-token-1',
      jti: 'refresh-jti-1',
    });
  });

  it('rejects payloads missing tokenId or sub or with expired exp', async () => {
    const strategy = createStrategy();

    await expect(
      strategy.validate({
        sub: 'user-456',
        email: 'refresh@example.com',
        role: 'clinician',
        tokenId: '',
      }),
    ).rejects.toThrow(new UnauthorizedException('Invalid refresh token'));

    await expect(
      strategy.validate({
        sub: '',
        email: 'refresh@example.com',
        role: 'clinician',
        tokenId: 'session-token-1',
      }),
    ).rejects.toThrow(new UnauthorizedException('Invalid refresh token'));

    await expect(
      strategy.validate({
        sub: 'user-456',
        email: 'refresh@example.com',
        role: 'clinician',
        tokenId: 'session-token-1',
        exp: Math.floor(Date.now() / 1000) - 60,
      }),
    ).rejects.toThrow(new UnauthorizedException('Refresh token has expired'));
  });
});
