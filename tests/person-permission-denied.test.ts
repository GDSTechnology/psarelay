import { personPermissionDenied } from '../src/handlers/tool.handler';

describe('personPermissionDenied', () => {
  const raw = 'Autotask POST /Tickets failed: HTTP 500: The logged in Resource does not have the adequate permissions to create this entity type.';

  it('names the person, says nothing was written and gives the Autotask fix', () => {
    const r = personPermissionDenied(new Error(raw), 123, 'Test Person')!;
    expect(r.error_type).toBe('autotask_user_permission');
    expect(r.error).toContain('Test Person (Autotask resource 123)');
    expect(r.error).toContain('Nothing was written');
    expect(String(r.fix)).toMatch(/Security Levels/);
    expect(String(r.fix)).toMatch(/impersonated/);
    expect(r.autotask_error).toBe(raw);
    expect(String(r.instruction)).toMatch(/Do not retry/);
  });

  it('covers the time-entry wording and works without a name', () => {
    const r = personPermissionDenied(new Error(raw.replace('entity type', 'entity timeEntryType')), 7)!;
    expect(r.error).toContain('Autotask resource 7:');
  });

  it('leaves other errors alone', () => {
    expect(personPermissionDenied(new Error('HTTP 500: Value does not fall within the expected range.'), 1)).toBeNull();
    expect(personPermissionDenied(new Error('HTTP 404'), 1)).toBeNull();
  });
});
