type MockFn = jest.Mock;
export type ModelMock = Record<string, MockFn>;

/**
 * A PrismaService double: `prisma.user.findUnique` etc. are jest.fn(), created on first use.
 * Pass it to constructors as `prisma as never` (it is not typed as PrismaService on purpose,
 * so `.mockResolvedValue` and friends type-check).
 */
export type PrismaMock = Record<string, ModelMock & MockFn> & {
  $transaction: MockFn;
  $queryRaw: MockFn;
  $executeRaw: MockFn;
};

/**
 * `$transaction(fn)` runs `fn` with the same mock (so assertions see every call);
 * `$transaction([...promises])` resolves them all, like Prisma's batch form.
 */
export function mockPrisma(): PrismaMock {
  const models = new Map<string | symbol, ModelMock>();
  const root: Record<string | symbol, unknown> = {
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
    $connect: jest.fn(),
    $disconnect: jest.fn(),
  };
  const proxy: PrismaMock = new Proxy(root, {
    get(target, property) {
      if (property in target) return target[property];
      if (typeof property === 'symbol' || property === 'then') return undefined;
      let model = models.get(property);
      if (!model) {
        model = new Proxy<ModelMock>(
          {},
          {
            get(methods: ModelMock, method: string): jest.Mock {
              methods[method] ??= jest.fn();
              return methods[method];
            },
          },
        );
        models.set(property, model);
      }
      return model;
    },
  }) as unknown as PrismaMock;
  root.$transaction = jest.fn((arg: unknown) =>
    typeof arg === 'function'
      ? (arg as (tx: PrismaMock) => unknown)(proxy)
      : Promise.all(arg as Promise<unknown>[]),
  );
  return proxy;
}
