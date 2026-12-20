import { applyTenantScope } from './tenant-scope.util';

describe('applyTenantScope', () => {
  it('adds the organization id while preserving the existing filter', () => {
    const filter = { status: 'active', limit: 20 };

    expect(applyTenantScope(filter, 'org-123')).toEqual({
      status: 'active',
      limit: 20,
      organizationId: 'org-123',
    });
  });

  it('allows an explicitly requested cross-tenant query without changing the filter', () => {
    const filter = { status: 'active' };

    expect(applyTenantScope(filter, null, { allowCrossTenant: true })).toBe(filter);
  });

  it.each([
    ['an empty string', ''],
    ['null', null],
    ['undefined', undefined],
  ])('rejects %s organization ids when cross-tenant access is not enabled', (_, organizationId) => {
    expect(() => applyTenantScope({}, organizationId)).toThrow(
      'organizationId is required to scope this query; pass allowCrossTenant to bypass explicitly'
    );
  });

  it('uses the supplied organization id at the boundary of a non-empty value', () => {
    const filter = { archived: false };

    expect(applyTenantScope(filter, 'a')).toEqual({
      archived: false,
      organizationId: 'a',
    });
  });
});
