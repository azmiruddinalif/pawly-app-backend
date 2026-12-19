import { AccessRequestStatus, UserRole } from '@prisma/client';
import { type AuthUser } from '../../common/auth/auth-user';
import { SuperAdminPolicy } from '../../common/auth/super-admin.policy';
import { mockPrisma, type PrismaMock } from '../../testing';
import {
  ACCESS_REQUEST_EMAIL_LIMIT,
  ACCESS_REQUEST_NOTIFY_JOB,
  AccessRequestsService,
  formatDhaka,
} from './access-requests.service';

const DEFAULT_EMAIL = 'root@pawly.test';
const PANEL = 'https://admin.pawly.test';

const superAdmin: AuthUser = {
  userId: 'root',
  workspaceId: 'ws',
  sessionId: 's',
  roles: [UserRole.PET_PARENT, UserRole.SUPER_ADMIN],
  mfa: true,
};

const request = (overrides: Record<string, unknown> = {}) => ({
  id: 'req-1',
  email: 'rafi@pawly.test',
  fullName: 'Rafi <b>Ahmed</b>',
  requestedRole: UserRole.SUPPORT,
  reason: 'I answer tickets',
  status: AccessRequestStatus.PENDING,
  userId: null,
  reviewedByUserId: null,
  reviewedAt: null,
  rejectionReason: null,
  notifiedAt: new Date(),
  ip: '1.2.3.4',
  userAgent: 'jest',
  createdAt: new Date('2026-12-19T12:00:00Z'),
  updatedAt: new Date('2026-12-19T12:00:00Z'),
  ...overrides,
});

const dto = {
  email: 'rafi@pawly.test',
  fullName: 'Rafi Ahmed',
  requestedRole: UserRole.SUPPORT as never,
  reason: 'I answer tickets',
};

describe('AccessRequestsService', () => {
  let prisma: PrismaMock;
  let captcha: { verify: jest.Mock };
  let messaging: { sendEmail: jest.Mock };
  let queue: { register: jest.Mock; enqueue: jest.Mock };
  let audit: { record: jest.Mock };
  let provisioning: { createInTransaction: jest.Mock; usernameFromEmail: jest.Mock };
  let otp: { issue: jest.Mock };
  let redis: { incr: jest.Mock; expire: jest.Mock };
  let service: AccessRequestsService;

  beforeEach(() => {
    prisma = mockPrisma();
    captcha = { verify: jest.fn() };
    messaging = { sendEmail: jest.fn() };
    queue = {
      register: jest.fn(),
      enqueue: jest.fn((_name: string, data: { requestId: string }) =>
        service.notifySuperAdmins(data.requestId),
      ),
    };
    audit = { record: jest.fn() };
    provisioning = {
      createInTransaction: jest.fn().mockResolvedValue({ id: 'new-user' }),
      usernameFromEmail: jest.fn().mockResolvedValue('rafi_12345'),
    };
    otp = { issue: jest.fn().mockResolvedValue({ code: '123456' }) };
    let count = 0;
    redis = { incr: jest.fn(() => Promise.resolve(++count)), expire: jest.fn() };
    const values: Record<string, string> = {
      SUPER_ADMIN_EMAIL: DEFAULT_EMAIL,
      ADMIN_PANEL_URL: `${PANEL}/`,
    };
    const config = { get: (key: string) => values[key] } as never;
    service = new AccessRequestsService(
      prisma as never,
      captcha as never,
      messaging as never,
      queue as never,
      audit as never,
      provisioning as never,
      otp as never,
      new SuperAdminPolicy(config),
      redis as never,
      config,
    );
    service.onModuleInit();

    prisma.user.findUnique.mockResolvedValue(null);
    prisma.user.findMany.mockResolvedValue([{ email: 'second@pawly.test' }]);
    prisma.accessRequest.findFirst.mockResolvedValue(null);
    prisma.accessRequest.create.mockResolvedValue(request());
    prisma.accessRequest.findUnique.mockResolvedValue(request());
  });

  describe('create (public)', () => {
    it('registers the notification job', () => {
      expect(queue.register).toHaveBeenCalledWith(ACCESS_REQUEST_NOTIFY_JOB, expect.any(Function));
    });

    it('checks the captcha, stores the request and emails every Super admin', async () => {
      await service.create(dto, { ip: '1.2.3.4', userAgent: 'jest' });
      expect(captcha.verify).toHaveBeenCalledWith(undefined, '1.2.3.4');
      expect(prisma.accessRequest.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          email: 'rafi@pawly.test',
          requestedRole: UserRole.SUPPORT,
        }),
      });
      const recipients = (messaging.sendEmail.mock.calls as unknown[][]).map((call) => call[0]);
      expect(recipients.sort()).toEqual([DEFAULT_EMAIL, 'second@pawly.test']);
      const [, template, , vars] = messaging.sendEmail.mock.calls[0];
      expect(template).toBe('adminAccessRequest');
      expect(vars).toMatchObject({
        fullName: 'Rafi <b>Ahmed</b>', // escaped by the email renderer
        role: 'Support',
        link: `${PANEL}/settings?tab=access-requests`,
        time: formatDhaka(new Date('2026-12-19T12:00:00Z')),
      });
      expect(vars.time).toBe('19 Dec 2026, 6:00 pm (Asia/Dhaka)');
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'access_request.create', entityId: 'req-1' }),
      );
    });

    it('keeps names on one line in the subject', async () => {
      prisma.accessRequest.findUnique.mockResolvedValue(request({ fullName: 'Rafi\r\nBcc: x' }));
      await service.notifySuperAdmins('req-1');
      expect(messaging.sendEmail.mock.calls[0][3].fullName).toBe('Rafi Bcc: x');
    });

    it('stores and sends nothing when the email is already staff', async () => {
      prisma.user.findUnique.mockResolvedValue({ roles: [UserRole.OPS], deletedAt: null });
      await expect(service.create(dto, {})).resolves.toBeUndefined();
      expect(prisma.accessRequest.create).not.toHaveBeenCalled();
      expect(messaging.sendEmail).not.toHaveBeenCalled();
    });

    it('updates a pending request and does not email again within 24 hours', async () => {
      prisma.accessRequest.findFirst.mockResolvedValue(request({ notifiedAt: new Date() }));
      prisma.accessRequest.update.mockResolvedValue(request());
      await service.create(dto, {});
      expect(prisma.accessRequest.create).not.toHaveBeenCalled();
      expect(prisma.accessRequest.update).toHaveBeenCalledWith({
        where: { id: 'req-1' },
        data: expect.not.objectContaining({ notifiedAt: expect.anything() }),
      });
      expect(messaging.sendEmail).not.toHaveBeenCalled();
    });

    it('emails again for a pending request last announced over 24 hours ago', async () => {
      prisma.accessRequest.findFirst.mockResolvedValue(
        request({ notifiedAt: new Date(Date.now() - 25 * 3600_000) }),
      );
      prisma.accessRequest.update.mockResolvedValue(request());
      await service.create(dto, {});
      expect(messaging.sendEmail).toHaveBeenCalled();
    });

    it('quietly ignores requests over the per-email limit', async () => {
      for (let i = 0; i < ACCESS_REQUEST_EMAIL_LIMIT + 2; i++) await service.create(dto, {});
      expect(prisma.accessRequest.create).toHaveBeenCalledTimes(ACCESS_REQUEST_EMAIL_LIMIT);
    });

    it('never fails because an email could not be sent', async () => {
      messaging.sendEmail.mockRejectedValue(new Error('SMTP down'));
      await expect(service.create(dto, {})).resolves.toBeUndefined();
    });
  });

  describe('approve', () => {
    beforeEach(() => {
      prisma.accessRequest.updateMany.mockResolvedValue({ count: 1 });
      prisma.accessRequest.update.mockResolvedValue(
        request({ status: AccessRequestStatus.APPROVED, userId: 'new-user' }),
      );
    });

    it('creates a passwordless verified account and emails a set-password link', async () => {
      const result = await service.approve(superAdmin, 'req-1', {});
      const account = provisioning.createInTransaction.mock.calls[0][1];
      expect(account).toMatchObject({
        email: 'rafi@pawly.test',
        emailVerified: true,
        roles: [UserRole.PET_PARENT, UserRole.SUPPORT],
      });
      expect(account.passwordHash).toBeUndefined();
      expect(otp.issue).toHaveBeenCalledWith('password-reset', 'rafi@pawly.test', {
        ttlSeconds: 72 * 3600,
        skipCooldown: true,
      });
      const templates = (messaging.sendEmail.mock.calls as unknown[][]).map((call) => call[1]);
      expect(templates).toEqual(['adminSetPassword', 'adminAccessApproved']);
      const setPassword = messaging.sendEmail.mock.calls[0][3];
      expect(setPassword.link).toBe(`${PANEL}/reset-password?email=rafi%40pawly.test&code=123456`);
      expect(messaging.sendEmail.mock.calls[1][3]).toMatchObject({
        role: 'Support',
        link: `${PANEL}/sign-in`,
      });
      expect(JSON.stringify(messaging.sendEmail.mock.calls)).not.toMatch(/password":/i);
      expect(result).toMatchObject({ status: AccessRequestStatus.APPROVED, accountExists: true });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'access_request.approve' }),
      );
    });

    it('adds the role to an existing account and ends its sessions', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'u1',
        email: 'rafi@pawly.test',
        displayName: 'Rafi',
        roles: [UserRole.PET_PARENT],
        deletedAt: null,
      });
      await service.approve(superAdmin, 'req-1', { role: UserRole.FINANCE });
      expect(provisioning.createInTransaction).not.toHaveBeenCalled();
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { roles: [UserRole.PET_PARENT, UserRole.FINANCE], permissions: [] },
      });
      expect(prisma.session.updateMany).toHaveBeenCalled();
      expect(otp.issue).not.toHaveBeenCalled();
      expect((messaging.sendEmail.mock.calls as unknown[][]).map((call) => call[1])).toEqual([
        'adminAccessApproved',
      ]);
    });

    it('obeys the Super admin limit when approving as SUPER_ADMIN', async () => {
      prisma.user.count.mockResolvedValue(3);
      await expect(
        service.approve(superAdmin, 'req-1', { role: UserRole.SUPER_ADMIN }),
      ).rejects.toMatchObject({ errorCode: 'SUPER_ADMIN_LIMIT' });
      expect(provisioning.createInTransaction).not.toHaveBeenCalled();
      expect(messaging.sendEmail).not.toHaveBeenCalled();
    });

    it('refuses a request that is not pending', async () => {
      prisma.accessRequest.findUnique.mockResolvedValue(
        request({ status: AccessRequestStatus.REJECTED }),
      );
      await expect(service.approve(superAdmin, 'req-1', {})).rejects.toMatchObject({
        errorCode: 'REQUEST_NOT_PENDING',
        status: 409,
      });
    });

    it('loses the race cleanly when another reviewer got there first', async () => {
      prisma.accessRequest.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.approve(superAdmin, 'req-1', {})).rejects.toMatchObject({
        errorCode: 'REQUEST_NOT_PENDING',
      });
    });

    it('answers ACCESS_REQUEST_NOT_FOUND', async () => {
      prisma.accessRequest.findUnique.mockResolvedValue(null);
      await expect(service.approve(superAdmin, 'nope', {})).rejects.toMatchObject({
        errorCode: 'ACCESS_REQUEST_NOT_FOUND',
        status: 404,
      });
    });
  });

  describe('reject', () => {
    it('marks it rejected and sends a polite email with the reason', async () => {
      prisma.accessRequest.updateMany.mockResolvedValue({ count: 1 });
      prisma.accessRequest.findUniqueOrThrow.mockResolvedValue(
        request({ status: AccessRequestStatus.REJECTED, rejectionReason: 'Team is full' }),
      );
      prisma.user.findFirst.mockResolvedValue(null);
      const result = await service.reject(superAdmin, 'req-1', { reason: 'Team is full' });
      expect(prisma.accessRequest.updateMany).toHaveBeenCalledWith({
        where: { id: 'req-1', status: AccessRequestStatus.PENDING },
        data: expect.objectContaining({
          status: AccessRequestStatus.REJECTED,
          reviewedByUserId: 'root',
          rejectionReason: 'Team is full',
        }),
      });
      expect(messaging.sendEmail).toHaveBeenCalledWith(
        'rafi@pawly.test',
        'adminAccessRejected',
        expect.anything(),
        expect.objectContaining({ reason: 'Reason: Team is full' }),
      );
      expect(result).toMatchObject({ status: AccessRequestStatus.REJECTED, accountExists: false });
    });

    it('refuses a request that is not pending', async () => {
      prisma.accessRequest.findUnique.mockResolvedValue(
        request({ status: AccessRequestStatus.APPROVED }),
      );
      await expect(service.reject(superAdmin, 'req-1', {})).rejects.toMatchObject({
        errorCode: 'REQUEST_NOT_PENDING',
      });
    });
  });

  it('is Super admin only for reviewing', async () => {
    const ops = { ...superAdmin, roles: [UserRole.OPS] };
    await expect(service.list(ops, {})).rejects.toMatchObject({ errorCode: 'SUPER_ADMIN_ONLY' });
    await expect(service.approve(ops, 'req-1', {})).rejects.toMatchObject({
      errorCode: 'SUPER_ADMIN_ONLY',
    });
    await expect(service.reject(ops, 'req-1', {})).rejects.toMatchObject({
      errorCode: 'SUPER_ADMIN_ONLY',
    });
  });

  it('lists requests with accountExists', async () => {
    prisma.accessRequest.findMany.mockResolvedValue([
      request(),
      request({ id: 'req-2', email: 'new@pawly.test' }),
    ]);
    prisma.accessRequest.count.mockResolvedValue(2);
    prisma.user.findMany.mockResolvedValue([{ email: 'rafi@pawly.test' }]);
    const list = await service.list(superAdmin, {});
    expect(list.total).toBe(2);
    expect(list.items.map((item) => item.accountExists)).toEqual([true, false]);
    expect(prisma.accessRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: AccessRequestStatus.PENDING } }),
    );
  });
});
