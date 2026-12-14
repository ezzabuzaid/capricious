import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/scifact-bm25.ts';

export default {
  evaluation,
  design: {
    kind: 'many-to-one',
    baseline: { system: 'sqlite-bm25-unicode61', at: 'HEAD' },
    changes: ['sqlite-bm25-unicode61'],
    primary: 'nDCG@10',
    secondaries: ['MRR', 'R@100'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
