// The "Autotask permissions" docs page must list every record type and module the setup check probes, and every
// Resource Impersonation row the check's fix names — so the docs and the check can't drift apart.

import { readFileSync } from 'fs';
import { join } from 'path';
import { IMPERSONATION_NEEDS, MODULES } from '../src/setup/check';

const page = readFileSync(join(__dirname, '..', 'website', 'src', 'content', 'docs', 'getting-started', 'autotask-permissions.md'), 'utf8');

describe('Autotask permissions page', () => {
  test.each(MODULES.map((m) => [m.name, m] as const))('lists module %s and every record it needs', (_n, m) => {
    expect(page).toContain(`| ${m.name} |`);
    for (const n of m.needs) expect(page).toMatch(new RegExp(`\\b${n.entity}\\b`));
  });
  test('lists every Resource Impersonation row the setup fix names', () => {
    for (const row of IMPERSONATION_NEEDS) expect(page).toContain(row);
  });
});
