import { randomBytes, randomInt } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Language, type User } from '@prisma/client';
import type Redis from 'ioredis';
import { isUniqueViolation } from '../../common/database/prisma-errors';
import { AppException } from '../../common/exceptions/app.exception';
import { hashPassword, verifyPassword } from '../../common/security/password-hasher';
import { PrismaService } from '../../database/prisma/prisma.service';
import { REDIS_CLIENT } from '../../infrastructure/cache/redis.module';
import { CaptchaVerifier } from '../../infrastructure/captcha/captcha.verifier';
import { AppleIdentityVerifier } from '../../infrastructure/identity/apple-identity.verifier';
import { GoogleIdentityVerifier } from '../../infrastructure/identity/google-identity.verifier';
import { MessagingService } from '../../infrastructure/messaging/messaging.service';
import { normalizePhone } from '../users/dto/user-fields';
import { toUserProfile } from '../users/user-profile.mapper';
import { assertPasswordsMatch, rethrowUserConflict } from '../users/users.service';
import { AccountProvisioningService, type NewAccount } from './account-provisioning.service';
import {
  type AppleSignInDto,
  type GoogleSignInDto,
  type LoginDto,
  type PhoneSignInDto,
  type RegisterDto,
  type ResetPasswordDto,
} from './dto/auth-requests.dto';
import {
  type AuthResultDto,
  type AuthTokensDto,
  type OtpSentDto,
  type PhoneOtpSentDto,
  type RegistrationTokenDto,
  type SessionDto,
} from './dto/auth-responses.dto';
import { type OtpPurpose, OtpService } from './otp.service';
import { type ClientContext, TokenService } from './token.service';

const REGISTRATION_TOKEN_TTL_SECONDS = 30 * 60;
const USERNAME_ATTEMPTS = 5;

@Injectable()
export class AuthService {
  // Compared against when the account does not exist, so response time does not reveal it.
  private dummyHash?: Promise<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly provisioning: AccountProvisioningService,
    private readonly captcha: CaptchaVerifier,
    private readonly google: GoogleIdentityVerifier,
    private readonly apple: AppleIdentityVerifier,
    private readonly messaging: MessagingService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  // ─── Email registration ──────────────────────────────────────────────────────

  async sendRegistrationOtp(email: string): Promise<OtpSentDto> {
    if (await this.prisma.user.findUnique({ where: { email }, select: { id: true } })) {
      throw new AppException(
        HttpStatus.CONFLICT,
        'EMAIL_TAKEN',
        'An account with this email already exists. Please sign in.',
        { field: 'email' },
      );
    }
    return this.sendEmailOtp('register', email);
  }

  async verifyRegistrationOtp(email: string, code: string): Promise<RegistrationTokenDto> {
    await this.otp.verify('register', email, code);
    const registrationToken = randomBytes(32).toString('base64url');
    await this.redis.set(
      this.registrationKey(registrationToken),
      email,
      'EX',
      REGISTRATION_TOKEN_TTL_SECONDS,
    );
    return { registrationToken, expiresInSeconds: REGISTRATION_TOKEN_TTL_SECONDS };
  }

  async register(dto: RegisterDto, client: ClientContext): Promise<AuthResultDto> {
    await this.captcha.verify(dto.captchaToken, client.ipAddress);
    assertPasswordsMatch(dto.password, dto.confirmPassword);

    const email = await this.redis.get(this.registrationKey(dto.registrationToken));
    if (!email) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'REGISTRATION_TOKEN_INVALID',
        'Your email verification has expired. Please verify your email again.',
      );
    }

    let user: User;
    try {
      user = await this.provisioning.createAccount(
        {
          email,
          username: dto.username,
          phone: dto.phone,
          passwordHash: await hashPassword(dto.password),
          displayName: dto.displayName,
          country: dto.country,
          state: dto.state,
          timezone: dto.timezone,
          language: dto.language,
        },
        { referralCode: dto.referralCode, ipAddress: client.ipAddress },
      );
    } catch (error) {
      rethrowUserConflict(error);
    }
    await this.redis.del(this.registrationKey(dto.registrationToken));

    return this.result(user, await this.tokens.issue(user.id, client), true);
  }

  // ─── Phone sign-in (primary method in Bangladesh) ───────────────────────────

  async sendPhoneOtp(phone: string): Promise<PhoneOtpSentDto> {
    const existing = await this.prisma.user.findUnique({
      where: { phone },
      select: { language: true },
    });
    const issued = await this.otp.issue('phone-login', phone);
    const minutes = Math.round(issued.expiresInSeconds / 60);
    const text =
      existing?.language === Language.BN
        ? `আপনার Pawly কোড ${issued.code}। ${minutes} মিনিটের মধ্যে মেয়াদোত্তীর্ণ হবে। কাউকে জানাবেন না।`
        : `Your Pawly code is ${issued.code}. It expires in ${minutes} minutes. Do not share it.`;
    await this.messaging.sendSms(phone, text, { purpose: 'otp', critical: true });
    return {
      phone,
      isRegistered: existing !== null,
      expiresInSeconds: issued.expiresInSeconds,
      resendAvailableInSeconds: issued.resendAvailableInSeconds,
    };
  }

  /** Signs in with the SMS code; creates the account on first use. */
  async signInWithPhone(dto: PhoneSignInDto, client: ClientContext): Promise<AuthResultDto> {
    await this.otp.verify('phone-login', dto.phone, dto.otp);

    const existing = await this.prisma.user.findUnique({ where: { phone: dto.phone } });
    if (existing) {
      const user = await this.prisma.user.update({
        where: { id: existing.id },
        data: {
          phoneVerifiedAt: existing.phoneVerifiedAt ?? new Date(),
          deletionRequestedAt: null,
        },
      });
      return this.result(user, await this.tokens.issue(user.id, client), false);
    }

    const user = await this.createWithGeneratedUsername(
      'pawly',
      { phone: dto.phone, phoneVerified: true, timezone: dto.timezone, language: dto.language },
      { referralCode: dto.referralCode, ipAddress: client.ipAddress },
    );
    return this.result(user, await this.tokens.issue(user.id, client), true);
  }

  // ─── Password sign-in ────────────────────────────────────────────────────────

  async login(dto: LoginDto, client: ClientContext): Promise<AuthResultDto> {
    const identifier = dto.identifier.trim().toLowerCase();
    const phone = normalizePhone(identifier);
    const user = await this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        OR: [
          { email: identifier },
          { username: identifier },
          ...(phone.startsWith('+') ? [{ phone }] : []),
        ],
      },
    });

    const valid = user?.passwordHash
      ? await verifyPassword(dto.password, user.passwordHash)
      : await verifyPassword(dto.password, await this.getDummyHash()).then(() => false);

    if (!user || !valid) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'INVALID_CREDENTIALS',
        'Incorrect email/username/phone or password',
      );
    }
    const active = await this.cancelPendingDeletion(user);
    return this.result(active, await this.tokens.issue(user.id, client), false);
  }

  // ─── Social sign-in ──────────────────────────────────────────────────────────

  async signInWithGoogle(dto: GoogleSignInDto, client: ClientContext): Promise<AuthResultDto> {
    const identity = await this.google.verify(dto.idToken);

    let user = await this.prisma.user.findUnique({ where: { googleId: identity.googleId } });
    let isNewUser = false;

    if (!user) {
      const existing = await this.prisma.user.findUnique({ where: { email: identity.email } });
      if (existing) {
        if (!identity.emailVerified) {
          throw new AppException(
            HttpStatus.CONFLICT,
            'EMAIL_TAKEN',
            'An account with this email already exists. Sign in with your password.',
          );
        }
        user = await this.prisma.user.update({
          where: { id: existing.id },
          data: {
            googleId: identity.googleId,
            emailVerifiedAt: existing.emailVerifiedAt ?? new Date(),
          },
        });
      } else {
        user = await this.createWithGeneratedUsername(
          this.usernameBase(identity.email),
          {
            email: identity.email,
            googleId: identity.googleId,
            displayName: identity.name?.slice(0, 100),
            country: dto.country,
            state: dto.state,
            timezone: dto.timezone,
          },
          { ipAddress: client.ipAddress },
        );
        isNewUser = true;
      }
    }

    const active = await this.cancelPendingDeletion(user);
    return this.result(active, await this.tokens.issue(user.id, client), isNewUser);
  }

  async signInWithApple(dto: AppleSignInDto, client: ClientContext): Promise<AuthResultDto> {
    const identity = await this.apple.verify(dto.identityToken);

    let user = await this.prisma.user.findUnique({ where: { appleId: identity.appleId } });
    let isNewUser = false;

    if (!user) {
      const existing =
        identity.email && identity.emailVerified
          ? await this.prisma.user.findUnique({ where: { email: identity.email } })
          : null;
      if (existing) {
        user = await this.prisma.user.update({
          where: { id: existing.id },
          data: { appleId: identity.appleId },
        });
      } else {
        user = await this.createWithGeneratedUsername(
          identity.email ? this.usernameBase(identity.email) : 'pawly',
          {
            email: identity.email,
            emailVerified: identity.emailVerified,
            appleId: identity.appleId,
            displayName: dto.displayName,
            country: dto.country,
            state: dto.state,
            timezone: dto.timezone,
          },
          { ipAddress: client.ipAddress },
        );
        isNewUser = true;
      }
    }

    const active = await this.cancelPendingDeletion(user);
    return this.result(active, await this.tokens.issue(user.id, client), isNewUser);
  }

  // ─── Sessions ────────────────────────────────────────────────────────────────

  refresh(refreshToken: string, client: ClientContext): Promise<AuthTokensDto> {
    return this.tokens.rotate(refreshToken, client);
  }

  logout(sessionId: string): Promise<void> {
    return this.tokens.revokeSession(sessionId);
  }

  logoutEverywhere(userId: string): Promise<void> {
    return this.tokens.revokeAll(userId);
  }

  listSessions(userId: string, sessionId: string): Promise<SessionDto[]> {
    return this.tokens.listSessions(userId, sessionId);
  }

  revokeSession(userId: string, sessionId: string): Promise<void> {
    return this.tokens.revokeOwnSession(userId, sessionId);
  }

  switchHousehold(
    userId: string,
    sessionId: string,
    workspaceId: string,
    client: ClientContext,
  ): Promise<AuthTokensDto> {
    return this.tokens.switchWorkspace(userId, sessionId, workspaceId, client);
  }

  // ─── Password reset ──────────────────────────────────────────────────────────

  async forgotPassword(email: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    // Same response whether or not the account exists, so emails cannot be enumerated.
    if (user) {
      await this.sendEmailOtp('password-reset', email);
    }
  }

  async resetPassword(dto: ResetPasswordDto): Promise<void> {
    assertPasswordsMatch(dto.newPassword, dto.confirmPassword);
    await this.otp.verify('password-reset', dto.email, dto.otp);

    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (!user) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'OTP_INVALID_OR_EXPIRED',
        'The code is invalid or has expired. Request a new one.',
      );
    }
    await this.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(dto.newPassword) },
    });
    await this.tokens.revokeAll(user.id);
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  private async sendEmailOtp(purpose: OtpPurpose, email: string): Promise<OtpSentDto> {
    const issued = await this.otp.issue(purpose, email);
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { language: true },
    });
    await this.messaging.sendEmail(
      email,
      'otp',
      user?.language ?? Language.EN,
      { code: issued.code, minutes: Math.round(issued.expiresInSeconds / 60) },
      `otp:${purpose}`,
    );
    return {
      email,
      expiresInSeconds: issued.expiresInSeconds,
      resendAvailableInSeconds: issued.resendAvailableInSeconds,
    };
  }

  private async cancelPendingDeletion(user: User): Promise<User> {
    if (!user.deletionRequestedAt) return user;
    return this.prisma.user.update({ where: { id: user.id }, data: { deletionRequestedAt: null } });
  }

  private async createWithGeneratedUsername(
    base: string,
    account: Omit<NewAccount, 'username'>,
    context: { referralCode?: string; ipAddress?: string },
  ): Promise<User> {
    for (let attempt = 0; attempt < USERNAME_ATTEMPTS; attempt += 1) {
      try {
        return await this.provisioning.createAccount(
          { ...account, username: `${base}_${randomInt(1000, 100000)}` },
          context,
        );
      } catch (error) {
        if (!isUniqueViolation(error, 'username')) {
          rethrowUserConflict(error);
        }
      }
    }
    throw new Error('Could not generate a unique username');
  }

  private usernameBase(email: string): string {
    const cleaned = email
      .split('@')[0]
      .toLowerCase()
      .replace(/[^a-z0-9._]/g, '')
      .replace(/^[._]+|[._]+$/g, '')
      .slice(0, 20);
    return cleaned.length >= 2 ? cleaned : 'pawly';
  }

  private result(user: User, tokens: AuthTokensDto, isNewUser: boolean): AuthResultDto {
    return { ...tokens, user: toUserProfile(user), isNewUser };
  }

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
    return this.dummyHash;
  }

  private registrationKey(token: string): string {
    return `registration:${token}`;
  }
}
