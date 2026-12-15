import { randomInt } from 'node:crypto';
import { type PrismaClient, WorkspaceRole } from '@prisma/client';

/** Test data factories with random values. Seeded accounts cover the fixed roles. */

const PET_NAMES = [
  'Milo',
  'Luna',
  'Tiger',
  'Bella',
  'Simba',
  'Coco',
  'Leo',
  'Kitty',
  'Bruno',
  'Mishti',
];
const FIRST_NAMES = ['Ayesha', 'Rahim', 'Nusrat', 'Tanvir', 'Farhana', 'Imran', 'Sadia', 'Arif'];
const LAST_NAMES = ['Rahman', 'Hossain', 'Islam', 'Ahmed', 'Chowdhury', 'Khan', 'Akter', 'Uddin'];
const ALPHANUMERIC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

const pick = <T>(items: readonly T[]): T => items[randomInt(items.length)];
const alphanumeric = (length: number): string =>
  Array.from({ length }, () => ALPHANUMERIC[randomInt(ALPHANUMERIC.length)]).join('');

export function petPayload(categoryId: string): Record<string, unknown> {
  return {
    categoryId,
    name: pick(PET_NAMES),
    breed: 'Mixed',
    gender: pick(['MALE', 'FEMALE']),
    weightKg: randomInt(20, 301) / 10,
  };
}

export function uniqueKey(prefix = 'it'): string {
  return `${prefix}-${alphanumeric(16)}`;
}

/** Creates a pet-parent user directly in the database (no password: token-less helper data). */
export async function createParent(
  prisma: PrismaClient,
): Promise<{ userId: string; workspaceId: string }> {
  const username = `it_${alphanumeric(10).toLowerCase()}`;
  const user = await prisma.user.create({
    data: {
      username,
      email: `${username}@pawly.test`,
      displayName: `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`,
      timezone: 'Asia/Dhaka',
    },
  });
  const workspace = await prisma.workspace.create({
    data: {
      name: `${username}'s pets`,
      ownerUserId: user.id,
      members: { create: { userId: user.id, role: WorkspaceRole.OWNER } },
    },
  });
  return { userId: user.id, workspaceId: workspace.id };
}
