import * as crypto from 'crypto';

const VALID_KEY = '0123456789abcdef0123456789abcdef';

describe('HealthProfile AES key validation', () => {
  const originalKey = process.env.AES_KEY;

  afterEach(() => {
    if (originalKey === undefined) {
      delete process.env.AES_KEY;
    } else {
      process.env.AES_KEY = originalKey;
    }
    jest.resetModules();
  });

  function loadEntity(envKey?: string) {
    if (envKey === undefined) {
      delete process.env.AES_KEY;
    } else {
      process.env.AES_KEY = envKey;
    }
    jest.resetModules();
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('./health-profile.entity').HealthProfile;
  }

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['too short', 'short-key'],
    ['too long', `${VALID_KEY}x`],
    ['empty whitespace', '   '],
  ])('throws at module initialization when AES_KEY is %s', (_label, key) => {
    expect(() => loadEntity(key)).toThrow(/AES_KEY/);
    expect(() => loadEntity(key)).toThrow(/exactly 32 bytes/);
  });

  it('rejects 32 characters that exceed 32 bytes in UTF-8', () => {
    // Each "é" is 2 bytes in UTF-8, so 32 characters is 64 bytes.
    expect(() => loadEntity('é'.repeat(32))).toThrow(/exactly 32 bytes/);
  });

  it('accepts a 32-byte key and encrypts chronicConditions', () => {
    const Entity = loadEntity(VALID_KEY);
    const profile = new Entity();
    profile.chronicConditions = 'diabetes';
    profile.encryptChronicConditions();

    expect(profile.chronicConditions).toMatch(/^[0-9a-f]{32}:[0-9a-f]+$/);

    const [ivHex, encryptedHex] = profile.chronicConditions.split(':');
    const decipher = crypto.createDecipheriv(
      'aes-256-cbc',
      Buffer.from(VALID_KEY, 'utf8'),
      Buffer.from(ivHex, 'hex')
    );
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(encryptedHex, 'hex')),
      decipher.final(),
    ]).toString('utf8');

    expect(decrypted).toBe('diabetes');
  });

  it('leaves null chronicConditions unchanged', () => {
    const Entity = loadEntity(VALID_KEY);
    const profile = new Entity();
    profile.chronicConditions = null;
    profile.encryptChronicConditions();

    expect(profile.chronicConditions).toBeNull();
  });
});
