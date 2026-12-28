export type DeclarationKind =
  'evaluation' | 'comparison' | 'decision' | 'check';

export const folders = {
  evaluation: 'evaluations',
  comparison: 'comparisons',
  decision: 'decisions',
  check: 'checks',
} as const satisfies Record<DeclarationKind, string>;
