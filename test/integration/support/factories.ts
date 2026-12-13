import { faker } from '@faker-js/faker';
import { type PrismaClient, WorkspaceRole } from '@prisma/client';

/** Test data factories built on @faker-js/faker. Seeded accounts cover the fixed roles. */

export function petPayload(categoryId: string): Record<string, unknown> {
  return {
    categoryId,
    name: faker.animal.petName().slice(0, 40),
    breed: 'Mixed',
    gender: faker.helpers.arrayElement(['MALE', 'FEMALE']),
    weightKg: faker.number.float({ min: 2, max: 30, fractionDigits: 1 }),
  };
}

export function uniqueKey(prefix = 'it'): string {
  return `${prefix}-${faker.string.alphanumeric(16)}`;
}

/** Creates a pet-parent user directly in the database (no password: token-less helper data). */
export async function createParent(
  prisma: PrismaClient,
): Promise<{ userId: string; workspaceId: string }> {
  const username = `it_${faker.string.alphanumeric(10).toLowerCase()}`;
  const user = await prisma.user.create({
    data: {
      username,
      email: `${username}@pawly.test`,
      displayName: faker.person.fullName(),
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
