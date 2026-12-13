import { TenantContext } from '../tenant/tenant.context';

/**
 * Shared test helper for integration/e2e specs that call PrismaService or
 * tenant-scoped services outside an HTTP request (where TenantMiddleware has not
 * established an AsyncLocalStorage TenantContext).
 *
 * When no explicit `TenantContext.run(...)` store is active (`getStore() === undefined`),
 * `isSystemContext()` defaults to `true` for the spec's lifecycle (including `afterAll`
 * cleanup). Whenever TenantMiddleware or a test runs `TenantContext.run(store, ...)`,
 * `getStore()` is defined and `!!store.isSystemContext` is respected normally.
 */
export function registerTestSystemContext(): void {
  beforeAll(() => {
    jest.spyOn(TenantContext, 'isSystemContext').mockImplementation(() => {
      const store = TenantContext.getStore();
      if (store === undefined) {
        return true;
      }
      return !!store.isSystemContext;
    });
  });
}
