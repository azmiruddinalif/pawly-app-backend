import {
  base32Decode,
  base32Encode,
  generateBackupCodes,
  generateTotpSecret,
  hashBackupCode,
  otpauthUrl,
  totpCode,
  totpStep,
  verifyTotp,
} from './totp';

// RFC 6238 appendix B test secret ("12345678901234567890") and SHA-1 vectors (8 digits there;
// the last 6 digits are what a 6-digit generator returns).
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));
const vectors: [number, string][] = [
  [59, '287082'],
  [1111111109, '081804'],
  [1111111111, '050471'],
  [1234567890, '005924'],
  [2000000000, '279037'],
];

describe('totp', () => {
  it.each(vectors)('matches the RFC 6238 vector at t=%i', (seconds, code) => {
    expect(totpCode(RFC_SECRET, totpStep(seconds * 1000))).toBe(code);
  });

  it('round-trips base32', () => {
    const bytes = Buffer.from([0, 1, 2, 250, 255, 128, 64]);
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    expect(() => base32Decode('not*base32')).toThrow();
  });

  it('generates 160-bit secrets', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(secret)).toHaveLength(20);
    expect(generateTotpSecret()).not.toBe(secret);
  });

  it('accepts the current code and one step of drift, and returns the step', () => {
    const now = 1_700_000_000_000;
    const step = totpStep(now);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step), { now })).toBe(step);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 1), { now })).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step + 1), { now })).toBe(step + 1);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 2), { now })).toBeNull();
  });

  it('refuses malformed codes and replays of a used step', () => {
    const now = 1_700_000_000_000;
    const step = totpStep(now);
    const code = totpCode(RFC_SECRET, step);
    expect(verifyTotp(RFC_SECRET, '12345', { now })).toBeNull();
    expect(verifyTotp(RFC_SECRET, 'abcdef', { now })).toBeNull();
    expect(verifyTotp(RFC_SECRET, code, { now, lastUsedStep: step })).toBeNull();
  });

  it('builds an otpauth link for authenticator apps', () => {
    const url = new URL(otpauthUrl('ABC234', 'ops@pawly.app'));
    expect(url.protocol).toBe('otpauth:');
    expect(url.host).toBe('totp');
    expect(decodeURIComponent(url.pathname)).toBe('/Pawly Admin:ops@pawly.app');
    expect(url.searchParams.get('secret')).toBe('ABC234');
    expect(url.searchParams.get('issuer')).toBe('Pawly Admin');
  });
});

describe('backup codes', () => {
  it('generates 10 unambiguous ABCD-2345 codes', () => {
    const codes = generateBackupCodes();
    expect(codes).toHaveLength(10);
    for (const code of codes) expect(code).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(new Set(codes).size).toBe(10);
  });

  it('hashes codes ignoring case, spaces and the dash', () => {
    expect(hashBackupCode('abcd-2345')).toBe(hashBackupCode('ABCD2345'));
    expect(hashBackupCode(' ABCD 2345 ')).toBe(hashBackupCode('ABCD-2345'));
    expect(hashBackupCode('ABCD-2345')).toMatch(/^[a-f0-9]{64}$/);
  });
});
