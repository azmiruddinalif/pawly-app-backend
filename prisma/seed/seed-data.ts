/**
 * Demo data for local development, QA and staging (KAN-242).
 *
 * Reference data (species, breeds, routine templates, plans, product categories, settings and
 * feature flags) is created by the migrations; this adds accounts for every role, pets with routines
 * from the species templates, vets with chambers and opening hours, a clinic, and a seller with
 * products.
 *
 * Idempotent: every record is keyed by a stable value (username, slug, SKU, registration number),
 * so running it twice changes nothing. `npm run db:reset` wipes the database and seeds it again.
 */
import { randomBytes, scrypt as scryptCallback } from 'node:crypto';
import {
  ClinicRole,
  ConsultMode,
  PetGender,
  type PrismaClient,
  ProductStatus,
  SellerRole,
  SubscriptionStatus,
  UserRole,
  VerificationStatus,
  WorkspaceRole,
} from '@prisma/client';

export interface SeedAccount {
  key: string;
  username: string;
  email: string;
  phone: string;
  displayName: string;
  roles: UserRole[];
}

/** One account per role. Emails use the reserved `.test` domain so nothing is ever delivered. */
export const SEED_ACCOUNTS: readonly SeedAccount[] = [
  {
    key: 'parent',
    username: 'demo_parent',
    email: 'parent@pawly.test',
    phone: '+8801700000001',
    displayName: 'Demo Pet Parent',
    roles: [UserRole.PET_PARENT],
  },
  {
    key: 'parent2',
    username: 'demo_parent2',
    email: 'parent2@pawly.test',
    phone: '+8801700000002',
    displayName: 'Second Pet Parent',
    roles: [UserRole.PET_PARENT],
  },
  {
    key: 'vet',
    username: 'demo_vet',
    email: 'vet@pawly.test',
    phone: '+8801700000011',
    displayName: 'Dr. Demo Vet',
    roles: [UserRole.PET_PARENT, UserRole.VET],
  },
  {
    key: 'vet2',
    username: 'demo_vet2',
    email: 'vet2@pawly.test',
    phone: '+8801700000012',
    displayName: 'Dr. Second Vet',
    roles: [UserRole.PET_PARENT, UserRole.VET],
  },
  {
    key: 'clinic',
    username: 'demo_clinic',
    email: 'clinic@pawly.test',
    phone: '+8801700000021',
    displayName: 'Demo Clinic Admin',
    roles: [UserRole.PET_PARENT, UserRole.CLINIC_STAFF],
  },
  {
    key: 'seller',
    username: 'demo_seller',
    email: 'seller@pawly.test',
    phone: '+8801700000031',
    displayName: 'Demo Seller',
    roles: [UserRole.PET_PARENT, UserRole.SELLER],
  },
  {
    key: 'superadmin',
    username: 'demo_superadmin',
    email: 'superadmin@pawly.test',
    phone: '+8801700000041',
    displayName: 'Super Admin',
    roles: [UserRole.SUPER_ADMIN],
  },
  {
    key: 'ops',
    username: 'demo_ops',
    email: 'ops@pawly.test',
    phone: '+8801700000042',
    displayName: 'Ops Admin',
    roles: [UserRole.OPS],
  },
  {
    key: 'support',
    username: 'demo_support',
    email: 'support@pawly.test',
    phone: '+8801700000043',
    displayName: 'Support Agent',
    roles: [UserRole.SUPPORT],
  },
  {
    key: 'finance',
    username: 'demo_finance',
    email: 'finance@pawly.test',
    phone: '+8801700000044',
    displayName: 'Finance Admin',
    roles: [UserRole.FINANCE],
  },
  {
    key: 'content',
    username: 'demo_content',
    email: 'content@pawly.test',
    phone: '+8801700000045',
    displayName: 'Content Editor',
    roles: [UserRole.CONTENT],
  },
];

/** Same format as src/common/security/password-hasher.ts (cheaper N: seed accounts only). */
async function hashPassword(password: string): Promise<string> {
  const N = 2 ** 15;
  const r = 8;
  const p = 1;
  const salt = randomBytes(16);
  const key = await new Promise<Buffer>((resolve, reject) =>
    scryptCallback(password, salt, 64, { N, r, p, maxmem: 64 * 1024 * 1024 }, (error, derived) =>
      error ? reject(error) : resolve(derived),
    ),
  );
  return ['scrypt', N, r, p, salt.toString('base64'), key.toString('base64')].join('$');
}

const DAY_MS = 86_400_000;

export interface SeedResult {
  users: Record<string, string>;
  workspaces: Record<string, string>;
  pets: Record<string, string>;
  vetProfiles: Record<string, string>;
  chambers: Record<string, string>;
  clinicId: string;
  sellerId: string;
  variants: Record<string, string>;
}

export async function seed(prisma: PrismaClient, password: string): Promise<SeedResult> {
  const passwordHash = await hashPassword(password);
  const now = new Date();
  const result: SeedResult = {
    users: {},
    workspaces: {},
    pets: {},
    vetProfiles: {},
    chambers: {},
    clinicId: '',
    sellerId: '',
    variants: {},
  };

  // ─── Accounts, each with a household and an active trial ─────────────────────
  for (const account of SEED_ACCOUNTS) {
    const user = await prisma.user.upsert({
      where: { username: account.username },
      update: { roles: account.roles, passwordHash, isSuspended: false, deletedAt: null },
      create: {
        username: account.username,
        email: account.email,
        emailVerifiedAt: now,
        phone: account.phone,
        phoneVerifiedAt: now,
        passwordHash,
        displayName: account.displayName,
        roles: account.roles,
        country: 'BD',
        state: 'Dhaka',
        city: 'Dhaka',
        timezone: 'Asia/Dhaka',
      },
    });
    result.users[account.key] = user.id;

    let workspace = await prisma.workspace.findFirst({ where: { ownerUserId: user.id } });
    if (!workspace) {
      workspace = await prisma.workspace.create({
        data: {
          name: `${account.displayName}'s pets`,
          ownerUserId: user.id,
          members: { create: { userId: user.id, role: WorkspaceRole.OWNER } },
        },
      });
    }
    result.workspaces[account.key] = workspace.id;
    await prisma.subscription.upsert({
      where: { workspaceId: workspace.id },
      update: {},
      create: {
        workspaceId: workspace.id,
        status: SubscriptionStatus.TRIALING,
        trialStartedAt: now,
        trialEndsAt: new Date(now.getTime() + 15 * DAY_MS),
      },
    });
  }

  // ─── Pets for the pet parents ────────────────────────────────────────────────
  const categories = new Map(
    (await prisma.petCategory.findMany()).map((category) => [category.code, category.id]),
  );
  const pets = [
    {
      key: 'bruno',
      owner: 'parent',
      category: 'DOG',
      name: 'Bruno',
      breed: 'Labrador Retriever',
      gender: PetGender.MALE,
      years: 3,
      weightKg: 28.5,
    },
    {
      key: 'mini',
      owner: 'parent',
      category: 'CAT',
      name: 'Mini',
      breed: 'Persian',
      gender: PetGender.FEMALE,
      years: 2,
      weightKg: 4.1,
    },
    {
      key: 'tia',
      owner: 'parent2',
      category: 'BIRD',
      name: 'Tia',
      breed: 'Budgerigar',
      gender: PetGender.UNKNOWN,
      years: 1,
      weightKg: 0.04,
    },
  ];
  for (const pet of pets) {
    const categoryId = categories.get(pet.category);
    if (!categoryId) throw new Error(`Pet category ${pet.category} missing: run migrations first`);
    const workspaceId = result.workspaces[pet.owner];
    const existing = await prisma.pet.findFirst({ where: { workspaceId, name: pet.name } });
    const data = {
      workspaceId,
      categoryId,
      name: pet.name,
      breed: pet.breed,
      gender: pet.gender,
      birthDate: new Date(Date.UTC(now.getUTCFullYear() - pet.years, 0, 15)),
      weightKg: pet.weightKg,
      deletedAt: null,
    };
    const saved = existing
      ? await prisma.pet.update({ where: { id: existing.id }, data })
      : await prisma.pet.create({ data });
    result.pets[pet.key] = saved.id;

    // Routines from the species templates (created by migrations), so Today and reminders have
    // content for QA. Keyed by (pet, template): reruns change nothing.
    const templates = await prisma.routineTemplate.findMany({
      where: { categoryId, isActive: true },
      orderBy: { sortOrder: 'asc' },
      take: 4,
    });
    for (const template of templates) {
      const routine = await prisma.routine.findFirst({
        where: { petId: saved.id, templateId: template.id },
      });
      if (routine) continue;
      await prisma.routine.create({
        data: {
          workspaceId,
          petId: saved.id,
          createdByUserId: result.users[pet.owner],
          templateId: template.id,
          title: template.title,
          type: template.type,
          emoji: template.emoji,
          notes: template.notes,
          frequency: template.frequency,
          daysOfWeek: template.daysOfWeek,
          times: template.times,
          timezone: 'Asia/Dhaka',
          startDate: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())),
        },
      });
    }
  }

  // ─── Vets: approved profiles, chambers with PostGIS points, weekly hours ────────
  const plans = new Map((await prisma.plan.findMany()).map((plan) => [plan.code, plan.id]));
  const yearFromNow = new Date(now.getTime() + 365 * DAY_MS);
  const vets = [
    {
      key: 'vet',
      registrationNumber: 'BVC-DEMO-0001',
      qualification: 'DVM, MS (Surgery)',
      specialities: ['Surgery', 'Dermatology'],
      speciesTreated: ['DOG', 'CAT'],
      chamber: {
        name: 'Demo Pet Care, Dhanmondi',
        address: 'Road 27, Dhanmondi',
        area: 'Dhanmondi',
        lat: 23.7465,
        lng: 90.376,
      },
    },
    {
      key: 'vet2',
      registrationNumber: 'BVC-DEMO-0002',
      qualification: 'DVM',
      specialities: ['Avian medicine'],
      speciesTreated: ['BIRD', 'RABBIT', 'CAT'],
      chamber: {
        name: 'Demo Animal Clinic, Gulshan',
        address: 'Road 90, Gulshan 2',
        area: 'Gulshan',
        lat: 23.7925,
        lng: 90.415,
      },
    },
  ];
  for (const vet of vets) {
    const userId = result.users[vet.key];
    const profile = await prisma.vetProfile.upsert({
      where: { userId },
      update: { status: VerificationStatus.APPROVED, isAcceptingBookings: true },
      create: {
        userId,
        status: VerificationStatus.APPROVED,
        registrationNumber: vet.registrationNumber,
        qualification: vet.qualification,
        specialities: vet.specialities,
        speciesTreated: vet.speciesTreated,
        languages: ['bn', 'en'],
        yearsOfExperience: 6,
        chatFeeMinor: 50_000,
        visitFeeMinor: 80_000,
        bio: 'Demo veterinarian for QA and staging.',
        reviewedAt: now,
        reviewedByUserId: result.users.superadmin,
      },
    });
    result.vetProfiles[vet.key] = profile.id;
    // Find a vet lists only vets with a live plan; demo vets get a year of the vet plan.
    await prisma.subscription.upsert({
      where: { vetProfileId: profile.id },
      update: { status: SubscriptionStatus.ACTIVE, currentPeriodEnd: yearFromNow },
      create: {
        vetProfileId: profile.id,
        planId: plans.get('VET_INDEPENDENT_MONTHLY'),
        status: SubscriptionStatus.ACTIVE,
        currentPeriodStart: now,
        currentPeriodEnd: yearFromNow,
      },
    });

    let chamber = await prisma.chamber.findFirst({
      where: { vetProfileId: profile.id, name: vet.chamber.name },
    });
    chamber ??= await prisma.chamber.create({
      data: {
        vetProfileId: profile.id,
        name: vet.chamber.name,
        address: vet.chamber.address,
        area: vet.chamber.area,
        city: 'Dhaka',
        latitude: vet.chamber.lat,
        longitude: vet.chamber.lng,
      },
    });
    result.chambers[vet.key] = chamber.id;
    await prisma.$executeRaw`
      UPDATE chambers SET location = ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)::geography
      WHERE id = ${chamber.id}::uuid`;

    await prisma.availabilityRule.deleteMany({ where: { vetProfileId: profile.id } });
    const rules = [];
    for (let day = 1; day <= 7; day += 1) {
      if (day === 5) continue; // Friday off
      rules.push(
        {
          vetProfileId: profile.id,
          chamberId: chamber.id,
          mode: ConsultMode.CLINIC_VISIT,
          dayOfWeek: day,
          startTime: '17:00',
          endTime: '21:00',
          slotMinutes: 20,
        },
        {
          vetProfileId: profile.id,
          chamberId: null,
          mode: ConsultMode.CHAT,
          dayOfWeek: day,
          startTime: '10:00',
          endTime: '13:00',
          slotMinutes: 15,
        },
      );
    }
    await prisma.availabilityRule.createMany({ data: rules });
  }

  // ─── Clinic with an admin and the first vet as a member ─────────────────────────
  const clinic = await prisma.clinic.upsert({
    where: { slug: 'demo-pet-hospital' },
    update: { status: VerificationStatus.APPROVED },
    create: {
      ownerUserId: result.users.clinic,
      name: 'Demo Pet Hospital',
      slug: 'demo-pet-hospital',
      status: VerificationStatus.APPROVED,
      phone: '+8801700000020',
      email: 'clinic@pawly.test',
      about: 'Demo clinic for QA and staging.',
    },
  });
  result.clinicId = clinic.id;
  await prisma.subscription.upsert({
    where: { clinicId: clinic.id },
    update: { status: SubscriptionStatus.ACTIVE, currentPeriodEnd: yearFromNow },
    create: {
      clinicId: clinic.id,
      planId: plans.get('CLINIC_BASIC_MONTHLY'),
      status: SubscriptionStatus.ACTIVE,
      currentPeriodStart: now,
      currentPeriodEnd: yearFromNow,
    },
  });
  for (const [key, role] of [
    ['clinic', ClinicRole.CLINIC_ADMIN],
    ['vet', ClinicRole.VET],
  ] as const) {
    await prisma.clinicMember.upsert({
      where: { clinicId_userId: { clinicId: clinic.id, userId: result.users[key] } },
      update: { role },
      create: { clinicId: clinic.id, userId: result.users[key], role },
    });
  }

  // ─── Seller with active products ──────────────────────────────────────────────
  const seller = await prisma.seller.upsert({
    where: { slug: 'demo-pet-shop' },
    update: { status: VerificationStatus.APPROVED },
    create: {
      ownerUserId: result.users.seller,
      status: VerificationStatus.APPROVED,
      storeName: 'Demo Pet Shop',
      slug: 'demo-pet-shop',
      about: 'Demo seller for QA and staging.',
      phone: '+8801700000030',
      email: 'seller@pawly.test',
      pickupAddress: 'House 12, Road 5, Mirpur 10',
      city: 'Dhaka',
    },
  });
  result.sellerId = seller.id;
  await prisma.sellerMember.upsert({
    where: { sellerId_userId: { sellerId: seller.id, userId: result.users.seller } },
    update: {},
    create: { sellerId: seller.id, userId: result.users.seller, role: SellerRole.OWNER },
  });

  const productCategories = new Map(
    (await prisma.productCategory.findMany()).map((category) => [category.slug, category.id]),
  );
  const products = [
    {
      slug: 'demo-adult-dog-food',
      category: 'food',
      name: 'Adult Dog Food (Chicken)',
      brand: 'DemoPaws',
      species: ['DOG'],
      variants: [
        { sku: 'DEMO-DOGFOOD-3KG', name: '3 kg', price: 250_000, stock: 40 },
        { sku: 'DEMO-DOGFOOD-10KG', name: '10 kg', price: 720_000, stock: 15 },
      ],
    },
    {
      slug: 'demo-cat-tuna-treats',
      category: 'treats',
      name: 'Tuna Cat Treats',
      brand: 'DemoPaws',
      species: ['CAT'],
      variants: [{ sku: 'DEMO-CATTREAT-60G', name: '60 g', price: 35_000, stock: 100 }],
    },
    {
      slug: 'demo-rope-toy',
      category: 'toys',
      name: 'Cotton Rope Toy',
      brand: null,
      species: ['DOG'],
      variants: [{ sku: 'DEMO-ROPE-M', name: 'Medium', price: 45_000, stock: 25 }],
    },
    {
      slug: 'demo-cat-litter',
      category: 'litter',
      name: 'Clumping Cat Litter',
      brand: 'CleanPaw',
      species: ['CAT'],
      variants: [{ sku: 'DEMO-LITTER-5L', name: '5 L', price: 90_000, stock: 3 }],
    },
  ];
  for (const product of products) {
    const categoryId = productCategories.get(product.category);
    if (!categoryId)
      throw new Error(`Product category ${product.category} missing: run migrations first`);
    const saved = await prisma.product.upsert({
      where: { slug: product.slug },
      update: { status: ProductStatus.ACTIVE, deletedAt: null },
      create: {
        sellerId: seller.id,
        categoryId,
        slug: product.slug,
        name: product.name,
        brand: product.brand,
        description: `${product.name}. Demo product for QA and staging.`,
        speciesTags: product.species,
        status: ProductStatus.ACTIVE,
      },
    });
    for (const variant of product.variants) {
      const savedVariant = await prisma.productVariant.upsert({
        where: { sku: variant.sku },
        update: { stock: variant.stock, reserved: 0, isActive: true },
        create: {
          productId: saved.id,
          sku: variant.sku,
          name: variant.name,
          priceMinor: variant.price,
          stock: variant.stock,
        },
      });
      result.variants[variant.sku] = savedVariant.id;
    }
  }

  // ─── A default delivery address for the main pet parent ────────────────────────
  const hasAddress = await prisma.address.count({ where: { userId: result.users.parent } });
  if (!hasAddress) {
    await prisma.address.create({
      data: {
        userId: result.users.parent,
        label: 'Home',
        recipient: 'Demo Pet Parent',
        phone: '+8801700000001',
        line1: 'House 7, Road 3, Dhanmondi',
        area: 'Dhanmondi',
        city: 'Dhaka',
        isDefault: true,
      },
    });
  }

  return result;
}
