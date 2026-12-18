import baseConfig, { modernNodeRecommended } from '../../eslint.config.mjs';

export default [
  ...baseConfig,
  ...modernNodeRecommended,
  {
    // The lock fingerprints the import graph of stages.ts, the code that
    // every stage lists: an edit of the plan and run policy of root.ts must
    // stale no stage, and the system module that each worker loads by its
    // URL is no stage's code (#8241).
    files: ['src/**/*.ts'],
    ignores: ['src/root.ts', 'src/index.ts', 'src/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['./root', './root.*'],
              message:
                'The modules of stages.ts are the code of every stage: the plan and run policy of root.ts stays out of their import graph.',
            },
            {
              group: ['./declared-system', './declared-system.*'],
              message:
                'declared-system.ts is loaded by each worker by its URL, never imported by the stages.',
            },
          ],
        },
      ],
    },
  },
];
