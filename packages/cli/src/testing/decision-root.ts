import { Command } from '@zukhruf/process';

import { cli } from './capricious.ts';
import { DecisionRecords } from './decision-records.ts';
import { git } from './git.ts';
import { judgedRoot } from './judged-root.ts';

const finds = (document: string) => `export default async function finds() {
  return {
    retrieve: async () => ({
      passages: [{ passage: { id: '${document}', source: '${document}', content: '' } }],
      failures: new Map(),
    }),
  };
}
`;

const decides = (baseline: string, change: string) =>
  `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: '${baseline}',
    change: '${change}',
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: [] },
  },
  test: { resamples: 200, seed: 1 },
};
`;

// A git repository whose root declares the decisions pick and twin, between a
// system that finds d1 and one that finds d2, on one held-out split, test.
// People graded each pair, so confirm needs no judge.
export async function decisionRoot() {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(
    await judgedRoot({
      '.gitignore': '/node_modules\n',
      'data/qrels/dev.tsv':
        'query-id\tcorpus-id\tscore\nq1\td1\t1\nq1\td2\t0\n',
      'data/qrels/test.tsv':
        'query-id\tcorpus-id\tscore\nq2\td1\t0\nq2\td2\t1\n',
      'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 2 }),
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
`,
      'src/systems/first.ts': finds('d1'),
      'src/systems/second.ts': finds('d2'),
      'src/evaluations/tiny-eval.ts': `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import first from '../systems/first.ts';
import second from '../systems/second.ts';

export default {
  collection: tiny,
  systems: { first, second },
  depth: 3,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
      'src/decisions/pick.ts': decides('first', 'second'),
      'src/decisions/twin.ts': decides('second', 'first'),
    }),
  );
  await git(folder.path, 'init', '--quiet');
  resources.move();
  return folder;
}

// The root after pick confirmed test, and the path of its record.
export async function confirmedRoot(signal: AbortSignal) {
  await using resources = new AsyncDisposableStack();
  const folder = resources.use(await decisionRoot());
  const record = await new DecisionRecords(folder.path).confirm('pick', signal);
  resources.move();
  return Object.assign(folder, { record });
}

// Ends at the time limit of the test, so a bin that opens a pipe and waits for
// its writer fails the test.
export const withinLimit = { timeout: 60_000 };

export async function runDecision(
  signal: AbortSignal,
  command: 'plan' | 'confirm',
  name: 'pick' | 'twin',
  root: string,
  environment: NodeJS.ProcessEnv = {},
) {
  return new Command(process.execPath, [cli, command, name, '--root', root], {
    env: { ...process.env, ...environment },
    clock: globalThis,
  }).run({ signal });
}
