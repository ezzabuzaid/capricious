import nx from '@nx/eslint-plugin';
import zukhruf from '@zukhruf/eslint';
import modernNode from '@zukhruf/eslint/modern-node';
import { manifest } from '@zukhruf/eslint/nx';
import { defineConfig } from 'eslint/config';

// Modern Node is for code that runs on Node. A browser bundle stays out. Each
// project has its own eslint.config.mjs that spreads the default export, so a
// Node project spreads this block too.
export const modernNodeRecommended = defineConfig({
  plugins: { 'modern-node': modernNode },
  extends: ['modern-node/recommended'],
});

export default [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  {
    // Flat config never reads .gitignore, so build output is listed here.
    ignores: [
      '**/.nx',
      '**/coverage',
      '**/dist',
      '**/node_modules',
      '**/out-tsc',
      '**/*.tsbuildinfo',
      '**/vite.config.*.timestamp*',
      '**/vitest.config.*.timestamp*',
      '**/.sdk-it',
    ],
  },
  {
    files: ['**/*.{js,jsx,ts,tsx}'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          depConstraints: [{ sourceTag: '*', onlyDependOnLibsWithTags: ['*'] }],
        },
      ],
    },
  },
  ...zukhruf.configs['base'],
  ...zukhruf.configs['tests'],
  ...zukhruf.configs['diagnostics'],
  ...zukhruf.configs['env'],
  ...zukhruf.configs['nx-project-json'],
  ...zukhruf.configs['github-actions'],
  ...zukhruf.configs['markdown'],
  ...manifest.configs.recommended,
  {
    rules: { 'zukhruf/no-of-suffix': 'error' },
  },
  {
    // The lock fingerprints the import graph of the module that the stages
    // list as their code: an edit of the policy that plans and runs them, or
    // of how the cli shows them, must stale no stage, and the system module
    // that each worker loads by its URL is no stage's code (#8241). The cli's
    // own config spreads this one, and names its files from packages/cli.
    files: ['packages/cli/src/stages.ts', 'src/stages.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                './root',
                './root.*',
                './render',
                './render.*',
                './cli',
                './cli.*',
              ],
              message:
                'stages.ts is the code of every stage: the plan and run policy of root.ts and the rendering of the cli stay out of its import graph.',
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
  // The files that this config lints itself, and the config files of each
  // project: all of them run on Node.
  ...defineConfig({
    files: ['*.config.{ts,mjs}', '.husky/*.ts', 'tools/*.mjs'],
    extends: [modernNodeRecommended],
  }),
];
