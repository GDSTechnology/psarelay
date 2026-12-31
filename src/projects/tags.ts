// Marks PSArelay reads back from a task's description. They live in Autotask itself, so a project keeps working
// whoever edits it, and nothing has to be kept in step in a second place.
//
//   [MILESTONE-ID:123]          completing this task releases that contract milestone for billing
//   [WAITS-FOR-PAYMENT:123]     this task is done when the invoice of that milestone is paid
//   [ON-SITE]                   work at the customer: photos are expected for every day time is logged

export const ON_SITE = '[ON-SITE]';
export const milestoneTag = (id: number): string => `[MILESTONE-ID:${id}]`;
export const paymentTag = (id: number): string => `[WAITS-FOR-PAYMENT:${id}]`;

const ids = (text: unknown, name: string): number[] =>
  [...new Set([...String(text ?? '').matchAll(new RegExp(`\\[${name}:\\s*(\\d+)\\s*\\]`, 'gi'))].map((m) => Number(m[1])))];

export const milestoneIds = (description: unknown): number[] => ids(description, 'MILESTONE-ID');
export const paymentIds = (description: unknown): number[] => ids(description, 'WAITS-FOR-PAYMENT');
/** The description without the mark of one milestone. */
export const withoutMilestone = (description: string, id: number): string =>
  description.replace(new RegExp(`[ \\t]*\\[MILESTONE-ID:\\s*0*${id}\\s*\\]`, 'gi'), '').replace(/^[ \t]+(?=\[(?:MILESTONE-ID|WAITS-FOR-PAYMENT|ON-SITE)\b)/gim, '').trimEnd();
export const isOnSite = (description: unknown): boolean => String(description ?? '').toUpperCase().includes(ON_SITE);
