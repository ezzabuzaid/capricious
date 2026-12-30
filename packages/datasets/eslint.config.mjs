import baseConfig, { modernNodeRecommended } from '../../eslint.config.mjs';

export default [
  ...baseConfig,
  ...modernNodeRecommended,
  {
    files: ['src/**/*.ts'],
    // The programs of the tests stand outside the core, as a host does.
    ignores: ['src/batteries/**', 'src/testing/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '(^|/)batteries/',
              message:
                'The core imports no battery, so a new battery changes no file of the core (ADR 0018).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/batteries/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^\\.\\./(?!literal\\.ts$)',
              message:
                'A battery imports packages, its own folder and ../literal.ts: no file of the core and no other battery (ADR 0018).',
            },
          ],
        },
      ],
    },
  },
];
