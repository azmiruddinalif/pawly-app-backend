import { LedgerAccountType, Prisma } from '@prisma/client';
import { mockPrisma, type PrismaMock } from '../../testing';
import {
  accountTypeOf,
  assertBalanced,
  commissionOf,
  LedgerAccounts,
  LedgerService,
} from './ledger.service';

describe('ledger helpers', () => {
  it('infers account types from codes', () => {
    expect(accountTypeOf(LedgerAccounts.cash('BKASH'))).toBe(LedgerAccountType.ASSET);
    expect(accountTypeOf(LedgerAccounts.bank)).toBe(LedgerAccountType.ASSET);
    expect(accountTypeOf(LedgerAccounts.commission)).toBe(LedgerAccountType.REVENUE);
    expect(accountTypeOf(LedgerAccounts.discounts)).toBe(LedgerAccountType.EXPENSE);
    expect(accountTypeOf(LedgerAccounts.vetPayable('v1'))).toBe(LedgerAccountType.LIABILITY);
    expect(accountTypeOf(LedgerAccounts.sellerPayable('s1'))).toBe(LedgerAccountType.LIABILITY);
  });

  it('accepts balanced postings and rejects unbalanced, empty or fractional ones', () => {
    expect(() =>
      assertBalanced([
        { account: 'a', debitMinor: 1000 },
        { account: 'b', creditMinor: 900 },
        { account: 'c', creditMinor: 100 },
      ]),
    ).not.toThrow();
    expect(() =>
      assertBalanced([
        { account: 'a', debitMinor: 10 },
        { account: 'b', creditMinor: 9 },
      ]),
    ).toThrow('Unbalanced');
    expect(() => assertBalanced([])).toThrow('Empty');
    expect(() =>
      assertBalanced([
        { account: 'a', debitMinor: 1.5 },
        { account: 'b', creditMinor: 1.5 },
      ]),
    ).toThrow('non-negative integers');
    expect(() =>
      assertBalanced([
        { account: 'a', debitMinor: -5 },
        { account: 'b', creditMinor: -5 },
      ]),
    ).toThrow();
  });

  it('rounds commission half up to whole paisa', () => {
    expect(commissionOf(50_000, 10)).toBe(5_000);
    expect(commissionOf(999, 12.5)).toBe(125); // 124.875
    expect(commissionOf(0, 15)).toBe(0);
  });
});

describe('LedgerService', () => {
  let prisma: PrismaMock;
  let ledger: LedgerService;

  const posting = {
    kind: 'BOOKING_PAID',
    referenceType: 'BOOKING',
    referenceId: 'b1',
    idempotencyKey: 'booking:b1:paid',
    lines: [
      { account: LedgerAccounts.cash('MOCK'), debitMinor: 50_000 },
      { account: LedgerAccounts.vetPayable('v1'), creditMinor: 45_000 },
      { account: LedgerAccounts.commission, creditMinor: 5_000 },
      { account: LedgerAccounts.discounts, debitMinor: 0 },
    ],
  };

  beforeEach(() => {
    prisma = mockPrisma();
    ledger = new LedgerService(prisma as never);
    prisma.ledgerTransaction.findUnique.mockResolvedValue(null);
    prisma.ledgerAccount.findMany.mockResolvedValue([
      { id: 'acc-cash', code: LedgerAccounts.cash('MOCK') },
    ]);
    prisma.ledgerAccount.upsert.mockImplementation(({ where }: { where: { code: string } }) =>
      Promise.resolve({ id: `acc-${where.code}`, code: where.code }),
    );
  });

  it('posts balanced entries, skipping zero lines and creating missing accounts', async () => {
    await expect(ledger.post(posting)).resolves.toBe(true);

    expect(prisma.ledgerAccount.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.ledgerAccount.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ type: LedgerAccountType.LIABILITY }) as unknown,
      }),
    );
    const created = prisma.ledgerTransaction.create.mock.calls[0][0] as {
      data: {
        entries: { create: { accountId: string; debitMinor: number; creditMinor: number }[] };
      };
    };
    expect(created.data.entries.create).toEqual([
      { accountId: 'acc-cash', debitMinor: 50_000, creditMinor: 0 },
      { accountId: `acc-${LedgerAccounts.vetPayable('v1')}`, debitMinor: 0, creditMinor: 45_000 },
      { accountId: `acc-${LedgerAccounts.commission}`, debitMinor: 0, creditMinor: 5_000 },
    ]);
  });

  it('is idempotent: an existing key posts nothing', async () => {
    prisma.ledgerTransaction.findUnique.mockResolvedValue({ id: 't1' });
    await expect(ledger.post(posting)).resolves.toBe(false);
    expect(prisma.ledgerTransaction.create).not.toHaveBeenCalled();
  });

  it('treats a unique-key race (P2002) as already posted', async () => {
    prisma.ledgerTransaction.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'test' }),
    );
    await expect(ledger.post(posting)).resolves.toBe(false);
  });

  it('rethrows other database errors', async () => {
    prisma.ledgerTransaction.create.mockRejectedValue(new Error('connection lost'));
    await expect(ledger.post(posting)).rejects.toThrow('connection lost');
  });

  it('refuses an unbalanced posting before touching the database', async () => {
    await expect(
      ledger.post({ ...posting, lines: [{ account: 'platform:bank', debitMinor: 1 }] }),
    ).rejects.toThrow('Unbalanced');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('uses the caller transaction when given', async () => {
    const tx = mockPrisma();
    tx.ledgerTransaction.findUnique.mockResolvedValue(null);
    tx.ledgerAccount.findMany.mockResolvedValue([]);
    tx.ledgerAccount.upsert.mockImplementation(({ where }: { where: { code: string } }) =>
      Promise.resolve({ id: where.code }),
    );
    await ledger.post(posting, tx as never);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.ledgerTransaction.create).toHaveBeenCalled();
  });

  describe('reverse', () => {
    it('reverses a fraction of the original posting and stays balanced after rounding', async () => {
      prisma.ledgerTransaction.findUnique
        .mockResolvedValueOnce({
          entries: [
            { debitMinor: 1001, creditMinor: 0, account: { code: 'platform:cash:MOCK' } },
            { debitMinor: 0, creditMinor: 901, account: { code: 'vet:v1:payable' } },
            { debitMinor: 0, creditMinor: 100, account: { code: 'platform:revenue:commission' } },
          ],
        })
        .mockResolvedValueOnce(null);
      prisma.ledgerAccount.findMany.mockResolvedValue([]);

      await expect(
        ledger.reverse('booking:b1:paid', 0.5, {
          kind: 'REFUND',
          referenceType: 'BOOKING',
          referenceId: 'b1',
          idempotencyKey: 'refund:r1',
        }),
      ).resolves.toBe(true);

      const entries = (
        prisma.ledgerTransaction.create.mock.calls[0][0] as {
          data: { entries: { create: { debitMinor: number; creditMinor: number }[] } };
        }
      ).data.entries.create;
      const debit = entries.reduce((sum, entry) => sum + entry.debitMinor, 0);
      const credit = entries.reduce((sum, entry) => sum + entry.creditMinor, 0);
      expect(debit).toBe(credit);
      expect(credit).toBe(501); // half of the cash debit, rounded
    });

    it('does nothing when the original posting does not exist', async () => {
      prisma.ledgerTransaction.findUnique.mockResolvedValue(null);
      await expect(
        ledger.reverse('missing', 1, {
          kind: 'REFUND',
          referenceType: 'X',
          referenceId: 'x',
          idempotencyKey: 'k',
        }),
      ).resolves.toBe(false);
    });
  });

  describe('balances', () => {
    it('reports asset balances as debit − credit and liabilities as credit − debit', async () => {
      prisma.ledgerAccount.findUnique
        .mockResolvedValueOnce({ id: 'a', type: LedgerAccountType.ASSET })
        .mockResolvedValueOnce({ id: 'l', type: LedgerAccountType.LIABILITY })
        .mockResolvedValueOnce(null);
      prisma.ledgerEntry.aggregate.mockResolvedValue({
        _sum: { debitMinor: 700, creditMinor: 200 },
      });
      await expect(ledger.balance('platform:cash:MOCK')).resolves.toBe(500);
      await expect(ledger.balance('vet:v1:payable')).resolves.toBe(-500);
      await expect(ledger.balance('unknown')).resolves.toBe(0);
    });

    it('lists balances for every account under a prefix', async () => {
      prisma.ledgerAccount.findMany.mockResolvedValue([
        { id: 'a', code: 'platform:bank', name: 'Bank', type: LedgerAccountType.ASSET },
        {
          id: 'r',
          code: 'platform:revenue:commission',
          name: 'Commission',
          type: LedgerAccountType.REVENUE,
        },
        {
          id: 'e',
          code: 'platform:expense:discounts',
          name: 'Discounts',
          type: LedgerAccountType.EXPENSE,
        },
      ]);
      prisma.ledgerEntry.groupBy.mockResolvedValue([
        { accountId: 'a', _sum: { debitMinor: 1000, creditMinor: 0 } },
        { accountId: 'r', _sum: { debitMinor: 0, creditMinor: 300 } },
      ]);
      await expect(ledger.balances('platform:')).resolves.toEqual([
        { code: 'platform:bank', name: 'Bank', type: LedgerAccountType.ASSET, balanceMinor: 1000 },
        {
          code: 'platform:revenue:commission',
          name: 'Commission',
          type: LedgerAccountType.REVENUE,
          balanceMinor: 300,
        },
        {
          code: 'platform:expense:discounts',
          name: 'Discounts',
          type: LedgerAccountType.EXPENSE,
          balanceMinor: 0,
        },
      ]);
    });
  });
});
