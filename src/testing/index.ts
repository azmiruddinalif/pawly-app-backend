/**
 * Unit-test utilities (KAN-240). Not part of the build (see tsconfig.build.json).
 *
 * - `mockPrisma()`: a PrismaService stand-in whose every model method is a jest.fn().
 * - `httpContext()`: an ExecutionContext for guards, with handler metadata and a request.
 * - `mockProviders`: ready-made doubles for SMS, mail, push, storage and payment gateways.
 * - `buildModule()`: a Nest testing module with those doubles registered.
 */
export * from './execution-context';
export * from './prisma-mock';
export * from './providers';
