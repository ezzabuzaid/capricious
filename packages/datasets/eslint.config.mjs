import baseConfig, { modernNodeRecommended } from '../../eslint.config.mjs';

export default [
  ...baseConfig,
  ...modernNodeRecommended,
  {
    files: ['src/**/*.ts'],
    ignores: ['src/tool-calls.ts', 'src/tool-calls/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/tool-calls', '**/tool-calls.*', '**/tool-calls/**'],
              message:
                'The subpath tool-calls may import the rest of the package, and the rest never imports it (ADR 0015).',
            },
          ],
        },
      ],
    },
  },
];
