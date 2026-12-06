import { hashPassword, verifyPassword } from './password-hasher';

describe('password hasher', () => {
  it('verifies the original password and rejects others', async () => {
    const hash = await hashPassword('Correct-horse-1');

    expect(hash).toMatch(/^scrypt\$32768\$8\$1\$/);
    await expect(verifyPassword('Correct-horse-1', hash)).resolves.toBe(true);
    await expect(verifyPassword('wrong-password-1', hash)).resolves.toBe(false);
  });

  it('salts every hash', async () => {
    expect(await hashPassword('same-password-1')).not.toBe(await hashPassword('same-password-1'));
  });

  it('rejects malformed stored hashes', async () => {
    await expect(verifyPassword('anything', 'not-a-hash')).resolves.toBe(false);
  });
});
