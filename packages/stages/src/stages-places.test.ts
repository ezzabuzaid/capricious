import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { test } from '@testrig/parameterized';
import { TemporaryFiles } from '@zukhruf/fs';

import { FileContentError, openRoot } from './index.ts';

const nodeModules = fileURLToPath(
  new URL('../../../node_modules', import.meta.url),
);

// A decision between two systems on the held-out split test, which people
// graded in full.
const files: Record<string, string> = {
  'package.json': '{"type":"module","private":true}\n',
  'data/corpus.jsonl':
    '{"_id":"d1","title":"","text":"apple pie"}\n{"_id":"d2","title":"","text":"banana bread"}\n',
  'data/queries.jsonl':
    '{"_id":"q1","text":"apple"}\n{"_id":"q2","text":"banana"}\n',
  'data/qrels/dev.tsv': 'query-id\tcorpus-id\tscore\nq1\td1\t2\n',
  'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq2\td2\t2\n',
  'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/declarations/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
`,
  'src/evaluations/tiny-eval.ts': `import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';

const nothing = async () => ({
  unavailable: [],
  retrieve: async () => ({ passages: [], failures: new Map() }),
});
const none = async () => ({
  unavailable: [],
  retrieve: async () => ({ passages: [], failures: new Map() }),
});

export default {
  collection: tiny,
  systems: { nothing, none },
  depth: 2,
  measures: [new NormalizedDcg({ k: 10 })],
};
`,
  'src/decisions/pick.ts': `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: 'nothing',
    change: 'none',
    rule: { success: ['nDCG@10'], guardrails: [], secondaries: [] },
  },
  test: { resamples: 100, seed: 1 },
};
`,
};

void test.each(
  [
    { place: 'output/scores', holds: 'scores' },
    { place: 'output/runs', holds: 'run' },
  ],
  ({ place, holds }) =>
    test(`plan gives one Blocked for a confirm, whose reason is a FileContentError that names ${place}, when a file is in its place, and no step`, async () => {
      // Arrange
      await using folder = await new TemporaryFiles().directory('places-', {
        files,
      });
      await symlink(nodeModules, join(folder.path, 'node_modules'), 'junction');
      const path = join(folder.path, place);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, '');
      const root = await openRoot(folder.path);

      // Act
      const { steps, blocked } = await root.plan(
        { kind: 'declaration', name: 'pick' },
        'estimate',
      );

      // Assert
      assert.deepEqual(steps, []);
      assert.deepEqual(
        blocked.map(({ stage, trigger }) => ({ stage, trigger })),
        [{ stage: 'confirm:pick@test', trigger: 'manual' }],
      );
      const [{ reason } = {}] = blocked;
      assert.ok(reason instanceof FileContentError);
      assert.equal(reason.file, place);
      assert.equal(
        reason.message,
        `${place}: is no folder, so it can hold no ${holds}: move it away`,
      );
    }),
);
