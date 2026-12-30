import { git } from './git.ts';
import { fakeJudge, judgedRoot } from './judged-root.ts';

type Proven = boolean | null;

const rows = (proven: Readonly<Record<string, Proven>>) =>
  Object.entries(proven)
    .map(
      ([id, value]) =>
        `${JSON.stringify({ _id: id, text: `the text of ${id}`, proven: value })}\n`,
    )
    .join('');

const qrels = (grades: Readonly<Record<string, Record<string, number>>>) =>
  [
    'query-id\tcorpus-id\tscore',
    ...Object.entries(grades).flatMap(([query, documents]) =>
      Object.entries(documents).map(
        ([document, grade]) => `${query}\t${document}\t${grade}`,
      ),
    ),
    '',
  ].join('\n');

// The source of a system that finds these documents for each query.
export const finds = (
  ...documents: readonly string[]
) => `export default async function finds() {
  return {
    unavailable: [],
    retrieve: async () => ({
      passages: ${JSON.stringify(documents)}.map((id) => ({
        passage: { id, source: id, content: '' },
      })),
      failures: new Map(),
    }),
  };
}
`;

// The evaluation of the root, with the source of its slices, if any.
export function slicedEvaluation(slices?: string): string {
  return `import { HitRate, NormalizedDcg } from '@zukhruf/evals/ranking';
import { PairSlice } from '@capricious/collections';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import first from '../systems/first.ts';
import second from '../systems/second.ts';

export default {
  collection: tiny,
  systems: { first, second },
  depth: 3,
  pool: { depth: 3 },
  judge,
  measures: [new NormalizedDcg({ k: 10 }), new HitRate({ k: 1 })],${slices === undefined ? '' : `\n  slices: ${slices},`}
};
`;
}

export const provenSlice =
  "[new PairSlice({ name: 'proven', query: { proven: true }, document: { proven: true } })]";

// A git repository whose root has a stage of each kind. The rows of its
// collection have the column proven. On dev the slice of the proven pairs holds
// q1 and q2, and q2 keeps no relevant pair in it, as d2 is not proven.
export async function slicedRoot(files: Readonly<Record<string, string>> = {}) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(
    await judgedRoot({
      'data/corpus.jsonl': rows({
        d1: true,
        d2: false,
        d3: true,
        d4: null,
        d5: true,
      }),
      'data/queries.jsonl': rows({
        q1: true,
        q2: true,
        q3: false,
        q4: null,
        t1: true,
        t2: false,
      }),
      'data/qrels/dev.tsv': qrels({
        q1: { d1: 1, d2: 1, d3: 0 },
        q2: { d2: 1 },
        q3: { d3: 1 },
        q4: { d1: 1 },
      }),
      'data/qrels/test.tsv': qrels({
        t1: { d1: 1, d2: 1, d3: 0 },
        t2: { d2: 1 },
      }),
      'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 2 }),
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
`,
      // The judge grades each hole 0 on dev and on test, and then its check
      // gives these grades to the known pairs of dev, in their order.
      'src/judges/judge.ts': fakeJudge({
        batches: [[0], [0], [3, 0, 0, 3, 0, 3]],
      }),
      'src/systems/first.ts': finds('d2', 'd3', 'd1'),
      'src/systems/second.ts': finds('d1', 'd2', 'd5'),
      'src/evaluations/tiny-eval.ts': slicedEvaluation(),
      'src/comparisons/pair.ts': `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'first',
    changes: ['second'],
    primary: 'nDCG@10',
    secondaries: ['Success@1'],
  },
  test: { resamples: 200, seed: 1 },
};
`,
      'src/decisions/pick.ts': `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: 'first',
    change: 'second',
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: [] },
  },
  test: { resamples: 200, seed: 1 },
};
`,
      ...files,
    }),
  );
  // confirm asks git for the commit.
  await git(folder.path, 'init', '--quiet');
  resources.move();
  return folder;
}
