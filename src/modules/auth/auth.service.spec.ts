import { Language, Prisma, UserRole } from '@prisma/client';
import { hashPassword } from '../../common/security/password-hasher';
import { mockPrisma, mockRedis, type PrismaMock } from '../../testing';
import { AuthService } from './auth.service';

const TOKENS = {
  accessToken: 'access',
  refreshToken: 'refresh',
  tokenType: 'Bearer',
  expiresIn: 900,
};

const user = (fields: object = {}) => ({
  id: 'user-1',
  email: 'parent@pawly.test',
  username: 'parent',
  phone: '+8801700000001',
  passwordHash: null as string | null,
  googleId: null,
  appleId: null,
  roles: [UserRole.PET_PARENT],
  displayName: 'Parent',
  avatarUrl: null,
  language: Language.EN,
  country: 'BD',
  state: null,
  timezone: 'Asia/Dhaka',
  emailVerifiedAt: new Date(),
  phoneVerifiedAt: null,
  deletionRequestedAt: null,
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...fields,
});

describe('AuthService', () => {
  let prisma: PrismaMock;
  let redis: ReturnType<typeof mockRedis>;
  const otp = { issue: jest.fn(), verify: jest.fn() };
  const tokens = {
    issue: jest.fn(),
    rotate: jest.fn(),
    revokeSession: jest.fn(),
    revokeAll: jest.fn(),
    listSessions: jest.fn(),
    revokeOwnSession: jest.fn(),
    switchWorkspace: jest.fn(),
  };
  const provisioning = { createAccount: jest.fn() };
  const captcha = { verify: jest.fn() };
  const google = { verify: jest.fn() };
  const apple = { verify: jest.fn() };
  const messaging = { sendSms: jest.fn(), sendEmail: jest.fn() };
  let service: AuthService;
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await hashPassword('Correct-horse-1');
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = mockPrisma();
    redis = mockRedis();
    otp.issue.mockResolvedValue({
      code: '123456',
      expiresInSeconds: 600,
      resendAvailableInSeconds: 60,
    });
    otp.verify.mockResolvedValue(undefined);
    tokens.issue.mockResolvedValue(TOKENS);
    provisioning.createAccount.mockImplementation((account: object) =>
      Promise.resolve(user(account)),
    );
    prisma.user.update.mockImplementation(({ data }: { data: object }) =>
      Promise.resolve(user(data)),
    );
    service = new AuthService(
      prisma as never,
      otp as never,
      tokens as never,
      provisioning as never,
      captcha as never,
      google as never,
      apple as never,
      messaging as never,
      redis as never,
    );
  });

  describe('email registration', () => {
    it('refuses an email that is already registered', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'user-1' });
      await expect(service.sendRegistrationOtp('parent@pawly.test')).rejects.toMatchObject({
        status: 409,
      });
      expect(otp.issue).not.toHaveBeenCalled();
    });

    it('emails a code, then trades it for a 30-minute registration token', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(service.sendRegistrationOtp('new@pawly.test')).resolves.toMatchObject({
        email: 'new@pawly.test',
        expiresInSeconds: 600,
      });
      expect(messaging.sendEmail).toHaveBeenCalledWith(
        'new@pawly.test',
        'otp',
        Language.EN,
        { code: '123456', minutes: 10 },
        'otp:register',
      );

      const { registrationToken, expiresInSeconds } = await service.verifyRegistrationOtp(
        'new@pawly.test',
        '123456',
      );
      expect(expiresInSeconds).toBe(1800);
      expect(redis.set).toHaveBeenCalledWith(
        `registration:${registrationToken}`,
        'new@pawly.test',
        'EX',
        1800,
      );
    });

    it('creates the account with a hashed password and signs in', async () => {
      await redis.set('registration:tok', 'new@pawly.test');
      const result = await service.register(
        {
          registrationToken: 'tok',
          username: 'newbie',
          phone: '+8801700000099',
          password: 'Str0ng-pass!',
          confirmPassword: 'Str0ng-pass!',
          captchaToken: 'c',
        },
        { ipAddress: '1.1.1.1' },
      );
      const account = provisioning.createAccount.mock.calls[0][0] as {
        email: string;
        passwordHash: string;
      };
      expect(account.email).toBe('new@pawly.test');
      expect(account.passwordHash).toMatch(/^scrypt\$/);
      expect(result).toMatchObject({ accessToken: 'access', isNewUser: true });
      expect(redis.del).toHaveBeenCalledWith('registration:tok');
    });

    it('rejects an expired registration token and mismatched passwords', async () => {
      await expect(
        service.register(
          {
            registrationToken: 'gone',
            password: 'a-password',
            confirmPassword: 'a-password',
          } as never,
          {},
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'REGISTRATION_TOKEN_INVALID' }),
      });
      await expect(
        service.register(
          {
            registrationToken: 'tok',
            password: 'one-password',
            confirmPassword: 'two-password',
          } as never,
          {},
        ),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('maps a duplicate username to 409', async () => {
      await redis.set('registration:tok', 'new@pawly.test');
      provisioning.createAccount.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: 't',
          meta: { target: ['username'] },
        }),
      );
      await expect(
        service.register(
          {
            registrationToken: 'tok',
            username: 'taken',
            password: 'Str0ng-pass!',
            confirmPassword: 'Str0ng-pass!',
          } as never,
          {},
        ),
      ).rejects.toMatchObject({ status: 409 });
    });
  });

  describe('password login', () => {
    it('signs in by email, username or phone', async () => {
      prisma.user.findFirst.mockResolvedValue(user({ passwordHash }));
      await expect(
        service.login({ identifier: ' Parent@Pawly.test ', password: 'Correct-horse-1' }, {}),
      ).resolves.toMatchObject({ isNewUser: false });
      const where = (prisma.user.findFirst.mock.calls[0][0] as { where: { OR: object[] } }).where;
      expect(where.OR).toEqual([{ email: 'parent@pawly.test' }, { username: 'parent@pawly.test' }]);

      await service.login({ identifier: '+8801700000001', password: 'Correct-horse-1' }, {});
      const phoneWhere = (prisma.user.findFirst.mock.calls[1][0] as { where: { OR: object[] } })
        .where;
      expect(phoneWhere.OR).toContainEqual({ phone: '+8801700000001' });
    });

    it('gives the same error for an unknown account and a wrong password', async () => {
      prisma.user.findFirst.mockResolvedValueOnce(null);
      await expect(
        service.login({ identifier: 'nobody', password: 'x' }, {}),
      ).rejects.toMatchObject({
        status: 401,
        response: expect.objectContaining({ error: 'INVALID_CREDENTIALS' }),
      });
      prisma.user.findFirst.mockResolvedValueOnce(user({ passwordHash }));
      await expect(
        service.login({ identifier: 'parent', password: 'wrong' }, {}),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'INVALID_CREDENTIALS' }),
      });
      expect(tokens.issue).not.toHaveBeenCalled();
    }, 20_000);

    it('cancels a pending account deletion on sign-in', async () => {
      prisma.user.findFirst.mockResolvedValue(
        user({ passwordHash, deletionRequestedAt: new Date() }),
      );
      await service.login({ identifier: 'parent', password: 'Correct-horse-1' }, {});
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { deletionRequestedAt: null },
      });
    });
  });

  describe('phone sign-in', () => {
    it('texts the code in the user language', async () => {
      prisma.user.findUnique.mockResolvedValueOnce({ language: Language.BN });
      await expect(service.sendPhoneOtp('+8801700000001')).resolves.toMatchObject({
        isRegistered: true,
      });
      expect((messaging.sendSms.mock.calls[0] as string[])[1]).toContain('123456');
      expect((messaging.sendSms.mock.calls[0] as string[])[1]).toContain('Pawly কোড');

      prisma.user.findUnique.mockResolvedValueOnce(null);
      await expect(service.sendPhoneOtp('+8801700000002')).resolves.toMatchObject({
        isRegistered: false,
      });
      expect((messaging.sendSms.mock.calls[1] as string[])[1]).toContain(
        'Your Pawly code is 123456',
      );
    });

    it('signs in an existing user and marks the phone verified', async () => {
      prisma.user.findUnique.mockResolvedValue(user());
      await expect(
        service.signInWithPhone({ phone: '+8801700000001', otp: '123456' }, {}),
      ).resolves.toMatchObject({ isNewUser: false });
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ phoneVerifiedAt: expect.any(Date) }),
        }),
      );
    });

    it('creates an account with a generated username on first sign-in, retrying collisions', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      provisioning.createAccount
        .mockRejectedValueOnce(
          new Prisma.PrismaClientKnownRequestError('dup', {
            code: 'P2002',
            clientVersion: 't',
            meta: { target: ['username'] },
          }),
        )
        .mockImplementationOnce((account: object) => Promise.resolve(user(account)));
      const result = await service.signInWithPhone({ phone: '+8801700000077', otp: '123456' }, {});
      expect(result.isNewUser).toBe(true);
      expect(provisioning.createAccount).toHaveBeenCalledTimes(2);
      expect(
        (provisioning.createAccount.mock.calls[1][0] as { username: string }).username,
      ).toMatch(/^pawly_\d+$/);
    });

    it('rejects a wrong code without touching accounts', async () => {
      otp.verify.mockRejectedValueOnce(new Error('OTP_INCORRECT'));
      await expect(
        service.signInWithPhone({ phone: '+8801700000001', otp: '000000' }, {}),
      ).rejects.toThrow('OTP_INCORRECT');
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('Google sign-in', () => {
    const identity = {
      googleId: 'g-1',
      email: 'parent@pawly.test',
      emailVerified: true,
      name: 'Parent',
    };

    it('signs in a linked account', async () => {
      google.verify.mockResolvedValue(identity);
      prisma.user.findUnique.mockResolvedValueOnce(user({ googleId: 'g-1' }));
      await expect(service.signInWithGoogle({ idToken: 't' }, {})).resolves.toMatchObject({
        isNewUser: false,
      });
    });

    it('links a verified Google email to the existing account', async () => {
      google.verify.mockResolvedValue(identity);
      prisma.user.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(user());
      await service.signInWithGoogle({ idToken: 't' }, {});
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ googleId: 'g-1' }) }),
      );
    });

    it('refuses to link an unverified Google email', async () => {
      google.verify.mockResolvedValue({ ...identity, emailVerified: false });
      prisma.user.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(user());
      await expect(service.signInWithGoogle({ idToken: 't' }, {})).rejects.toMatchObject({
        status: 409,
      });
    });

    it('creates a new account from the email name', async () => {
      google.verify.mockResolvedValue({ ...identity, email: 'new.person@gmail.com' });
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(service.signInWithGoogle({ idToken: 't' }, {})).resolves.toMatchObject({
        isNewUser: true,
      });
      expect(
        (provisioning.createAccount.mock.calls[0][0] as { username: string }).username,
      ).toMatch(/^new\.person_\d+$/);
    });
  });

  describe('Apple sign-in', () => {
    it('creates an account even without an email (hidden by the user)', async () => {
      apple.verify.mockResolvedValue({ appleId: 'a-1', email: null, emailVerified: false });
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(service.signInWithApple({ identityToken: 't' }, {})).resolves.toMatchObject({
        isNewUser: true,
      });
      expect(
        (provisioning.createAccount.mock.calls[0][0] as { username: string }).username,
      ).toMatch(/^pawly_\d+$/);
    });

    it('links a verified Apple email to the existing account', async () => {
      apple.verify.mockResolvedValue({
        appleId: 'a-1',
        email: 'parent@pawly.test',
        emailVerified: true,
      });
      prisma.user.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(user());
      await service.signInWithApple({ identityToken: 't' }, {});
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { appleId: 'a-1' } }),
      );
    });
  });

  describe('password reset', () => {
    it('does not reveal whether the email exists', async () => {
      prisma.user.findUnique.mockResolvedValueOnce(null);
      await expect(service.forgotPassword('nobody@pawly.test')).resolves.toBeUndefined();
      expect(otp.issue).not.toHaveBeenCalled();
    });

    it('sets a new password and signs out every session', async () => {
      prisma.user.findUnique.mockResolvedValue(user());
      await service.resetPassword({
        email: 'parent@pawly.test',
        otp: '123456',
        newPassword: 'New-pass-123',
        confirmPassword: 'New-pass-123',
      });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { passwordHash: expect.stringMatching(/^scrypt\$/) },
      });
      expect(tokens.revokeAll).toHaveBeenCalledWith('user-1');
    });
  });

  it('delegates session management to TokenService', async () => {
    await service.refresh('r', {});
    await service.logout('s1');
    await service.logoutEverywhere('user-1');
    await service.listSessions('user-1', 's1');
    await service.revokeSession('user-1', 's2');
    await service.switchHousehold('user-1', 's1', 'ws-2', {});
    expect(tokens.rotate).toHaveBeenCalledWith('r', {});
    expect(tokens.revokeSession).toHaveBeenCalledWith('s1');
    expect(tokens.revokeAll).toHaveBeenCalledWith('user-1');
    expect(tokens.switchWorkspace).toHaveBeenCalledWith('user-1', 's1', 'ws-2', {});
  });
});
