import { UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash } from 'crypto';
import { RefreshTokenService } from './refresh-token.service';

const REFRESH_TOKENS_REPOSITORY = 'RefreshTokensRepository';
const TOKEN_ISSUER = 'TokenIssuerService';
const AUDIT_SERVICE = 'AuditService';

const NOW = new Date('2026-01-01T12:00:00.000Z');
const REFRESH_EXPIRY = new Date('2026-01-08T12:00:00.000Z');
const RAW_TOKEN = 'raw-refresh-token';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const PAYLOAD = { sub: 'user-1', sid: 'session-1', fid: 'family-1', jti: 'token-1' };

function baseRecord() {
  return {
    id: 'token-1',
    familyId: 'family-1',
    sessionId: 'session-1',
    userId: 'user-1',
    tokenHash: sha256(RAW_TOKEN),
    parentTokenId: null as string | null,
    rotatedAt: null as Date | null,
    revokedAt: null as Date | null,
    expiresAt: new Date(NOW.getTime() + 60_000),
  };
}

function makeRecord(overrides: Partial<ReturnType<typeof baseRecord>> = {}) {
  return { ...baseRecord(), ...overrides };
}

function makeRepo() {
  return {
    create: jest.fn<Promise<void>, [ReturnType<typeof baseRecord>]>().mockResolvedValue(undefined),
    findById: jest.fn(),
    revokeFamily: jest.fn<Promise<void>, [string, Date]>().mockResolvedValue(undefined),
    markRotatedIfActive: jest.fn<Promise<boolean>, [string, Date]>().mockResolvedValue(true),
  };
}

function makeTokenIssuer() {
  return {
    signRefreshToken: jest.fn((payload: typeof PAYLOAD) => `refresh-${payload.jti}`),
    signAccessToken: jest.fn((payload: { sub: string }) =>
      Promise.resolve(`access-${payload.sub}`)
    ),
    verifyRefreshToken: jest.fn(),
    getRefreshTokenExpiry: jest.fn(() => REFRESH_EXPIRY),
  };
}

function makeAudit() {
  return { record: jest.fn<Promise<void>, [unknown]>().mockResolvedValue(undefined) };
}

describe('RefreshTokenService', () => {
  let service: RefreshTokenService;
  let repo: ReturnType<typeof makeRepo>;
  let tokenIssuer: ReturnType<typeof makeTokenIssuer>;
  let audit: ReturnType<typeof makeAudit>;

  beforeEach(async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });

    repo = makeRepo();
    tokenIssuer = makeTokenIssuer();
    audit = makeAudit();

    // The service's constructor parameter types are not imported, so their design-time
    // metadata is `Object` and Nest cannot resolve them by class; a factory wires them by token.
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: REFRESH_TOKENS_REPOSITORY, useValue: repo },
        { provide: TOKEN_ISSUER, useValue: tokenIssuer },
        { provide: AUDIT_SERVICE, useValue: audit },
        {
          provide: RefreshTokenService,
          inject: [REFRESH_TOKENS_REPOSITORY, TOKEN_ISSUER, AUDIT_SERVICE],
          useFactory: (r: never, t: never, a: never) => new RefreshTokenService(r, t, a),
        },
      ],
    }).compile();

    service = moduleRef.get(RefreshTokenService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function expectNoNewToken() {
    expect(repo.create).not.toHaveBeenCalled();
    expect(tokenIssuer.signRefreshToken).not.toHaveBeenCalled();
    expect(tokenIssuer.signAccessToken).not.toHaveBeenCalled();
  }

  describe('issueInitialFamily', () => {
    it('signs a refresh token, stores its record and returns the token pair', async () => {
      const result = await service.issueInitialFamily('user-1', 'session-1');

      expect(tokenIssuer.signRefreshToken).toHaveBeenCalledTimes(1);
      const signed = tokenIssuer.signRefreshToken.mock.calls[0][0];
      expect(Object.keys(signed).sort()).toEqual(['fid', 'jti', 'sid', 'sub']);
      expect(signed.sub).toBe('user-1');
      expect(signed.sid).toBe('session-1');
      expect(typeof signed.fid).toBe('string');
      expect(typeof signed.jti).toBe('string');
      expect(signed.fid).not.toBe(signed.jti);

      expect(repo.create).toHaveBeenCalledTimes(1);
      expect(repo.create).toHaveBeenCalledWith({
        id: signed.jti,
        familyId: signed.fid,
        sessionId: 'session-1',
        userId: 'user-1',
        tokenHash: sha256(`refresh-${signed.jti}`),
        parentTokenId: null,
        rotatedAt: null,
        revokedAt: null,
        expiresAt: REFRESH_EXPIRY,
      });

      expect(tokenIssuer.signAccessToken).toHaveBeenCalledWith({ sub: 'user-1', sid: 'session-1' });
      expect(result).toEqual({
        accessToken: 'access-user-1',
        refreshToken: `refresh-${signed.jti}`,
        familyId: signed.fid,
      });
    });

    it('stores the SHA-256 hex digest of the refresh token, never the raw token', async () => {
      const { refreshToken } = await service.issueInitialFamily('user-1', 'session-1');

      const stored = repo.create.mock.calls[0][0];
      expect(stored.tokenHash).toBe(createHash('sha256').update(refreshToken).digest('hex'));
      expect(stored.tokenHash).not.toBe(refreshToken);
      expect(Object.values(stored)).not.toContain(refreshToken);
    });

    it('creates distinct families and token ids on each call', async () => {
      const first = await service.issueInitialFamily('user-1', 'session-1');
      const second = await service.issueInitialFamily('user-1', 'session-1');

      const [firstRecord, secondRecord] = repo.create.mock.calls.map((call) => call[0]);
      expect(first.familyId).not.toBe(second.familyId);
      expect(first.refreshToken).not.toBe(second.refreshToken);
      expect(firstRecord.id).not.toBe(secondRecord.id);
      expect(firstRecord.familyId).not.toBe(secondRecord.familyId);
    });
  });

  describe('rotateRefreshToken', () => {
    it('marks the current token rotated and issues the next one in the same family', async () => {
      tokenIssuer.verifyRefreshToken.mockResolvedValue(PAYLOAD);
      repo.findById.mockResolvedValue(makeRecord());

      const result = await service.rotateRefreshToken(RAW_TOKEN);

      expect(tokenIssuer.verifyRefreshToken).toHaveBeenCalledWith(RAW_TOKEN);
      expect(repo.findById).toHaveBeenCalledWith('token-1');
      expect(repo.markRotatedIfActive).toHaveBeenCalledWith('token-1', NOW);

      const signed = tokenIssuer.signRefreshToken.mock.calls[0][0];
      expect(Object.keys(signed).sort()).toEqual(['fid', 'jti', 'sid', 'sub']);
      expect(signed).toMatchObject({ sub: 'user-1', sid: 'session-1', fid: 'family-1' });
      expect(typeof signed.jti).toBe('string');
      expect(signed.jti).not.toBe('token-1');

      const nextRefreshToken = `refresh-${signed.jti}`;
      expect(repo.create).toHaveBeenCalledTimes(1);
      expect(repo.create).toHaveBeenCalledWith({
        id: signed.jti,
        familyId: 'family-1',
        sessionId: 'session-1',
        userId: 'user-1',
        tokenHash: sha256(nextRefreshToken),
        parentTokenId: 'token-1',
        rotatedAt: null,
        revokedAt: null,
        expiresAt: REFRESH_EXPIRY,
      });

      expect(repo.markRotatedIfActive.mock.invocationCallOrder[0]).toBeLessThan(
        repo.create.mock.invocationCallOrder[0]
      );

      expect(result).toEqual({
        accessToken: 'access-user-1',
        refreshToken: nextRefreshToken,
        familyId: 'family-1',
      });
      expect(repo.revokeFamily).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('revokes the payload family and rejects a token missing from the repository', async () => {
      tokenIssuer.verifyRefreshToken.mockResolvedValue(PAYLOAD);
      repo.findById.mockResolvedValue(null);

      const promise = service.rotateRefreshToken(RAW_TOKEN);
      await expect(promise).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(promise).rejects.toThrow('Invalid refresh token');

      expect(repo.revokeFamily).toHaveBeenCalledWith('family-1', NOW);
      expect(repo.markRotatedIfActive).not.toHaveBeenCalled();
      expectNoNewToken();
    });

    it('revokes the payload family and rejects a token whose hash does not match', async () => {
      tokenIssuer.verifyRefreshToken.mockResolvedValue(PAYLOAD);
      repo.findById.mockResolvedValue(makeRecord({ tokenHash: sha256('another-token') }));

      const promise = service.rotateRefreshToken(RAW_TOKEN);
      await expect(promise).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(promise).rejects.toThrow('Invalid refresh token');

      expect(repo.revokeFamily).toHaveBeenCalledWith('family-1', NOW);
      expect(repo.markRotatedIfActive).not.toHaveBeenCalled();
      expectNoNewToken();
    });

    it('rejects without revoking when the payload has no family and no record exists', async () => {
      tokenIssuer.verifyRefreshToken.mockResolvedValue({ ...PAYLOAD, fid: undefined });
      repo.findById.mockResolvedValue(null);

      const promise = service.rotateRefreshToken(RAW_TOKEN);
      await expect(promise).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(promise).rejects.toThrow('Invalid refresh token');

      expect(repo.revokeFamily).not.toHaveBeenCalled();
      expect(repo.markRotatedIfActive).not.toHaveBeenCalled();
      expectNoNewToken();
    });

    it.each([
      ['rotated', { rotatedAt: new Date('2025-12-31T12:00:00.000Z') }],
      ['revoked', { revokedAt: new Date('2025-12-31T12:00:00.000Z') }],
    ])('revokes the family and audits reuse of an already %s token', async (_label, overrides) => {
      tokenIssuer.verifyRefreshToken.mockResolvedValue(PAYLOAD);
      repo.findById.mockResolvedValue(makeRecord({ familyId: 'family-from-record', ...overrides }));

      const promise = service.rotateRefreshToken(RAW_TOKEN);
      await expect(promise).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(promise).rejects.toThrow('Refresh token reuse detected; token family revoked');

      expect(repo.revokeFamily).toHaveBeenCalledTimes(1);
      expect(repo.revokeFamily).toHaveBeenCalledWith('family-from-record', NOW);
      expect(audit.record).toHaveBeenCalledTimes(1);
      expect(audit.record).toHaveBeenCalledWith({
        action: 'AUTH_REFRESH_TOKEN_REUSE_DETECTED',
        actorId: 'user-1',
        resourceId: 'family-from-record',
        metadata: {
          reusedTokenId: 'token-1',
          sessionId: 'session-1',
        },
      });
      expect(repo.markRotatedIfActive).not.toHaveBeenCalled();
      expectNoNewToken();
    });

    it.each([
      ['in the past', new Date(NOW.getTime() - 1)],
      ['exactly now', new Date(NOW.getTime())],
    ])('rejects a token that expired %s', async (_label, expiresAt) => {
      tokenIssuer.verifyRefreshToken.mockResolvedValue(PAYLOAD);
      repo.findById.mockResolvedValue(makeRecord({ expiresAt }));

      const promise = service.rotateRefreshToken(RAW_TOKEN);
      await expect(promise).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(promise).rejects.toThrow('Refresh token expired');

      expect(repo.revokeFamily).not.toHaveBeenCalled();
      expect(repo.markRotatedIfActive).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
      expectNoNewToken();
    });

    it('revokes the family when a concurrent rotation already consumed the token', async () => {
      tokenIssuer.verifyRefreshToken.mockResolvedValue(PAYLOAD);
      repo.findById.mockResolvedValue(makeRecord());
      repo.markRotatedIfActive.mockResolvedValue(false);

      const promise = service.rotateRefreshToken(RAW_TOKEN);
      await expect(promise).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(promise).rejects.toThrow('Refresh token already consumed; token family revoked');

      expect(repo.markRotatedIfActive).toHaveBeenCalledWith('token-1', NOW);
      expect(repo.revokeFamily).toHaveBeenCalledWith('family-1', NOW);
      expect(audit.record).not.toHaveBeenCalled();
      expectNoNewToken();
    });

    it('propagates verification errors without touching the repository', async () => {
      const error = new Error('jwt malformed');
      tokenIssuer.verifyRefreshToken.mockRejectedValue(error);

      await expect(service.rotateRefreshToken(RAW_TOKEN)).rejects.toBe(error);

      expect(repo.findById).not.toHaveBeenCalled();
      expect(repo.revokeFamily).not.toHaveBeenCalled();
      expect(repo.markRotatedIfActive).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
      expectNoNewToken();
    });
  });
});
