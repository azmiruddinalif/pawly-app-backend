import { Injectable } from '@nestjs/common';
import { LedgerAccountType, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma/prisma.service';

export interface LedgerLine {
  account: string;
  debitMinor?: number;
  creditMinor?: number;
}

export interface PostingInput {
  kind: string;
  referenceType: string;
  referenceId: string;
  idempotencyKey: string;
  memo?: string;
  lines: LedgerLine[];
}

type Tx = Prisma.TransactionClient;

/** Account naming: `<owner>:<kind>[:<detail>]`. The type is inferred from the code. */
export const LedgerAccounts = {
  cash: (provider: string) => `platform:cash:${provider}`,
  bank: 'platform:bank',
  commission: 'platform:revenue:commission',
  subscriptions: 'platform:revenue:subscriptions',
  delivery: 'platform:revenue:delivery',
  discounts: 'platform:expense:discounts',
  refundsPending: 'platform:liability:refunds-pending',
  vetPayable: (vetProfileId: string) => `vet:${vetProfileId}:payable`,
  sellerPayable: (sellerId: string) => `seller:${sellerId}:payable`,
} as const;

export function accountTypeOf(code: string): LedgerAccountType {
  if (code.startsWith('platform:cash:') || code === LedgerAccounts.bank)
    return LedgerAccountType.ASSET;
  if (code.startsWith('platform:revenue:')) return LedgerAccountType.REVENUE;
  if (code.startsWith('platform:expense:')) return LedgerAccountType.EXPENSE;
  return LedgerAccountType.LIABILITY;
}

/** Splits a debit/credit list into balanced lines and checks that debits equal credits. */
export function assertBalanced(lines: LedgerLine[]): void {
  let debit = 0;
  let credit = 0;
  for (const line of lines) {
    const d = line.debitMinor ?? 0;
    const c = line.creditMinor ?? 0;
    if (!Number.isInteger(d) || !Number.isInteger(c) || d < 0 || c < 0) {
      throw new Error(`Ledger amounts must be non-negative integers (${line.account})`);
    }
    debit += d;
    credit += c;
  }
  if (debit !== credit)
    throw new Error(`Unbalanced ledger posting: debit ${debit} ≠ credit ${credit}`);
  if (debit === 0) throw new Error('Empty ledger posting');
}

/** Commission on a gross amount, rounded half up to whole paisa. */
export const commissionOf = (grossMinor: number, percent: number): number =>
  Math.round((grossMinor * percent) / 100);

/**
 * Double-entry ledger (KAN-129). Postings are append-only, balanced and idempotent by key, so a
 * webhook delivered twice can never double-credit a vet or seller.
 */
@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  /** Posts a balanced transaction; returns false when this idempotency key was already posted. */
  async post(input: PostingInput, tx?: Tx): Promise<boolean> {
    const lines = input.lines.filter(
      (line) => (line.debitMinor ?? 0) > 0 || (line.creditMinor ?? 0) > 0,
    );
    assertBalanced(lines);
    const run = async (client: Tx) => {
      const existing = await client.ledgerTransaction.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (existing) return false;
      const accounts = await this.ensureAccounts(client, [
        ...new Set(lines.map((line) => line.account)),
      ]);
      await client.ledgerTransaction.create({
        data: {
          kind: input.kind,
          referenceType: input.referenceType,
          referenceId: input.referenceId,
          idempotencyKey: input.idempotencyKey,
          memo: input.memo,
          entries: {
            create: lines.map((line) => ({
              accountId: accounts.get(line.account)!,
              debitMinor: line.debitMinor ?? 0,
              creditMinor: line.creditMinor ?? 0,
            })),
          },
        },
      });
      return true;
    };
    try {
      return tx ? await run(tx) : await this.prisma.$transaction(run);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        return false;
      throw error;
    }
  }

  /**
   * Reverses part of an earlier posting proportionally (refunds). The largest line absorbs
   * rounding so the reversal stays balanced.
   */
  async reverse(
    originalKey: string,
    fraction: number,
    input: Omit<PostingInput, 'lines'>,
    tx?: Tx,
  ): Promise<boolean> {
    const client = tx ?? this.prisma;
    const original = await client.ledgerTransaction.findUnique({
      where: { idempotencyKey: originalKey },
      include: { entries: { include: { account: true } } },
    });
    if (!original) return false;
    const lines: LedgerLine[] = original.entries.map((entry) => ({
      account: entry.account.code,
      debitMinor: Math.round(entry.creditMinor * fraction),
      creditMinor: Math.round(entry.debitMinor * fraction),
    }));
    const debit = lines.reduce((sum, line) => sum + (line.debitMinor ?? 0), 0);
    const credit = lines.reduce((sum, line) => sum + (line.creditMinor ?? 0), 0);
    if (debit !== credit) {
      const diff = debit - credit;
      const target = [...lines].sort((a, b) => (b.debitMinor ?? 0) - (a.debitMinor ?? 0))[0];
      target.debitMinor = (target.debitMinor ?? 0) - diff;
    }
    return this.post({ ...input, lines }, tx);
  }

  /** Liability/revenue balance = credits − debits; asset/expense balance = debits − credits. */
  async balance(code: string, tx?: Tx): Promise<number> {
    const client = tx ?? this.prisma;
    const account = await client.ledgerAccount.findUnique({ where: { code } });
    if (!account) return 0;
    const sums = await client.ledgerEntry.aggregate({
      where: { accountId: account.id },
      _sum: { debitMinor: true, creditMinor: true },
    });
    const debit = sums._sum.debitMinor ?? 0;
    const credit = sums._sum.creditMinor ?? 0;
    return account.type === LedgerAccountType.ASSET || account.type === LedgerAccountType.EXPENSE
      ? debit - credit
      : credit - debit;
  }

  async balances(
    prefix?: string,
  ): Promise<Array<{ code: string; name: string; type: LedgerAccountType; balanceMinor: number }>> {
    const accounts = await this.prisma.ledgerAccount.findMany({
      where: prefix ? { code: { startsWith: prefix } } : undefined,
      orderBy: { code: 'asc' },
    });
    const sums = await this.prisma.ledgerEntry.groupBy({
      by: ['accountId'],
      where: { accountId: { in: accounts.map((account) => account.id) } },
      _sum: { debitMinor: true, creditMinor: true },
    });
    const byId = new Map(sums.map((row) => [row.accountId, row._sum]));
    return accounts.map((account) => {
      const sum = byId.get(account.id);
      const debit = sum?.debitMinor ?? 0;
      const credit = sum?.creditMinor ?? 0;
      const assetLike =
        account.type === LedgerAccountType.ASSET || account.type === LedgerAccountType.EXPENSE;
      return {
        code: account.code,
        name: account.name,
        type: account.type,
        balanceMinor: assetLike ? debit - credit : credit - debit,
      };
    });
  }

  private async ensureAccounts(client: Tx, codes: string[]): Promise<Map<string, string>> {
    const existing = await client.ledgerAccount.findMany({ where: { code: { in: codes } } });
    const map = new Map(existing.map((account) => [account.code, account.id]));
    for (const code of codes.filter((candidate) => !map.has(candidate))) {
      const created = await client.ledgerAccount.upsert({
        where: { code },
        create: { code, name: code, type: accountTypeOf(code) },
        update: {},
      });
      map.set(code, created.id);
    }
    return map;
  }
}
