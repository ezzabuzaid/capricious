import { Recall } from '@zukhruf/evals';
import {
  NormalizedDcg,
  RankedMatches,
  ReciprocalRank,
  Unjudged,
} from '@zukhruf/evals/ranking';

import type { Evaluation } from '@capricious/cli';

import scifact from '../collections/scifact.ts';
import umbrela from '../judges/umbrela-deepseek.ts';
import unicode61 from '../systems/sqlite-bm25-unicode61.ts';
import porter from '../systems/sqlite-bm25.ts';

export default {
  collection: scifact,
  systems: { 'sqlite-bm25': porter, 'sqlite-bm25-unicode61': unicode61 },
  depth: 100,
  pool: { depth: 10 },
  judge: umbrela,
  measures: {
    'nDCG@10': new NormalizedDcg({ k: 10 }),
    MRR: new ReciprocalRank(),
    'R@100': new Recall(new RankedMatches({ k: 100 })),
    'unjudged@10': new Unjudged({ k: 10 }),
  },
} satisfies Evaluation;
