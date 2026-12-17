import { personPermissionDenied } from '../src/handlers/tool.handler';

describe('personPermissionDenied', () => {
  const raw = 'Autotask POST /Tickets failed: HTTP 500: The logged in Resource does not have the adequate permissions to create this entity type.';

  it('names the person, says nothing was written and gives the Autotask fix', () => {
    const r = personPermissionDenied(new Error(raw), 123, 'Test Person')!;
    expect(r.error_type).toBe('autotask_impersonation_permission');
    expect(r.error).toContain('Test Person (Autotask resource 123)');
    expect(r.error).toContain('Nothing was written');
    expect(r.error).toMatch(/API user/);
    // The API user's Resource Impersonation comes first: it was the real cause on 2026-12-17.
    expect(String(r.fix)).toMatch(/\(1\) FIRST the security level of PSArelay's API user.*Resource Impersonation.*\(2\) The security level of this person/);
    expect(String(r.fix)).toMatch(/impersonated/);
    expect(String(r.instruction)).not.toMatch(/API user is not the problem/);
    expect(r.autotask_error).toBe(raw);
    expect(String(r.instruction)).toMatch(/Do not retry/);
  });

  it('covers the time-entry wording and works without a name', () => {
    const r = personPermissionDenied(new Error(raw.replace('entity type', 'entity timeEntryType')), 7)!;
    expect(r.error).toContain('Autotask resource 7. ');
  });

  it('leaves other errors alone', () => {
    expect(personPermissionDenied(new Error('HTTP 500: Value does not fall within the expected range.'), 1)).toBeNull();
    expect(personPermissionDenied(new Error('HTTP 404'), 1)).toBeNull();
  });
});
