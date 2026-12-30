import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { hash } from 'node:crypto';
import { once } from 'node:events';
import {
  appendFile,
  chmod,
  copyFile,
  glob,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';

import { test } from '@testrig/parameterized';
import {
  type BatchApi,
  BatchMismatchError,
  ModelPrices,
  UnknownStartError,
} from '@zukhruf/batch';
import { JsonDecision, TrecRes } from '@zukhruf/evals/ranking';
import { isErrno } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';
import { z } from 'zod';

import { type Judgments, JudgmentsFile } from '@capricious/assessor';
import { SpeedRecord } from '@capricious/run';

import { capricious, cli } from './testing/capricious.ts';
import { DecisionRecords } from './testing/decision-records.ts';
import type { FakeBatchesOptions } from './testing/fake-batches.ts';
import { git } from './testing/git.ts';
import { writeJudgments } from './testing/judgments.ts';
import { lockedStages } from './testing/lock.ts';
import { temporaryRoot } from './testing/temporary-root.ts';

// A tiny collection and one system, words, that ranks first the document
// holding the query's word.
const files: Record<string, string> = {
  'package.json': '{"type":"module","private":true}\n',
  'data/corpus.jsonl': [
    '{"_id":"d1","title":"","text":"apple pie"}',
    '{"_id":"d2","title":"","text":"banana bread"}',
    '{"_id":"d3","title":"","text":"cherry tart"}',
    '',
  ].join('\n'),
  'data/queries.jsonl': [
    '{"_id":"q1","text":"apple"}',
    '{"_id":"q2","text":"banana"}',
    '{"_id":"q3","text":"cherry"}',
    '',
  ].join('\n'),
  'data/qrels.json': '{"q1":{"d1":2},"q2":{"d2":2},"q3":{"d3":1}}\n',
  'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { JsonQrelsLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  () => new JsonQrelsLayout(),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
`,
  'src/judges/judge.ts': `import { Route, WaitForEnd } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';

export default { prompt: new UmbrelaJudge(), sending: new WaitForEnd(new Route({ api: { provider: 'none', doStartBatch() {} }, model: 'none' })), sampling: { kind: 'fixed' } };
`,
  'src/systems/words.ts': `export default async function words(collection) {
  return {
    unavailable: [],
    retrieve: async (query) => ({
      passages: (await Array.fromAsync(collection.corpus))
        .map(([id, doc]) => ({
          passage: { id, source: id, content: doc.text },
          score: doc.text.includes(query) ? 2 : 1,
        }))
        .toSorted((a, b) => b.score - a.score),
      failures: new Map(),
    }),
  };
}
`,
  'src/evaluations/tiny-eval.ts': `import { NormalizedDcg, ReciprocalRank } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import words from '../systems/words.ts';

export default {
  collection: tiny,
  systems: { words },
  depth: 3,
  pool: { depth: 3 },
  judge,
  measures: [new NormalizedDcg({ k: 10 }), new ReciprocalRank()],
};
`,
};

// A many-to-one comparison of tiny-eval, its operands as TypeScript source.
function comparison(baseline: string, changes: string): string {
  return `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  design: { kind: 'many-to-one', baseline: ${baseline}, changes: ${changes}, primary: 'nDCG@10', secondaries: ['RR'] },
  test: { resamples: 100, seed: 1 },
};
`;
}

// A git repository with no commit yet.
async function root() {
  const folder = await temporaryRoot(files);
  await git(folder.path, 'init', '--quiet');
  return folder;
}

// Runs words and commits its run file, changed first by edit.
async function commitRun(folder: string, edit = (run: string) => run) {
  const ran = await capricious('run', 'tiny-eval', '--root', folder);
  assert.equal(ran.exitCode, 0, ran.stderr);
  const path = join(folder, 'output/runs/tiny/test/words.txt');
  await writeFile(path, edit(await readFile(path, 'utf8')));
  await git(folder, 'add', 'output/runs');
  await git(folder, 'commit', '--quiet', '--message', 'runs');
}

async function declareComparison(folder: string, name: string, source: string) {
  await mkdir(join(folder, 'src/comparisons'), { recursive: true });
  const file = join(folder, 'src/comparisons', `${name}.ts`);
  await writeFile(file, source);
  return file;
}

// words ranks d1 first for q1; with a score of 0 a reader ranks it last.
function d1LastForQ1(run: string): string {
  const changed = run.replace(/^(q1 Q0 d1 \d+) \S+/m, '$1 0');
  assert.notEqual(changed, run);
  return changed;
}

void test('a revision that does not hold the run file is a problem of the comparison that names the revision and the path', async () => {
  await using folder = await root();
  await git(folder.path, 'commit', '--quiet', '--allow-empty', '-m', 'empty');
  await git(folder.path, 'tag', 'first');
  await commitRun(folder.path);
  const file = await declareComparison(
    folder.path,
    'words-vs-first',
    comparison(`{ system: 'words', at: 'first' }`, `['words']`),
  );

  const result = await capricious(
    'compare',
    'words-vs-first',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    `capricious: compare:words-vs-first: blocked (automatic): ${file}: the revision first has no output/runs/tiny/test/words.txt\n`,
  );
});

// tiny-eval with a second system, new-system, and a comparison of it with its
// own run file at the tag v1, committed before any run of it. The tag is the
// caller's to make.
async function declareNewSystem(folder: string): Promise<string> {
  await writeFile(
    join(folder, 'src/evaluations/tiny-eval.ts'),
    `import { NormalizedDcg, ReciprocalRank } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import words from '../systems/words.ts';

export default {
  collection: tiny,
  systems: { words, 'new-system': words },
  depth: 3,
  pool: { depth: 3 },
  judge,
  measures: [new NormalizedDcg({ k: 10 }), new ReciprocalRank()],
};
`,
  );
  const file = await declareComparison(
    folder,
    'new-system-vs-v1',
    comparison(`{ system: 'new-system', at: 'v1' }`, `['new-system']`),
  );
  await git(folder, 'add', 'src');
  await git(folder, 'commit', '--quiet', '--message', 'new-system');
  return file;
}

void test('a run of an evaluation succeeds while a comparison names a revision that lacks its run file', async () => {
  await using folder = await root();
  await declareNewSystem(folder.path);
  await git(folder.path, 'tag', 'v1');

  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  const run = await readFile(
    join(folder.path, 'output/runs/tiny/test/new-system.txt'),
    'utf8',
  );
  assert.deepEqual(
    new Set(
      run
        .trim()
        .split('\n')
        .map((line) => line.split(' ')[0]),
    ),
    new Set(['q1', 'q2', 'q3']),
  );
});

void test('a comparison whose revision lacks the run file is refused in one line that names the comparison file, the revision and the path, and runs nothing', async () => {
  await using folder = await root();
  const file = await declareNewSystem(folder.path);
  await git(folder.path, 'tag', 'v1');

  const result = await capricious(
    'compare',
    'new-system-vs-v1',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    `capricious: compare:new-system-vs-v1: blocked (automatic): ${file}: the revision v1 has no output/runs/tiny/test/new-system.txt\n`,
  );
});

void test('plan shows the stages of a comparison whose revision lacks the run file as blocked, after every other stage as it plans it', async () => {
  await using folder = await root();
  const file = await declareNewSystem(folder.path);
  await git(folder.path, 'tag', 'v1');

  const result = await capricious('plan', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  // Each line is "<stage>: <action> (<trigger>): <why>".
  const steps = result.lines
    .filter(Boolean)
    .map((line) => /^(.+?: \w+ \(\w+\))/.exec(line)?.[1]);
  assert.deepEqual(steps, [
    'run:tiny@test/words: run (automatic)',
    'run:tiny@test/new-system: run (automatic)',
    'judge:tiny@test/judge: hold (manual)',
    'judge-check:tiny@test/judge: hold (manual)',
    'agreement:tiny@test/judge: run (automatic)',
    'score:tiny-eval@test: run (automatic)',
    'compare:new-system-vs-v1: blocked (automatic)',
    'report:new-system-vs-v1: blocked (automatic)',
  ]);
  const reason = `${file}: the revision v1 has no output/runs/tiny/test/new-system.txt`;
  assert.deepEqual(
    result.lines.filter((line) => line.includes(': blocked (')),
    [
      `compare:new-system-vs-v1: blocked (automatic): ${reason}`,
      `report:new-system-vs-v1: blocked (automatic): ${reason}`,
    ],
  );
});

void test('repro with no stage runs every stage that is not blocked, then names each blocked stage and exits 1 for a blocked automatic one', async () => {
  // Arrange
  await using folder = await root();
  const file = await declareNewSystem(folder.path);
  await git(folder.path, 'tag', 'v1');
  const reason = `${file}: the revision v1 has no output/runs/tiny/test/new-system.txt`;

  // Act
  const result = await capricious('repro', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  for (const stage of [
    'run:tiny@test/words',
    'run:tiny@test/new-system',
    'agreement:tiny@test/judge',
    'score:tiny-eval@test',
  ])
    assert.ok(result.lines.includes(`${stage}: done`), result.stdout);
  assert.deepEqual(result.lines.filter(Boolean).slice(-2), [
    `compare:new-system-vs-v1: blocked (automatic): ${reason}`,
    `report:new-system-vs-v1: blocked (automatic): ${reason}`,
  ]);
  // The score's warnings come first on stderr.
  assert.equal(
    result.stderr.trimEnd().split('\n').at(-1),
    `capricious: compare:new-system-vs-v1: blocked (automatic): ${reason}; report:new-system-vs-v1: blocked (automatic): ${reason}`,
  );
});

void test('plan --check after repro of a root with a blocked automatic stage exits 1 and names only the blocked stages', async () => {
  // Arrange
  await using folder = await root();
  const file = await declareNewSystem(folder.path);
  await git(folder.path, 'tag', 'v1');
  const reason = `${file}: the revision v1 has no output/runs/tiny/test/new-system.txt`;
  const reproduced = await capricious('repro', '--root', folder.path);
  assert.equal(reproduced.exitCode, 1, reproduced.stdout);

  // Act
  const checked = await capricious('plan', '--check', '--root', folder.path);
  const json = await capricious(
    'plan',
    '--check',
    '--json',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(checked.exitCode, 1, checked.stdout);
  assert.equal(
    checked.stderr,
    `capricious: compare:new-system-vs-v1: blocked (automatic): ${reason}; report:new-system-vs-v1: blocked (automatic): ${reason}\n`,
  );
  assert.equal(json.exitCode, 1, json.stdout);
  const { check } = z
    .object({
      check: z.object({
        ok: z.boolean(),
        stale: z.array(z.string()),
        blocked: z.array(z.string()),
      }),
    })
    .parse(JSON.parse(json.stdout));
  assert.deepEqual(check, {
    ok: false,
    stale: [],
    blocked: ['compare:new-system-vs-v1', 'report:new-system-vs-v1'],
  });
});

void test('repro of a blocked stage runs nothing and exits 1 with its line', async () => {
  // Arrange
  await using folder = await root();
  const file = await declareNewSystem(folder.path);
  await git(folder.path, 'tag', 'v1');

  // Act
  const result = await capricious(
    'repro',
    'report:new-system-vs-v1',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    `capricious: report:new-system-vs-v1: blocked (automatic): ${file}: the revision v1 has no output/runs/tiny/test/new-system.txt\n`,
  );
  await assert.rejects(
    readFile(join(folder.path, 'output/runs/tiny/test/words.txt')),
    { code: 'ENOENT' },
  );
});

void test('a comparison whose revision gains the run file compares it', async () => {
  await using folder = await root();
  await declareNewSystem(folder.path);
  const compare = () =>
    capricious('compare', 'new-system-vs-v1', '--root', folder.path);
  const blocked = await compare();
  assert.equal(blocked.exitCode, 1, blocked.stdout);

  await commitRun(folder.path);
  await git(folder.path, 'tag', 'v1');
  const result = await compare();

  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    result.lines.includes(
      'new-system against new-system@v1: unchanged (3 of 3 queries tied on every measure)',
    ),
    result.stdout,
  );
});

// A fixed revision of HEAD, as a comparison names it: a tag that it makes, or
// a sha.
type Pin = (folder: string) => Promise<string>;

const tagged: Pin = async (folder) => {
  await git(folder, 'tag', 'v1');
  return 'v1';
};
const fullSha: Pin = async (folder) =>
  (await git(folder, 'rev-parse', 'HEAD')).trim();
const abbreviatedSha: Pin = async (folder) =>
  (await fullSha(folder)).slice(0, 7);

type Version = {
  readonly name: string;
  readonly committed: (run: string) => string;
  // The line of the verdicts after "words against words@<revision>: ".
  readonly verdict: string;
};

const sameRun: Version = {
  name: 'the same run file prints unchanged',
  committed: (run) => run,
  verdict: 'unchanged (3 of 3 queries tied on every measure)',
};
const rankedApart: Version = {
  name: 'a run file that ranks one query apart prints the gate',
  committed: d1LastForQ1,
  verdict: 'gate closed, family of 1',
};

void test.each<Version & { readonly revision: string; readonly pin: Pin }>(
  [
    { ...sameRun, revision: 'a tag', pin: tagged },
    { ...rankedApart, revision: 'a tag', pin: tagged },
    { ...sameRun, revision: 'a sha', pin: fullSha },
    { ...rankedApart, revision: 'an abbreviated sha', pin: abbreviatedSha },
  ],
  ({ name, committed, verdict, revision, pin }) =>
    test(`a system compared with its version at ${revision}: ${name}`, async () => {
      await using folder = await root();
      await commitRun(folder.path, committed);
      const at = await pin(folder.path);
      await declareComparison(
        folder.path,
        'words-vs-past',
        comparison(`{ system: 'words', at: '${at}' }`, `['words']`),
      );

      const result = await capricious(
        'compare',
        'words-vs-past',
        '--root',
        folder.path,
      );

      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(
        result.lines.includes(`words against words@${at}: ${verdict}`),
        result.stdout,
      );
    }),
);

type Moving = {
  readonly name: string;
  readonly at: string;
  // What the refusal says moves.
  readonly moves: string;
};

void test.each<Moving>(
  [
    { name: 'HEAD', at: 'HEAD', moves: 'HEAD' },
    { name: 'a revision relative to HEAD', at: 'HEAD~1', moves: 'HEAD' },
    { name: 'a revision relative to @', at: '@^', moves: '@' },
    { name: 'a branch', at: 'feature', moves: 'the branch feature' },
    { name: 'a reflog entry of a tag', at: 'v1@{0}', moves: 'a reflog entry' },
  ],
  ({ name, at, moves }) =>
    test(`a comparison with a past version at ${name} is refused in one line that names the operand, a sha or a tag, and diff`, async () => {
      await using folder = await root();
      await commitRun(folder.path);
      await git(folder.path, 'branch', 'feature');
      await git(folder.path, 'tag', 'v1');
      const file = await declareComparison(
        folder.path,
        'words-vs-past',
        comparison(`{ system: 'words', at: '${at}' }`, `['words']`),
      );

      const result = await capricious(
        'compare',
        'words-vs-past',
        '--root',
        folder.path,
      );

      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(
        result.stderr,
        `capricious: 1 of 1 comparisons do not load\n${file} has 1 problem:\n- design.baseline: words@${at} is at ${moves}, which moves with each commit: name a commit sha or a tag, or compare words as it runs now with ${at} by capricious diff <comparison> --at ${at}, of a comparison that names words\n`,
      );
    }),
);

void test.each<Version>(
  [sameRun, rankedApart],
  ({ name, committed, verdict }) =>
    test(`diff compares a system as it runs now with its run file at HEAD and leaves the lock as it was: ${name}`, async () => {
      await using folder = await root();
      await commitRun(folder.path, committed);
      await git(folder.path, 'tag', 'v1');
      await declareComparison(
        folder.path,
        'words-vs-v1',
        comparison(`{ system: 'words', at: 'v1' }`, `['words']`),
      );
      const scored = await capricious(
        'score',
        'tiny-eval',
        '--root',
        folder.path,
      );
      assert.equal(scored.exitCode, 0, scored.stderr);
      const lock = join(folder.path, 'capricious.lock.json');
      // As text: a failing deepEqual of two Buffers diffs them byte by byte,
      // which runs Node out of memory on a lock.
      const before = await readFile(lock, 'utf8');

      const result = await capricious(
        'diff',
        'words-vs-v1',
        '--at',
        'HEAD',
        '--root',
        folder.path,
      );

      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(
        result.lines.includes(`words against words@HEAD: ${verdict}`),
        result.stdout,
      );
      assert.equal(await readFile(lock, 'utf8'), before);
      assert.match(
        await readFile(
          join(folder.path, 'output/diffs/words-vs-v1/reports/words.html'),
          'utf8',
        ),
        /words@HEAD/,
      );
    }),
);

void test('a past run is scored with the judgments added after its commit', async () => {
  await using folder = await root();
  await commitRun(folder.path);
  // A judge grades a hole of q1, the third document that words ranks.
  await writeJudgments(
    folder.path,
    'output/judgments/tiny/test/judge/later.json',
    { q1: { d3: 3 } },
  );
  await git(folder.path, 'tag', 'v1');
  await declareComparison(
    folder.path,
    'words-vs-v1',
    comparison(`{ system: 'words', at: 'v1' }`, `['words']`),
  );

  const result = await capricious(
    'compare',
    'words-vs-v1',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  const [past, ...others] = await Array.fromAsync(
    glob('output/scores/tiny-eval/test/words@*.txt', { cwd: folder.path }),
  );
  if (past === undefined)
    throw new Error('score wrote no scores of the past version');
  assert.deepEqual(others, []);
  const nDcgOfQ1 = async (path: string) =>
    new TrecRes()
      .parse(await readFile(join(folder.path, path), 'utf8'))
      .scores.get('nDCG@10')
      ?.get('q1');
  const today = await nDcgOfQ1('output/scores/tiny-eval/test/words.txt');
  // d1, the one document of q1 that people graded, is first: 1 on their
  // grades alone.
  if (today === undefined)
    throw new Error('The scores of words hold no nDCG@10 of q1');
  assert.ok(today < 1, `${today}`);
  assert.equal(await nDcgOfQ1(past), today);
});

void test('a comparison with a tag stays up to date when the tag moves to a commit with the same run file, and is stale when it moves to another run file', async () => {
  await using folder = await root();
  await commitRun(folder.path);
  await git(folder.path, 'tag', 'v1');
  await declareComparison(
    folder.path,
    'words-vs-v1',
    comparison(`{ system: 'words', at: 'v1' }`, `['words']`),
  );
  const compare = () =>
    capricious('compare', 'words-vs-v1', '--root', folder.path);
  const first = await compare();
  assert.equal(first.exitCode, 0, first.stderr);

  await git(folder.path, 'commit', '--quiet', '--allow-empty', '-m', 'next');
  await git(folder.path, 'tag', '--force', 'v1');
  const moved = await compare();
  await commitRun(folder.path, d1LastForQ1);
  await git(folder.path, 'tag', '--force', 'v1');
  const changed = await compare();

  assert.equal(moved.exitCode, 0, moved.stderr);
  assert.ok(
    moved.lines.some((line) =>
      line.startsWith('compare:words-vs-v1: up to date'),
    ),
    moved.stdout,
  );
  assert.equal(changed.exitCode, 0, changed.stderr);
  assert.ok(
    changed.lines.includes('compare:words-vs-v1: done'),
    changed.stdout,
  );
});

// A run file of now that the TREC reader would refuse never reaches it: run's
// output changed, so the engine runs it again and the file is rewritten.
void test('a past run file that the TREC reader refuses fails its score in one line that names the revision, the path and the line', async () => {
  await using folder = await root();
  const path = join(folder.path, 'output/runs/tiny/test/words.txt');
  // A merge conflict committed in the run file.
  await commitRun(folder.path, (run) => `<<<<<<< HEAD\n${run}`);
  // The run of now is the run as words made it; only the committed one is bad.
  await writeFile(
    path,
    (await readFile(path, 'utf8')).replace(/^<<<<<<< HEAD\n/, ''),
  );
  await git(folder.path, 'tag', 'v1');
  await declareComparison(
    folder.path,
    'words-vs-v1',
    comparison(`{ system: 'words', at: 'v1' }`, `['words']`),
  );

  const result = await capricious(
    'compare',
    'words-vs-v1',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(
    result.stderr,
    new RegExp(
      `^${RegExp.escape('words: Unjudged@3 0.6667 > 0: the top holds pairs no one graded; run capricious judge tiny-eval')}\\ncapricious: The stage "score:tiny-eval@test:words@[0-9a-f]{12}" failed: v1:output/runs/tiny/test/words\\.txt: ${RegExp.escape('line 1: a line of a TREC run has 6 fields or more, query iteration document rank score name, not 2: "<<<<<<< HEAD"')}\\n$`,
    ),
  );
});

type Refusal = {
  readonly name: string;
  readonly baseline: string;
  readonly changes: string;
  readonly problem: string;
};

void test.each<Refusal>(
  [
    {
      name: 'a past version of a system the evaluation lacks',
      baseline: `{ system: 'other', at: 'v1' }`,
      changes: `['words']`,
      problem: 'design.baseline: other is not a system of the evaluation',
    },
    {
      name: 'a change that is the baseline by label',
      baseline: `{ system: 'words', at: 'v1' }`,
      changes: `[{ system: 'words', at: 'v1' }]`,
      problem:
        'design.changes: holds the baseline words@v1: a change is compared with the baseline',
    },
    {
      name: 'a label named twice',
      baseline: `'words'`,
      changes: `[{ system: 'words', at: 'v1' }, { system: 'words', at: 'v1' }]`,
      problem: 'design.changes: names words@v1 twice',
    },
    {
      name: 'a revision with a space',
      baseline: `{ system: 'words', at: 'HEAD ~1' }`,
      changes: `['words']`,
      problem: 'design.baseline.at: is a git revision: not empty, no space',
    },
  ],
  ({ name, baseline, changes, problem }) =>
    test(`a comparison with ${name} is refused`, async () => {
      await using folder = await root();
      await declareComparison(
        folder.path,
        'words-vs-past',
        comparison(baseline, changes),
      );

      const result = await capricious('list', '--root', folder.path);

      assert.equal(result.exitCode, 1, result.stdout);
      assert.ok(
        result.stderr.split('\n').includes(`- ${problem}`),
        result.stderr,
      );
    }),
);

// tiny-eval's judge, its prompt and its sampling the sources given, with
// Anthropic's batch API id and a fake batch API that writes each batch it
// starts into provider.log at the root and the temperature and seed of each
// request it starts into sampling.log, sends nothing, and answers the request
// of id i with the reply replies[i % replies.length] for 10 input tokens and
// 1 output token. @zukhruf/batch prices the results from genai-prices'
// bundled data, and the file fails any fetch in the bin's process, so no test
// reaches the network.
async function declareJudge(
  folder: string,
  model: string,
  {
    prompt,
    sampling,
    replies,
  }: {
    readonly prompt: string;
    readonly sampling: string;
    readonly replies: readonly {
      readonly rationale: string;
      readonly score: number;
    }[];
  },
): Promise<string> {
  const file = join(folder, 'src/judges/judge.ts');
  await writeFile(
    file,
    `import { appendFileSync } from 'node:fs';
import { Route, WaitForEnd } from '@zukhruf/batch';
import { RubricJudge, UmbrelaJudge } from '@capricious/assessor';

globalThis.fetch = async (url) => {
  throw new TypeError(\`this test reaches no network: \${url}\`);
};

const started = [];
const replies = ${JSON.stringify(replies)};

export default {
  prompt: ${prompt},
  sending: new WaitForEnd(new Route({ api: {
    specificationVersion: 'v4',
    provider: 'anthropic.batch',
    supportedUrls: {},
    async doStartBatch({ requests }) {
      appendFileSync(new URL('../../provider.log', import.meta.url), 'batch\\n');
      for (const { options } of requests)
        appendFileSync(
          new URL('../../sampling.log', import.meta.url),
          \`\${JSON.stringify({ temperature: options.temperature, seed: options.seed })}\\n\`,
        );
      started.push(...requests);
      return { batchId: 'fake-batch', status: 'completed', warnings: [] };
    },
    async doGetBatchStatus() {
      return { status: 'completed' };
    },
    async doGetBatchResults() {
      return ReadableStream.from(
        started.map(({ id }) => ({
          type: 'text',
          id,
          status: 'succeeded',
          result: {
            content: [{ type: 'text', text: JSON.stringify(replies[Number(id) % replies.length]) }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
            warnings: [],
          },
        })),
      );
    },
  }, model: ${JSON.stringify(model)} })),
  sampling: ${sampling},
};
`,
  );
  return file;
}

// UMBRELA's judge at a fixed sampling, which the fake answers 2 for each
// pair.
const umbrela = {
  prompt: 'new UmbrelaJudge()',
  sampling: "{ kind: 'fixed' }",
  replies: [{ rationale: 'The passage answers the query.', score: 2 }],
};

void test('judge refuses a model that genai-prices has no price for in one line that names the model and its provider, and asks the provider for no batch', async () => {
  await using folder = await root();
  await declareJudge(folder.path, 'fake-judge', umbrela);

  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    'capricious: The stage "judge:tiny@test/judge" failed: genai-prices has no price for the model fake-judge of anthropic\n',
  );
  await assert.rejects(readFile(join(folder.path, 'provider.log')), {
    code: 'ENOENT',
  });
});

void test('judge with a priced model asks the provider for its batch', async () => {
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);

  await capricious('judge', 'tiny-eval', '--root', folder.path);

  assert.equal(
    await readFile(join(folder.path, 'provider.log'), 'utf8'),
    'batch\n',
  );
});

void test('judge prints a line when its batch starts and when it ends, naming the route and its model', async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  const lines = result.stdout.split('\n');
  assert.ok(
    lines.includes(
      'batch fake-batch on route 1 (claude-haiku-5-5) started: 6 requests',
    ),
    result.stdout,
  );
  assert.ok(
    lines.includes(
      'batch fake-batch on route 1 (claude-haiku-5-5) ended completed',
    ),
    result.stdout,
  );
});

void test('a judge that fails over between two routes loads', async () => {
  // Arrange
  await using folder = await root();
  await writeFile(
    join(folder.path, 'src/judges/judge.ts'),
    `import { Failover, NoNewCompletedFor, Route } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';

const api = { provider: 'none', doStartBatch() {} };

export default {
  prompt: new UmbrelaJudge(),
  sending: new Failover(
    [new Route({ api, model: 'none' }), new Route({ api, model: 'other' })],
    new NoNewCompletedFor(60_000),
  ),
  sampling: { kind: 'fixed' },
};
`,
  );

  // Act
  const result = await capricious('list', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
});

// tiny-eval's judge on two routes: the start of the first fails with an
// APICallError of the message, with the status code, the body or the code of its
// cause when given, and the second answers each pair 2. Each start writes a line into
// provider.log at the root, and nothing reaches the network.
async function declareFailover(
  folder: string,
  failure: {
    readonly message: string;
    readonly statusCode?: number;
    readonly responseBody?: string;
    readonly code?: string;
  },
): Promise<void> {
  await writeFile(
    join(folder, 'src/judges/judge.ts'),
    `import { appendFileSync } from 'node:fs';
import { APICallError } from 'ai';
import { Failover, NoNewCompletedFor, Route } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';

globalThis.fetch = async (url) => {
  throw new TypeError(\`this test reaches no network: \${url}\`);
};

const log = (line) =>
  appendFileSync(new URL('../../provider.log', import.meta.url), \`\${line}\\n\`);
const started = [];
const reply = JSON.stringify({ rationale: 'The passage answers the query.', score: 2 });

const { message, statusCode, responseBody, code } = ${JSON.stringify(failure)};
const failing = {
  specificationVersion: 'v4',
  provider: 'anthropic.batch',
  supportedUrls: {},
  async doStartBatch() {
    log('failed');
    throw new APICallError({
      message,
      url: 'https://example.com/batches',
      requestBodyValues: {},
      statusCode,
      responseBody,
      cause: Object.assign(new Error(message), { code }),
    });
  },
  async doGetBatchStatus() {
    throw new Error('the failed start has no batch');
  },
  async doGetBatchResults() {
    throw new Error('the failed start has no batch');
  },
};

const answering = {
  specificationVersion: 'v4',
  provider: 'anthropic.batch',
  supportedUrls: {},
  async doStartBatch({ requests }) {
    log('batch');
    started.push(...requests);
    return { batchId: 'fake-batch', status: 'completed', warnings: [] };
  },
  async doGetBatchStatus() {
    return { status: 'completed' };
  },
  async doGetBatchResults() {
    return ReadableStream.from(
      started.map(({ id }) => ({
        type: 'text',
        id,
        status: 'succeeded',
        result: {
          content: [{ type: 'text', text: reply }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        },
      })),
    );
  },
};

export default {
  prompt: new UmbrelaJudge(),
  sending: new Failover(
    [
      new Route({ api: failing, model: 'claude-haiku-5-5' }),
      new Route({ api: answering, model: 'claude-haiku-5-5' }),
    ],
    new NoNewCompletedFor(60_000),
  ),
  sampling: { kind: 'fixed' },
};
`,
  );
}

void test.each<{
  readonly name: string;
  readonly failure: Parameters<typeof declareFailover>[1];
  readonly answer: string;
}>(
  [
    {
      name: 'a model with no endpoint',
      failure: {
        message: 'No endpoints found for claude-haiku-5-5',
        statusCode: 404,
      },
      answer:
        'The model call failed with HTTP 404: No endpoints found for claude-haiku-5-5',
    },
    {
      name: 'an overloaded provider, whose text has several lines',
      failure: { message: 'Overloaded\nrequest 7', statusCode: 529 },
      answer: 'The model call failed with HTTP 529: Overloaded request 7',
    },
    {
      name: 'a connection that was never made, which has no status code',
      failure: { message: 'Cannot connect to API', code: 'ECONNREFUSED' },
      answer: 'The model call got no answer: Cannot connect to API',
    },
  ],
  ({ name, failure, answer }) =>
    test(`judge prints a line when a route refuses to start its batch, and grades every pair on the next route: ${name}`, async () => {
      // Arrange
      await using folder = await root();
      await declareFailover(folder.path, failure);

      // Act
      const result = await capricious(
        'judge',
        'tiny-eval',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(
        result.lines.includes(
          `batch on route 1 (claude-haiku-5-5, anthropic.batch) refused: ${answer}; its pairs go to route 2`,
        ),
        result.stdout,
      );
      assert.equal(
        await readFile(join(folder.path, 'provider.log'), 'utf8'),
        'failed\nbatch\n',
      );
      const [path] = await Array.fromAsync(
        glob(join(folder.path, 'output/judgments/tiny/test/judge/*.json')),
      );
      if (path === undefined)
        throw new Error('The judge wrote no judgments file');
      const judgments = await new JudgmentsFile(path).read();
      assert.deepEqual(
        [...judgments.qrels.values()]
          .flatMap((documents) => [...documents.values()])
          .map(({ grade }) => grade),
        Array.from({ length: 6 }, () => 2),
      );
      assert.deepEqual(judgments.failed, []);
    }),
);

void test('judge prints a line when the outcome of a start is unknown, starts no batch on the next route, and fails in one line that names the refusal', async () => {
  // Arrange
  await using folder = await root();
  await declareFailover(folder.path, {
    message: 'Internal Server Error',
    statusCode: 500,
  });

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.ok(
    result.lines.includes(
      'batch on route 1 (claude-haiku-5-5, anthropic.batch): the outcome of its start is unknown: The model call failed with HTTP 500: Internal Server Error; the send stops, and no other route starts: run capricious plan for the way out',
    ),
    result.stdout,
  );
  assert.equal(
    result.stderr,
    'capricious: The stage "judge:tiny@test/judge" failed: The model call failed with HTTP 500: Internal Server Error; the provider may have started the batch: run capricious plan for the way out\n',
  );
  assert.equal(
    await readFile(join(folder.path, 'provider.log'), 'utf8'),
    'failed\n',
  );
});

// tiny-eval's judge on one route, whose provider runs the body, TypeScript
// source, when it is asked to start the batch. Nothing reaches the network.
async function declareStart(folder: string, body: string): Promise<void> {
  await writeFile(
    join(folder, 'src/judges/judge.ts'),
    `import { once } from 'node:events';
import { APICallError } from 'ai';
import { Route, WaitForEnd } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';

globalThis.fetch = async (url) => {
  throw new TypeError(\`this test reaches no network: \${url}\`);
};

export default {
  prompt: new UmbrelaJudge(),
  sending: new WaitForEnd(new Route({
    api: {
      specificationVersion: 'v4',
      provider: 'anthropic.batch',
      supportedUrls: {},
      async doStartBatch({ abortSignal }) {
        ${body}
      },
    },
    model: 'claude-haiku-5-5',
  })),
  sampling: { kind: 'fixed' },
};
`,
  );
}

void test('judge prints the stack of a bug that its provider throws at a start, and the error on stderr has no way out', async () => {
  // Arrange
  await using folder = await root();
  await declareStart(
    folder.path,
    "throw new TypeError('a bug of the provider');",
  );

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(result.stderr, /TypeError: a bug of the provider\n\s+at /);
  assert.doesNotMatch(result.stderr, /may have started/);
});

void test('judge prints only the refusal of its last route when it proves that no batch started', async () => {
  // Arrange
  await using folder = await root();
  await declareStart(
    folder.path,
    "throw new APICallError({ message: 'No endpoints found', url: 'https://example.com/batches', requestBodyValues: {}, statusCode: 404 });",
  );

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    'capricious: The stage "judge:tiny@test/judge" failed: The model call failed with HTTP 404: No endpoints found\n',
  );
});

void test('judge prints only the refusal that its own sending gives, the first one, when no route started a batch', async () => {
  // Arrange
  await using folder = await root();
  await writeFile(
    join(folder.path, 'src/judges/judge.ts'),
    `import { APICallError } from 'ai';
import { Route } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';

globalThis.fetch = async (url) => {
  throw new TypeError(\`this test reaches no network: \${url}\`);
};

const refusing = (message) =>
  new Route({
    api: {
      specificationVersion: 'v4',
      provider: 'anthropic.batch',
      supportedUrls: {},
      async doStartBatch() {
        throw new APICallError({
          message,
          url: 'https://example.com/batches',
          requestBodyValues: {},
          statusCode: 404,
        });
      },
    },
    model: 'claude-haiku-5-5',
  });

export default {
  prompt: new UmbrelaJudge(),
  sending: {
    routes: [refusing('No first endpoint'), refusing('No second endpoint')],
    stalled() {
      return false;
    },
    refused(last, earlier) {
      return [...earlier, last][0].error;
    },
  },
  sampling: { kind: 'fixed' },
};
`,
  );

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    'capricious: The stage "judge:tiny@test/judge" failed: The model call failed with HTTP 404: No first endpoint\n',
  );
});

void test.each(
  [
    {
      name: 'the provider stops at the abort',
      answer: 'throw abortSignal.reason;',
    },
    {
      name: 'the provider answers a 500 after the abort',
      answer:
        "throw new APICallError({ message: 'Internal Server Error', url: 'https://example.com/batches', requestBodyValues: {}, statusCode: 500 });",
    },
  ],
  ({ name, answer }) =>
    test(`SIGINT during a start ends judge by SIGINT, and stderr has no way out: ${name}`, async () => {
      // Arrange
      await using folder = await root();
      // The timer keeps the process alive until the abort, as a socket would.
      await declareStart(
        folder.path,
        `const waiting = setInterval(() => {}, 1000);
        const aborted = once(abortSignal, 'abort');
        console.log('asked');
        await aborted;
        clearInterval(waiting);
        ${answer}`,
      );
      const child = spawn(
        process.execPath,
        [cli, 'judge', 'tiny-eval', '--root', folder.path],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      const stderr = text(child.stderr);
      const closed = once(child, 'close');
      const asked: PromiseWithResolvers<void> = Promise.withResolvers();
      let stdout = '';
      child.stdout.on('data', (chunk) => {
        stdout += String(chunk);
        if (stdout.includes('asked')) asked.resolve();
      });
      await asked.promise;

      // Act
      child.kill('SIGINT');
      await closed;

      // Assert
      assert.deepEqual(
        { exitCode: child.exitCode, signalCode: child.signalCode },
        { exitCode: null, signalCode: 'SIGINT' },
        await stderr,
      );
      assert.doesNotMatch(await stderr, /may have started/);
    }),
);

void test.each<{
  readonly name: string;
  readonly failure: Parameters<typeof declareFailover>[1];
  readonly answer: string;
}>(
  [
    {
      name: 'a redirect of a proxy, whose words are left out',
      failure: {
        message: 'Found',
        statusCode: 302,
        responseBody: '<html>login</html>',
      },
      answer:
        'HTTP 302: AI_APICallError was thrown. Its message can hold a request or an answer, so it is left out.',
    },
    {
      name: 'a redirect with an empty body',
      failure: { message: 'Found', statusCode: 302, responseBody: '' },
      answer: 'HTTP 302: The model call got no answer: Found',
    },
    {
      name: 'a 200 that cannot be read',
      failure: {
        message: 'Invalid JSON response',
        statusCode: 200,
        responseBody: '<html>login</html>',
      },
      answer: 'HTTP 200: Invalid JSON response',
    },
  ],
  ({ name, failure, answer }) =>
    test(`judge names the status of a start whose outcome is unknown, when the message of its error does not: ${name}`, async () => {
      // Arrange
      await using folder = await root();
      await declareFailover(folder.path, failure);

      // Act
      const result = await capricious(
        'judge',
        'tiny-eval',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.ok(
        result.lines.includes(
          `batch on route 1 (claude-haiku-5-5, anthropic.batch): the outcome of its start is unknown: ${answer}; the send stops, and no other route starts: run capricious plan for the way out`,
        ),
        result.stdout,
      );
      assert.equal(
        await readFile(join(folder.path, 'provider.log'), 'utf8'),
        'failed\n',
      );
    }),
);

// tiny-eval's judge on one route with the counter, TypeScript source. Each
// fetch of the bin gives the answer, and nothing reaches the network.
async function declareCounter(
  folder: string,
  counter: string,
  answer: { readonly status: number; readonly body: string },
): Promise<void> {
  await writeFile(
    join(folder, 'src/judges/judge.ts'),
    `import { Route, WaitForEnd } from '@zukhruf/batch';
import { AnthropicTokenCounter } from '@zukhruf/batch/anthropic';
import { UmbrelaJudge } from '@capricious/assessor';

delete process.env.ANTHROPIC_API_KEY;
const { status, body } = ${JSON.stringify(answer)};
globalThis.fetch = async () => new Response(body, { status });

export default {
  prompt: new UmbrelaJudge(),
  sending: new WaitForEnd(new Route({
    api: { provider: 'anthropic.batch', doStartBatch() {} },
    model: 'claude-haiku-5-5',
    counter: ${counter},
  })),
  sampling: { kind: 'fixed' },
};
`,
  );
}

const keyedCounter = "new AnthropicTokenCounter({ apiKey: 'fake' })";

void test.each(
  [
    {
      name: 'the provider refuses the request',
      counter: keyedCounter,
      status: 400,
      body: '{"type":"error","error":{"type":"x","message":"bad request"}}',
      reason: 'The model call failed with HTTP 400: count_tokens: bad request',
    },
    {
      name: 'the provider refuses the key',
      counter: keyedCounter,
      status: 401,
      body: '{"type":"error","error":{"type":"x","message":"invalid x-api-key"}}',
      reason:
        'The model call failed with HTTP 401: count_tokens: invalid x-api-key',
    },
    {
      name: 'there is no key',
      counter: 'new AnthropicTokenCounter()',
      status: 200,
      body: '{"input_tokens":1}',
      reason:
        "Anthropic API key is missing. Pass it using the 'apiKey' parameter or the ANTHROPIC_API_KEY environment variable.",
    },
    {
      name: 'the program that gives the counter its key is not installed',
      counter: `{
      async count() {
        const { Command } = await import('@zukhruf/process');
        await new Command('no-such-key-helper', [], {
          env: { PATH: '/usr/bin' },
          clock: globalThis,
        }).run();
      },
    }`,
      status: 200,
      body: '{"input_tokens":1}',
      reason:
        'no-such-key-helper could not start: no-such-key-helper is not on the PATH. Install it, or add its folder to the PATH.',
    },
    {
      name: 'the count cannot be read',
      counter: keyedCounter,
      status: 200,
      body: '{"tokens":"many"}',
      reason: 'Invalid JSON response',
    },
  ],
  ({ name, counter, status, body, reason }) =>
    test(`plan names why it could not count the pairs of a judge, and plans every other stage: ${name}`, async () => {
      // Arrange
      await using folder = await root();
      await declareCounter(folder.path, counter, { status, body });
      const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
      assert.equal(ran.exitCode, 0, ran.stderr);

      // Act
      const result = await capricious('plan', '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 0, result.stderr);
      const estimates = result.lines
        .filter((each) => /^judge(?:-check)?:/.test(each))
        .map((each) => each.slice(each.lastIndexOf('; ')));
      assert.deepEqual(estimates, [
        `; 6 pairs, not counted: ${reason}`,
        `; 3 pairs, not counted: ${reason}`,
      ]);
      assert.ok(
        result.lines.some((each) => each.startsWith('score:tiny-eval@test: ')),
        result.stdout,
      );
    }),
);

void test.each(
  [
    {
      name: 'whole on one line when a person can fix it',
      counter: `{
      async count() {
        const { Command } = await import('@zukhruf/process');
        const options = { env: { PATH: '/usr/bin' }, clock: globalThis };
        await Promise.any(
          ['no-helper-a', 'no-helper-b'].map((helper) =>
            new Command(helper, [], options).run(),
          ),
        );
      },
    }`,
      reason:
        'All promises were rejected; no-helper-a could not start: no-helper-a is not on the PATH. Install it, or add its folder to the PATH.; no-helper-b could not start: no-helper-b is not on the PATH. Install it, or add its folder to the PATH.',
    },
    {
      name: 'cut at 200 characters when it is an error of the AI SDK',
      counter: `{
      async count() {
        const { UnsupportedFunctionalityError } = await import('ai');
        throw new UnsupportedFunctionalityError({
          functionality: 'a count',
          message: 'w'.repeat(201),
        });
      },
    }`,
      reason: `${'w'.repeat(199)}…`,
    },
  ],
  ({ name, counter, reason }) =>
    test(`plan prints the reason why it could not count the pairs of a judge ${name}`, async () => {
      // Arrange
      await using folder = await root();
      await declareCounter(folder.path, counter, { status: 200, body: '{}' });
      const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
      assert.equal(ran.exitCode, 0, ran.stderr);

      // Act
      const result = await capricious('plan', '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 0, result.stderr);
      const line = result.lines.find((each) =>
        each.startsWith('judge:tiny@test/judge: hold (manual): '),
      );
      assert.ok(
        line?.endsWith(`; 6 pairs, not counted: ${reason}`),
        result.stdout,
      );
    }),
);

void test('plan fails with the stack of a bug in the counter of a judge', async () => {
  // Arrange
  await using folder = await root();
  const counter =
    "{ count() { throw new TypeError('a bug of the counter'); } }";
  await declareCounter(folder.path, counter, { status: 200, body: '{}' });
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.exitCode, 0, ran.stderr);

  // Act
  const result = await capricious('plan', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(result.stderr, /^TypeError: a bug of the counter\n\s+at /);
});

// Writes at file, under the root, the record of a start that no batch was
// recorded for, as @zukhruf/batch leaves it when the process ends while it
// asks the provider. Gives the error that refuses it.
async function writeUnknownStart(
  root: string,
  file: string,
): Promise<UnknownStartError> {
  const path = join(root, file);
  const start = {
    provider: 'anthropic.batch',
    model: 'claude-haiku-5-5',
    startedAt: '2026-12-24T10:00:00.000Z',
  };
  const ids = ['0', '1'];
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({
      attempts: [{ route: 0, ...start, ids, sha256: 'none' }],
    }),
  );
  return new UnknownStartError({ path, ...start, requests: ids.length });
}

// Each command that sends a batch, the file that holds its start and the pairs
// it would send.
const senders = [
  {
    command: 'judge',
    pending: 'output/.journal/tiny/test/judgments/judge.batch.json',
    pairs: 6,
  },
  {
    command: 'judge-check',
    pending: 'output/.journal/tiny/test/judge-checks/judge.batch.json',
    pairs: 3,
  },
] as const;

void test.each(senders, ({ command, pending }) =>
  test(`${command} refuses a start whose outcome is unknown in one line that holds the whole way out, and asks the provider for no batch`, async () => {
    // Arrange
    await using folder = await root();
    await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);
    const refusal = await writeUnknownStart(folder.path, pending);

    // Act
    const result = await capricious(
      command,
      'tiny-eval',
      '--root',
      folder.path,
    );

    // Assert
    assert.equal(result.exitCode, 1, result.stdout);
    assert.equal(
      result.stderr,
      `capricious: The stage "${command}:tiny@test/judge" failed: ${refusal.message}\n`,
    );
    await assert.rejects(readFile(join(folder.path, 'provider.log')), {
      code: 'ENOENT',
    });
  }),
);

void test.each(senders, ({ command, pending, pairs }) =>
  test(`plan names a start of ${command} whose outcome is unknown with the whole way out, and plans every other stage`, async () => {
    // Arrange
    await using folder = await root();
    await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);
    const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
    assert.equal(ran.exitCode, 0, ran.stderr);
    const refusal = await writeUnknownStart(folder.path, pending);

    // Act
    const result = await capricious('plan', '--root', folder.path);

    // Assert
    assert.equal(result.exitCode, 0, result.stderr);
    const line = result.lines.find((each) =>
      each.startsWith(`${command}:tiny@test/judge: hold (manual): `),
    );
    assert.ok(
      line?.endsWith(`; ${pairs} pairs, not counted: ${refusal.message}`),
      result.stdout,
    );
    assert.ok(
      result.lines.some((each) => each.startsWith('score:tiny-eval@test: ')),
      result.stdout,
    );
    await assert.rejects(readFile(join(folder.path, 'provider.log')), {
      code: 'ENOENT',
    });
  }),
);

// The removal policy that the lock records for each of its stages.
async function lockedPolicies(root: string): Promise<Record<string, string>> {
  const stages = await lockedStages(root);
  return Object.fromEntries(
    Object.entries(stages).map(([stage, { removalPolicy }]) => [
      stage,
      removalPolicy,
    ]),
  );
}

void test('the lock retains the runs, the judgments and the judge checks of a root, and lets a prune delete what is free to make again', async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);
  await commitRun(folder.path);
  await git(folder.path, 'tag', 'v1');
  const run = await git(
    folder.path,
    'rev-parse',
    'v1:output/runs/tiny/test/words.txt',
  );
  await declareComparison(
    folder.path,
    'words-vs-v1',
    comparison(`{ system: 'words', at: 'v1' }`, `['words']`),
  );

  // Act
  const judged = await capricious('judge', 'tiny-eval', '--root', folder.path);
  const checked = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );
  const reported = await capricious(
    'report',
    'words-vs-v1',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(judged.exitCode, 0, judged.stderr);
  assert.equal(checked.exitCode, 0, checked.stderr);
  assert.equal(reported.exitCode, 0, reported.stderr);
  assert.deepEqual(await lockedPolicies(folder.path), {
    'run:tiny@test/words': 'retain',
    'judge:tiny@test/judge': 'retain',
    'judge-check:tiny@test/judge': 'retain',
    'agreement:tiny@test/judge': 'delete',
    'score:tiny-eval@test': 'delete',
    [`score:tiny-eval@test:words@${run.slice(0, 12)}`]: 'delete',
    'compare:words-vs-v1': 'delete',
    'report:words-vs-v1': 'delete',
  });
});

void test('the lock retains the record of a confirmed split', async () => {
  // Arrange
  await using folder = await root();
  await declareDecision(folder.path, confirmSource('reverse', 'words'));

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  const policies = await lockedPolicies(folder.path);
  assert.equal(policies['confirm:pick@test'], 'retain');
});

void test.each<{
  readonly name: string;
  readonly command: 'judge' | 'judge-check';
  // How the batch API ends the batch, and what it gives for each request, none
  // when it gives no result.
  readonly status: Awaited<ReturnType<BatchApi['doGetBatchStatus']>>;
  readonly items: readonly (
    | { readonly status: 'expired' }
    | {
        readonly status: 'failed';
        readonly error: { readonly message: string };
      }
  )[];
  readonly ended: string;
  readonly reasons: readonly string[];
}>(
  [
    {
      name: 'a failed batch',
      command: 'judge',
      status: { status: 'failed', error: { message: 'HTTP 401: /jobs/1' } },
      items: [],
      ended: 'failed: HTTP 401: /jobs/1',
      reasons: [
        '  1 failed: Batch fake-batch ended as failed with no result for request 0: HTTP 401: /jobs/1',
        '  1 failed: Batch fake-batch ended as failed with no result for request 1: HTTP 401: /jobs/1',
        '  1 failed: Batch fake-batch ended as failed with no result for request 2: HTTP 401: /jobs/1',
        '  1 failed: Batch fake-batch ended as failed with no result for request 3: HTTP 401: /jobs/1',
        '  1 failed: Batch fake-batch ended as failed with no result for request 4: HTTP 401: /jobs/1',
        '  and 1 more reason',
      ],
    },
    {
      name: 'an expired batch, which gives no error',
      command: 'judge-check',
      status: { status: 'failed', rawStatus: 'expired' },
      items: [],
      ended: 'expired',
      reasons: [
        '  1 failed: Batch fake-batch ended as failed (expired) with no result for request 0',
        '  1 failed: Batch fake-batch ended as failed (expired) with no result for request 1',
        '  1 failed: Batch fake-batch ended as failed (expired) with no result for request 2',
      ],
    },
    {
      name: 'a completed batch whose requests all expired',
      command: 'judge',
      status: {
        status: 'completed',
        rawStatus: 'ended',
        requestCounts: { total: 6, pending: 0, completed: 0, failed: 6 },
      },
      items: Array.from({ length: 6 }, () => ({ status: 'expired' })),
      ended: 'completed (0 of 6 completed, 6 failed)',
      reasons: ['  6 failed: expired'],
    },
    {
      name: 'two reasons, the most frequent first',
      command: 'judge',
      status: { status: 'completed' },
      items: [
        'overloaded',
        ...Array.from({ length: 5 }, () => 'no credit'),
      ].map((message) => ({ status: 'failed', error: { message } })),
      ended: 'completed',
      reasons: ['  5 failed: no credit', '  1 failed: overloaded'],
    },
    {
      name: 'texts of several lines, with escape codes, and longer than a line',
      command: 'judge',
      status: {
        status: 'failed',
        error: {
          message: '\u{1b}[31mout of\tcredit\u{1b}[0m\u{7}\r\nrequest 7',
        },
      },
      items: Array.from({ length: 6 }, () => ({
        status: 'failed',
        error: { message: `not JSON: ${'😀'.repeat(300)}\n"score": 2` },
      })),
      ended: 'failed: out of credit …',
      reasons: [`  6 failed: not JSON: ${'😀'.repeat(189)}…`],
    },
  ],
  ({ name, command, status, items, ended, reasons }) =>
    test(`${command} prints why its pairs have no grade: ${name}`, async () => {
      // Arrange
      await using folder = await root();
      await writeFile(
        join(folder.path, 'src/judges/judge.ts'),
        `import { Route, WaitForEnd } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';

globalThis.fetch = async (url) => {
  throw new TypeError(\`this test reaches no network: \${url}\`);
};

const started = [];
const items = ${JSON.stringify(items)};

const api = {
  specificationVersion: 'v4',
  provider: 'anthropic.batch',
  supportedUrls: {},
  async doStartBatch({ requests }) {
    started.push(...requests);
    return { batchId: 'fake-batch', status: 'pending', warnings: [] };
  },
  async doGetBatchStatus() {
    return ${JSON.stringify(status)};
  },
  async doGetBatchResults() {
    return ReadableStream.from(
      items.map((item, at) => ({ type: 'text', id: started[at].id, ...item })),
    );
  },
};

export default {
  prompt: new UmbrelaJudge(),
  sending: new WaitForEnd(new Route({ api, model: 'claude-haiku-5-5' })),
  sampling: { kind: 'fixed' },
};
`,
      );

      // Act
      const result = await capricious(
        command,
        'tiny-eval',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.ok(
        result.lines.includes(
          `batch fake-batch on route 1 (claude-haiku-5-5) ended ${ended}`,
        ),
        result.stdout,
      );
      const grades = result.lines.findIndex((line) =>
        line.startsWith('grades: '),
      );
      const graded = result.lines.findIndex((line) =>
        line.startsWith('graded 1 or more: '),
      );
      assert.deepEqual(result.lines.slice(grades + 1, graded), reasons);
    }),
);

void test('a judge whose sending has no refused method is refused at judge.sending', async () => {
  // Arrange
  await using folder = await root();
  await writeFile(
    join(folder.path, 'src/judges/judge.ts'),
    `import { Route } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';

export default {
  prompt: new UmbrelaJudge(),
  sending: {
    routes: [new Route({ api: { provider: 'none', doStartBatch() {} }, model: 'none' })],
    stalled() {
      return false;
    },
  },
  sampling: { kind: 'fixed' },
};
`,
  );

  // Act
  const result = await capricious('list', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.ok(
    result.stderr
      .split('\n')
      .includes(
        '- judge.sending: is not a sending of @zukhruf/batch, such as new WaitForEnd(route) or new Failover([route, route], new NoNewCompletedFor(ms)): it has no refused method',
      ),
    result.stderr,
  );
});

void test('a judge whose sending is not a sending of @zukhruf/batch, or whose route has no batch API, is refused at judge.sending', async () => {
  // Arrange
  await using folder = await root();
  await writeFile(
    join(folder.path, 'src/judges/judge.ts'),
    `import { Route, WaitForEnd } from '@zukhruf/batch';
import { UmbrelaJudge } from '@capricious/assessor';

export default {
  prompt: new UmbrelaJudge(),
  sending: new WaitForEnd(new Route({ api: { provider: 'none' }, model: 'none' })),
  sampling: { kind: 'fixed' },
};
`,
  );
  await writeFile(
    join(folder.path, 'src/judges/other.ts'),
    `import { UmbrelaJudge } from '@capricious/assessor';

export default {
  prompt: new UmbrelaJudge(),
  sending: { provider: 'none', model: 'none' },
  sampling: { kind: 'fixed' },
};
`,
  );
  const evaluation = files['src/evaluations/tiny-eval.ts'];
  if (evaluation === undefined)
    throw new Error('The files hold no src/evaluations/tiny-eval.ts');
  await writeFile(
    join(folder.path, 'src/evaluations/other-eval.ts'),
    evaluation.replace(
      "import judge from '../judges/judge.ts';",
      "import judge from '../judges/other.ts';",
    ),
  );

  // Act
  const result = await capricious('list', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  const lines = result.stderr.split('\n');
  assert.ok(
    lines.includes(
      '- judge.sending.routes.0.api: is not a batch API, such as anthropic.experimental_batch(): it has no doStartBatch method',
    ),
    result.stderr,
  );
  assert.ok(
    lines.includes(
      '- judge.sending: is not a sending of @zukhruf/batch, such as new WaitForEnd(route) or new Failover([route, route], new NoNewCompletedFor(ms)): it has no routes object and no stalled method and no refused method',
    ),
    result.stderr,
  );
});

void test('judge sends the temperature and the seed that its judge declares with each request', async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', {
    ...umbrela,
    sampling: "{ kind: 'temperature', temperature: 0, seed: 7 }",
  });

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  // People graded one document of each query: six holes.
  assert.deepEqual(
    (await readFile(join(folder.path, 'sampling.log'), 'utf8')).split('\n'),
    [...Array.from({ length: 6 }, () => '{"temperature":0,"seed":7}'), ''],
  );
});

void test('judge of a judge whose sampling is fixed sends no temperature and no seed', async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(
    (await readFile(join(folder.path, 'sampling.log'), 'utf8')).split('\n'),
    [...Array.from({ length: 6 }, () => '{}'), ''],
  );
});

void test("judge keeps each grade's rationale, trimmed, and fails a reply whose rationale is blank", async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', {
    ...umbrela,
    replies: [
      { rationale: '  The passage names the dose.\n', score: 2 },
      { rationale: ' \n ', score: 3 },
    ],
  });

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  const [path] = await Array.fromAsync(
    glob(join(folder.path, 'output/judgments/tiny/test/judge/*.json')),
  );
  if (path === undefined) throw new Error('The judge wrote no judgments file');
  const judgments = await new JudgmentsFile(path).read();
  assert.deepEqual(
    [...judgments.qrels.values()]
      .flatMap((documents) => [...documents.values()])
      .map(({ grade, rationale }) => ({ grade, rationale })),
    Array.from({ length: 3 }, () => ({
      grade: 2,
      rationale: 'The passage names the dose.',
    })),
  );
  assert.deepEqual(
    judgments.failed.map(({ reason }) => reason),
    Array.from({ length: 3 }, () => 'the reply gives no rationale'),
  );
});

void test('judge after one passage of the collection changed grades only the pairs of that passage, and keeps every other grade', async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);
  const first = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(first.exitCode, 0, first.stderr);
  const corpus = join(folder.path, 'data/corpus.jsonl');
  await writeFile(
    corpus,
    (await readFile(corpus, 'utf8')).replace('cherry tart', 'cherry pie'),
  );

  // Act
  const second = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(second.exitCode, 0, second.stderr);
  // People graded one document of each query; d3 is a hole of q1 and of q2.
  assert.ok(
    second.lines.includes('9 pairs: 7 judged, 2 to grade'),
    second.stdout,
  );
  assert.match(
    second.stderr,
    /: judged pairs that are holes again: 2, as the query, the passage, or the judge's model, sampling, settings, prompt or grades changed since they were graded; the first is query q1 and document d3; capricious judge tiny-eval grades them\n/,
  );
  const filled = await capricious('qrels', 'tiny-eval', '--root', folder.path);
  assert.equal(filled.exitCode, 0, filled.stderr);
  assert.deepEqual(JSON.parse(filled.stdout), {
    q1: { d1: 2, d2: 2, d3: 2 },
    q2: { d1: 2, d2: 2, d3: 2 },
    q3: { d1: 2, d2: 2, d3: 1 },
  });
});

void test('judge after the model of the judge changed grades every judged pair again', async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);
  const first = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(first.exitCode, 0, first.stderr);
  await declareJudge(folder.path, 'claude-sonnet-5', umbrela);

  // Act
  const second = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(second.exitCode, 0, second.stderr);
  // People graded one document of each query, and no judge grade holds.
  assert.ok(
    second.lines.includes('9 pairs: 3 judged, 6 to grade'),
    second.stdout,
  );
  assert.match(
    second.stderr,
    /: judged pairs that are holes again: 6, as the query, the passage, or the judge's model, sampling, settings, prompt or grades changed since they were graded; the first is query q1 and document d\d; capricious judge tiny-eval grades them\n/,
  );
});

void test('judge-check grades the pairs that people graded, then writes the agreement of the judge with them and prints it', async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);

  // Act
  const result = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    result.lines.includes('agreement:tiny@test/judge: done'),
    result.stdout,
  );
  // People graded d1 2, d2 2 and d3 1, and the fake judge answers 2 for each:
  // against a judge of one grade, kappa and alpha are 0.
  assert.ok(
    result.lines.includes(
      '3 pairs: quadratic kappa 0.0000, ordinal alpha 0.0000; kappa at relevance level 2 0.0000',
    ),
    result.stdout,
  );
  const agreement = z
    .object({ kind: z.literal('graded'), pairs: z.number() })
    .parse(
      JSON.parse(
        await readFile(
          join(folder.path, 'output/agreements/tiny/test/judge.json'),
          'utf8',
        ),
      ),
    );
  assert.equal(agreement.pairs, 3);
});

void test('plan --check after the judge, its check and the score ran, with every stage up to date, exits 0 and names no manual stage', async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);
  const judged = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(judged.exitCode, 0, judged.stderr);
  const checked = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );
  assert.equal(checked.exitCode, 0, checked.stderr);
  const scored = await capricious('score', 'tiny-eval', '--root', folder.path);
  assert.equal(scored.exitCode, 0, scored.stderr);

  // Act
  const result = await capricious('plan', '--check', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(result.lines, [
    'run:tiny@test/words: skip (automatic): up to date',
    'judge:tiny@test/judge: hold (manual): up to date',
    'judge-check:tiny@test/judge: hold (manual): up to date',
    'agreement:tiny@test/judge: skip (automatic): up to date',
    'score:tiny-eval@test: skip (automatic): up to date',
    '',
  ]);
});

void test('the repro of the root that plan --check names after a change of the collection file brings the judge and its check, which would send no request, up to date, sends nothing and writes no grade, and plan --check then exits 0 with every stage up to date', async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);
  const judged = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(judged.exitCode, 0, judged.stderr);
  const checked = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );
  assert.equal(checked.exitCode, 0, checked.stderr);
  const scored = await capricious('score', 'tiny-eval', '--root', folder.path);
  assert.equal(scored.exitCode, 0, scored.stderr);
  const judgments = join(folder.path, 'output/judgments/tiny/test/judge');
  const checks = join(folder.path, 'output/judge-checks/tiny/test/judge');
  const graded = [await readdir(judgments), await readdir(checks)];
  await appendFile(join(folder.path, 'src/collections/tiny.ts'), '// edited\n');
  const planned = await capricious(
    'plan',
    '--check',
    '--json',
    '--root',
    folder.path,
  );
  assert.equal(planned.exitCode, 1, planned.stdout);
  const { check } = z
    .object({
      check: z.object({
        manual: z.array(z.string()),
      }),
    })
    .parse(JSON.parse(planned.stdout));
  assert.deepEqual(check.manual, [
    'judge:tiny@test/judge',
    'judge-check:tiny@test/judge',
  ]);

  // Act
  const refreshed = await capricious('repro', '--root', folder.path);
  assert.equal(refreshed.exitCode, 0, refreshed.stderr);

  // Assert
  const result = await capricious('plan', '--check', '--root', folder.path);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.lines, [
    'run:tiny@test/words: skip (automatic): up to date',
    'judge:tiny@test/judge: hold (manual): up to date',
    'judge-check:tiny@test/judge: hold (manual): up to date',
    'agreement:tiny@test/judge: skip (automatic): up to date',
    'score:tiny-eval@test: skip (automatic): up to date',
    '',
  ]);
  // One batch of the judge and one of its check, both before the change.
  assert.equal(
    await readFile(join(folder.path, 'provider.log'), 'utf8'),
    'batch\nbatch\n',
  );
  assert.deepEqual([await readdir(judgments), await readdir(checks)], graded);
});

void test.each<{
  readonly stage: string;
  readonly command: string;
  readonly requests: number;
}>(
  [
    // People graded one document of each query: six holes.
    { stage: 'judge:tiny@test/judge', command: 'judge', requests: 6 },
    // No check holds any of the three pairs that people graded.
    {
      stage: 'judge-check:tiny@test/judge',
      command: 'judge-check',
      requests: 3,
    },
  ],
  ({ stage, command, requests }) =>
    test(`repro of ${stage} with its runs up to date and ${requests} requests to send is refused in one line that names the stage, the count and the command that sends, and sends none`, async () => {
      // Arrange
      await using folder = await root();
      await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);
      const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
      assert.equal(ran.exitCode, 0, ran.stderr);

      // Act
      const result = await capricious('repro', stage, '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(result.stdout, '');
      assert.equal(
        result.stderr,
        `capricious: ${stage} would send ${requests} requests, which repro never does; run capricious ${command} tiny-eval\n`,
      );
      await assert.rejects(readFile(join(folder.path, 'provider.log')), {
        code: 'ENOENT',
      });
    }),
);

void test('repro of a score whose judge would send requests scores with the judge held stale, and sends none', async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);

  // Act
  const result = await capricious(
    'repro',
    'score:tiny-eval@test',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.lines.at(-2), 'score:tiny-eval@test: done');
  await assert.rejects(readFile(join(folder.path, 'provider.log')), {
    code: 'ENOENT',
  });
  const stages = await lockedStages(folder.path);
  assert.ok(!('judge:tiny@test/judge' in stages), Object.keys(stages).join());
});

void test("repro of a score whose judge another evaluation shares runs that evaluation's system, which never ran, before it counts the judge's requests, and sends none", async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);
  const evaluation = files['src/evaluations/tiny-eval.ts'];
  if (evaluation === undefined)
    throw new Error('The files hold no src/evaluations/tiny-eval.ts');
  await writeFile(
    join(folder.path, 'src/evaluations/other-eval.ts'),
    evaluation.replace('systems: { words }', 'systems: { other: words }'),
  );

  // Act
  const result = await capricious(
    'repro',
    'score:tiny-eval@test',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.lines.includes('run:tiny@test/other: done'), result.stdout);
  assert.ok(result.lines.includes('score:tiny-eval@test: done'), result.stdout);
  await assert.rejects(readFile(join(folder.path, 'provider.log')), {
    code: 'ENOENT',
  });
});

void test('repro of the agreement after people graded one more pair holds the stale judge check, which would send it, runs no system and sends nothing', async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);
  const checked = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );
  assert.equal(checked.exitCode, 0, checked.stderr);
  await writeFile(
    join(folder.path, 'data/qrels.json'),
    '{"q1":{"d1":2,"d2":0},"q2":{"d2":2},"q3":{"d3":1}}\n',
  );

  // Act
  const result = await capricious(
    'repro',
    'agreement:tiny@test/judge',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    result.lines.includes('agreement:tiny@test/judge: done'),
    result.stdout,
  );
  assert.doesNotMatch(result.stdout, /^(run|judge-check):/m);
  // The one batch of the check before the change.
  assert.equal(
    await readFile(join(folder.path, 'provider.log'), 'utf8'),
    'batch\n',
  );
});

const fakeBatches = fileURLToPath(
  new URL('./testing/fake-batches.ts', import.meta.url),
);

// tiny-eval's judge with a route for each of models, all on a FakeBatches
// whose batches are in provider/ at the root.
async function declareBatches(
  folder: string,
  {
    prompt,
    models,
    ...provider
  }: Omit<FakeBatchesOptions, 'folder'> & {
    readonly prompt: string;
    readonly models: readonly [string, ...string[]];
  },
): Promise<void> {
  const options: FakeBatchesOptions = {
    folder: join(folder, 'provider'),
    ...provider,
  };
  // A failover waits 30 s on globalThis before it reads the batch of its next
  // route.
  const timers =
    models.length === 1
      ? ''
      : `const { setTimeout } = globalThis;
globalThis.setTimeout = (run, ms, ...args) => setTimeout(run, 0, ...args);
`;
  await copyFile(fakeBatches, join(folder, 'fake-batches.ts'));
  await writeFile(
    join(folder, 'src/judges/judge.ts'),
    `import { Failover, NoNewCompletedFor, Route, WaitForEnd } from '@zukhruf/batch';
import { RubricJudge, UmbrelaJudge } from '@capricious/assessor';
import { FakeBatches } from '../../fake-batches.ts';

globalThis.fetch = async (url) => {
  throw new TypeError(\`this test reaches no network: \${url}\`);
};
${timers}
const api = new FakeBatches(${JSON.stringify(options)});
const [route, ...others] = ${JSON.stringify(models)}.map((model) => new Route({ api, model }));

export default {
  prompt: ${prompt},
  sending: others.length === 0 ? new WaitForEnd(route) : new Failover([route, ...others], new NoNewCompletedFor(60_000)),
  sampling: { kind: 'fixed' },
};
`,
  );
}

const oneRoute = {
  prompt: 'new UmbrelaJudge()',
  models: ['claude-haiku-5-5'],
} as const;

// The files of tiny's judging, under the root.
const judging = {
  judgments: 'output/judgments/tiny/test/judge',
  record: 'output/.journal/tiny/test/judgments/judge.batch.json',
  journal: 'output/.journal/tiny/test/judgments/judge.jsonl',
};

// How many batches the provider was asked to start.
async function startedBatches(folder: string): Promise<number> {
  return (await readdir(join(folder, 'provider'))).length;
}

// The judgments of each file of a judge's folder. The record of a batch is no
// judgments file, so one that is left there fails the read.
async function readJudgings(
  root: string,
  folder: string,
): Promise<Judgments<number>[]> {
  const paths = await Array.fromAsync(glob(join(root, folder, '*.json')));
  return Promise.all(paths.map((path) => new JudgmentsFile(path).read()));
}

// Every grade of a judgments, as "<query> <document> <grade>".
function gradedPairs({ qrels }: Judgments<number>): string[] {
  return qrels
    .entries()
    .flatMap(([query, documents]) =>
      documents
        .entries()
        .map(([document, { grade }]) => `${query} ${document} ${grade}`),
    )
    .toArray()
    .toSorted();
}

// People graded one document of each query: the other six pairs are holes.
const sixHoles = ['q1 d2', 'q1 d3', 'q2 d1', 'q2 d3', 'q3 d1', 'q3 d2'];

void test.each<{
  readonly command: string;
  readonly judgments: string;
  readonly journal: string;
  readonly pairs: readonly string[];
}>(
  [
    {
      command: 'judge',
      judgments: judging.judgments,
      journal: judging.journal,
      pairs: sixHoles,
    },
    {
      command: 'judge-check',
      judgments: 'output/judge-checks/tiny/test/judge',
      journal: 'output/.journal/tiny/test/judge-checks/judge.jsonl',
      pairs: ['q1 d1', 'q2 d2', 'q3 d3'],
    },
  ],
  ({ command, judgments, journal, pairs }) =>
    test(`${command} after a kill in the middle of its results starts no batch, says how many requests had an answer, and writes one file that holds each pair once`, async () => {
      // Arrange
      await using folder = await root();
      await declareBatches(folder.path, {
        ...oneRoute,
        batches: [[2]],
        killedAfter: 2,
      });
      const killed = await capricious(
        command,
        'tiny-eval',
        '--root',
        folder.path,
      );
      assert.equal(killed.signal, 'SIGKILL', killed.stderr);
      await declareBatches(folder.path, { ...oneRoute, batches: [[2]] });

      // Act
      const result = await capricious(
        command,
        'tiny-eval',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(await startedBatches(folder.path), 1);
      assert.ok(
        result.lines.includes(
          `judge: resumed with 2 of ${pairs.length} requests answered`,
        ),
        result.stdout,
      );
      const [file, ...more] = await readJudgings(folder.path, judgments);
      if (file === undefined) throw new Error('The judging wrote no file');
      assert.deepEqual(more, []);
      assert.deepEqual(
        gradedPairs(file),
        pairs.map((pair) => `${pair} 2`),
      );
      // The replies that the file counts, so a reply that is there twice too.
      assert.equal(file.usage.calls, pairs.length);
      await assert.rejects(readFile(join(folder.path, journal)), {
        code: 'ENOENT',
      });
    }),
);

void test.each<{
  readonly name: string;
  // The record goes after the last reply is in the journal. No event of the
  // provider falls between that and the file, so the test takes it away.
  readonly recordGone: boolean;
}>(
  [
    { name: 'while the batch is still recorded', recordGone: false },
    { name: 'after the record of the batch is gone', recordGone: true },
  ],
  ({ name, recordGone }) =>
    test(`judge after a kill past its last result, ${name}, starts no batch, writes one file of every pair, and leaves no journal and no record of the batch`, async () => {
      // Arrange
      await using folder = await root();
      await declareBatches(folder.path, {
        ...oneRoute,
        batches: [[2]],
        killedAfter: 6,
      });
      const killed = await capricious(
        'judge',
        'tiny-eval',
        '--root',
        folder.path,
      );
      assert.equal(killed.signal, 'SIGKILL', killed.stderr);
      const record = join(folder.path, judging.record);
      if (recordGone) await rm(record);
      else await readFile(record);
      await declareBatches(folder.path, { ...oneRoute, batches: [[2]] });

      // Act
      const result = await capricious(
        'judge',
        'tiny-eval',
        '--root',
        folder.path,
      );

      // Assert
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(await startedBatches(folder.path), 1);
      assert.ok(
        result.lines.includes('judge: resumed with 6 of 6 requests answered'),
        result.stdout,
      );
      const [file, ...more] = await readJudgings(
        folder.path,
        judging.judgments,
      );
      if (file === undefined) throw new Error('The judging wrote no file');
      assert.deepEqual(more, []);
      assert.deepEqual(
        gradedPairs(file),
        sixHoles.map((pair) => `${pair} 2`),
      );
      assert.equal(file.usage.calls, 6);
      await assert.rejects(readFile(join(folder.path, judging.journal)), {
        code: 'ENOENT',
      });
      await assert.rejects(readFile(record), { code: 'ENOENT' });
    }),
);

void test('after a kill between the judgments file and the removal of its journal, plan and score take each pair once, and judge sends nothing and leaves one file', async () => {
  // Arrange
  await using folder = await root();
  await declareBatches(folder.path, {
    ...oneRoute,
    batches: [[2]],
    killedAfter: 6,
  });
  const killed = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  // The journal and the lock as they are until the journal is removed.
  const kept = await Promise.all(
    [judging.journal, 'capricious.lock.json'].map(async (file) => {
      const path = join(folder.path, file);
      return { path, bytes: await readFile(path) };
    }),
  );
  await declareBatches(folder.path, { ...oneRoute, batches: [[2]] });
  const judged = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(judged.exitCode, 0, judged.stderr);
  const files = await readdir(join(folder.path, judging.judgments));
  for (const { path, bytes } of kept) await writeFile(path, bytes);

  // Act
  const planned = await capricious('plan', '--root', folder.path);
  const scored = await capricious('score', 'tiny-eval', '--root', folder.path);
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.match(
    planned.stdout,
    /^judge:tiny@test\/judge: hold \(manual\): .*; 0 pairs, /m,
  );
  assert.equal(scored.exitCode, 0, scored.stderr);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await startedBatches(folder.path), 1);
  assert.equal(files.length, 1);
  assert.deepEqual(await readdir(join(folder.path, judging.judgments)), files);
  await assert.rejects(readFile(join(folder.path, judging.journal)), {
    code: 'ENOENT',
  });
});

void test('judge that fails over, after a kill in the results of its second batch, starts no batch and writes a file for each route with the grades it gave', async () => {
  // Arrange
  await using folder = await root();
  const failover = {
    prompt: 'new UmbrelaJudge()',
    models: ['claude-haiku-5-5', 'claude-sonnet-5'],
    batches: [[1, 1, 1, 'expired', 'expired', 'expired'], [3]],
  } as const;
  await declareBatches(folder.path, {
    ...failover,
    killedAfter: 4,
  });
  const killed = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  assert.equal(await startedBatches(folder.path), 2);
  await declareBatches(folder.path, failover);

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await startedBatches(folder.path), 2);
  const files = await readJudgings(folder.path, judging.judgments);
  assert.deepEqual(
    files
      .map(({ judge, qrels, failed, usage }) => ({
        model: judge.model,
        grades: [...qrels.values()].flatMap((documents) =>
          [...documents.values()].map(({ grade }) => grade),
        ),
        failed: failed.length,
        calls: usage.calls,
      }))
      .toSorted((one, other) => one.model.localeCompare(other.model)),
    [
      { model: 'claude-haiku-5-5', grades: [1, 1, 1], failed: 0, calls: 3 },
      { model: 'claude-sonnet-5', grades: [3, 3, 3], failed: 0, calls: 3 },
    ],
  );
  assert.deepEqual(
    files
      .flatMap(gradedPairs)
      .map((grade) => grade.slice(0, 5))
      .toSorted(),
    sixHoles,
  );
});

// tiny-eval's judge with another rubric, on the model of oneRoute. It gives no
// 3, which UmbrelaJudge does.
const otherRubric = {
  ...oneRoute,
  prompt:
    "new RubricJudge({ template: 'Is {passage} about {query}?', grades: [0, 1, 2] })",
};

void test('judge whose rubric changed after a kill that left no recorded batch keeps the earlier answers in a file, counts them with a grade that the rubric no longer has, says that their pairs are holes again, and sends every pair', async () => {
  // Arrange
  await using folder = await root();
  await declareBatches(folder.path, {
    ...oneRoute,
    batches: [[3]],
    killedAfter: 6,
  });
  const killed = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  await rm(join(folder.path, judging.record));
  await declareBatches(folder.path, { ...otherRubric, batches: [[3], [1]] });

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(
    result.stderr,
    /output\/judgments\/tiny\/test\/judge\/[^/]+\.json: judged pairs that are holes again: 6, as /,
  );
  assert.ok(
    result.lines.includes('grades: 0 0, 1 0, 2 0, 3 6, failed 0'),
    result.stdout,
  );
  assert.ok(
    result.lines.includes('9 pairs: 3 judged, 6 to grade'),
    result.stdout,
  );
  assert.equal(await startedBatches(folder.path), 2);
  const files = await readJudgings(folder.path, judging.judgments);
  assert.deepEqual(
    files.map((file) => gradedPairs(file).join()).toSorted(),
    ['1', '3'].map((grade) =>
      sixHoles.map((pair) => `${pair} ${grade}`).join(),
    ),
  );
  assert.equal(new Set(files.map(({ judge }) => judge.prompt)).size, 2);
});

void test('judge whose rubric changed while its batch is recorded refuses, plan names the whole refusal, and both leave the journal and the record as they were; the earlier rubric then gets every answer with no new batch', async () => {
  // Arrange
  await using folder = await root();
  await declareBatches(folder.path, {
    ...oneRoute,
    batches: [[2]],
    killedAfter: 2,
  });
  const killed = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  const record = join(folder.path, judging.record);
  const left = [
    await readFile(join(folder.path, judging.journal), 'utf8'),
    await readFile(record, 'utf8'),
  ];
  await declareBatches(folder.path, { ...otherRubric, batches: [[2]] });

  // Act
  const refused = await capricious('judge', 'tiny-eval', '--root', folder.path);
  const planned = await capricious('plan', '--root', folder.path);
  const json = await capricious('plan', '--json', '--root', folder.path);
  const leftByRefusal = await Promise.all([
    readFile(join(folder.path, judging.journal), 'utf8'),
    readFile(record, 'utf8'),
  ]);
  await declareBatches(folder.path, { ...oneRoute, batches: [[2]] });
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  const { message } = new BatchMismatchError(record);
  assert.equal(refused.exitCode, 1, refused.stdout);
  assert.ok(refused.stderr.includes(message), refused.stderr);
  assert.equal(planned.exitCode, 0, planned.stderr);
  const line = planned.lines.find((each) =>
    each.startsWith('judge:tiny@test/judge: hold (manual): '),
  );
  assert.ok(
    line?.endsWith(`; 6 pairs, not counted: ${message}`),
    planned.stdout,
  );
  assert.equal(json.exitCode, 0, json.stderr);
  const { steps } = z
    .object({
      steps: z.array(
        z.object({ stage: z.string(), estimate: z.unknown().optional() }),
      ),
    })
    .parse(JSON.parse(json.stdout));
  assert.deepEqual(
    steps.find(({ stage }) => stage === 'judge:tiny@test/judge')?.estimate,
    { status: 'mismatched-batch', pairs: 6, reason: message },
  );
  assert.deepEqual(leftByRefusal, left);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await startedBatches(folder.path), 1);
  const files = await readJudgings(folder.path, judging.judgments);
  assert.deepEqual(files.map(gradedPairs), [
    sixHoles.map((pair) => `${pair} 2`),
  ]);
});

void test('judge after a kill that left no recorded batch keeps a failed pair as failed in the first file, sends it alone, and grades it', async () => {
  // Arrange
  await using folder = await root();
  await declareBatches(folder.path, {
    ...oneRoute,
    batches: [[2, 'failed', 2, 2, 2, 2]],
    killedAfter: 6,
  });
  const killed = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  await rm(join(folder.path, judging.record));
  await declareBatches(folder.path, { ...oneRoute, batches: [[2], [3]] });

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    result.lines.includes('9 pairs: 8 judged, 1 to grade'),
    result.stdout,
  );
  const [first, second, ...more] = (
    await readJudgings(folder.path, judging.judgments)
  ).toSorted((one, other) => other.usage.calls - one.usage.calls);
  if (first === undefined || second === undefined)
    throw new Error('The judging did not write two files');
  assert.deepEqual(more, []);
  assert.deepEqual(
    first.failed.map(({ query, document, reason }) => ({
      pair: `${query} ${document}`,
      reason,
    })),
    [{ pair: gradedPairs(second).join().slice(0, 5), reason: 'overloaded' }],
  );
  assert.equal(gradedPairs(first).length, 5);
  assert.match(gradedPairs(second).join(), /^q\d d\d 3$/);
});

void test('plan after a kill that left no recorded batch counts only the pairs with no grade in the journal, and writes nothing', async () => {
  // Arrange
  await using folder = await root();
  await declareBatches(folder.path, {
    ...oneRoute,
    batches: [[2, 'failed', 2, 'failed', 2, 2]],
    killedAfter: 6,
  });
  const killed = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  await rm(join(folder.path, judging.record));
  const journal = join(folder.path, judging.journal);
  const before = await readFile(journal, 'utf8');

  // Act
  const result = await capricious('plan', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(
    result.stdout,
    /^judge:tiny@test\/judge: hold \(manual\): .*; 2 pairs /m,
  );
  assert.equal(await readFile(journal, 'utf8'), before);
  assert.deepEqual(await readdir(join(folder.path, judging.judgments)), []);
});

void test('repro of a judge whose journal holds every answer and whose batch is no longer recorded sends nothing and writes the judgments file', async () => {
  // Arrange
  await using folder = await root();
  await declareBatches(folder.path, {
    ...oneRoute,
    batches: [[2]],
    killedAfter: 6,
  });
  const killed = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  await rm(join(folder.path, judging.record));
  await declareBatches(folder.path, { ...oneRoute, batches: [[2]] });

  // Act
  const result = await capricious(
    'repro',
    'judge:tiny@test/judge',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await startedBatches(folder.path), 1);
  const files = await readJudgings(folder.path, judging.judgments);
  assert.deepEqual(files.map(gradedPairs), [
    sixHoles.map((pair) => `${pair} 2`),
  ]);
  await assert.rejects(readFile(join(folder.path, judging.journal)), {
    code: 'ENOENT',
  });
});

void test('judge on runs that another clone of the root made keeps its journal and the record of its batch out of git', async () => {
  // Arrange
  await using folder = await root();
  await declareBatches(folder.path, {
    ...oneRoute,
    batches: [[2]],
    killedAfter: 2,
  });
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.exitCode, 0, ran.stderr);
  // What a clone lacks, as git ignores it.
  await rm(join(folder.path, 'output/.journal'), { recursive: true });

  // Act
  const killed = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  const kept = [judging.journal, judging.record];
  for (const file of kept) await readFile(join(folder.path, file));
  assert.deepEqual(
    (await git(folder.path, 'check-ignore', ...kept)).trim().split('\n'),
    kept,
  );
});

// Each command that sends a batch, its folder of judgments, the record of its
// batch, the record as an earlier version left it, and the pairs it sends.
const formerRecords = [
  {
    command: 'judge',
    judgments: judging.judgments,
    record: judging.record,
    former: 'output/judgments/tiny/test/judge/pending.batch.json',
    pairs: sixHoles,
  },
  {
    command: 'judge-check',
    judgments: 'output/judge-checks/tiny/test/judge',
    record: 'output/.journal/tiny/test/judge-checks/judge.batch.json',
    former: 'output/judge-checks/tiny/test/judge/pending.batch.json',
    pairs: ['q1 d1', 'q2 d2', 'q3 d3'],
  },
] as const;

void test.each(formerRecords, ({ command, judgments, record, former, pairs }) =>
  test(`${command} moves the record of a batch that an earlier version left with the judgments out of them, and attaches to the batch in place of starting it again`, async () => {
    // Arrange
    await using folder = await root();
    const killedAtOnce = { ...oneRoute, batches: [[2]], killedAfter: 0 };
    await declareBatches(folder.path, killedAtOnce);
    const run = () => capricious(command, 'tiny-eval', '--root', folder.path);
    const killed = await run();
    assert.equal(killed.signal, 'SIGKILL', killed.stderr);
    const recorded = await readFile(join(folder.path, record), 'utf8');
    await rename(join(folder.path, record), join(folder.path, former));
    // An earlier version kept no journal of a judging.
    await rm(join(folder.path, 'output/.journal'), { recursive: true });

    // Act
    const resumed = await run();
    const leftWithJudgments = await readdir(join(folder.path, judgments));
    const moved = await readFile(join(folder.path, record), 'utf8');
    await declareBatches(folder.path, { ...oneRoute, batches: [[2]] });
    const result = await run();

    // Assert
    assert.equal(resumed.signal, 'SIGKILL', resumed.stderr);
    assert.deepEqual(leftWithJudgments, []);
    assert.equal(moved, recorded);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(await startedBatches(folder.path), 1);
    const files = await readJudgings(folder.path, judgments);
    assert.deepEqual(files.map(gradedPairs), [
      pairs.map((pair) => `${pair} 2`),
    ]);
  }),
);

void test.each(formerRecords, ({ command, record, former, pairs }) =>
  test(`plan counts the batch of ${command} that an earlier version recorded with the judgments as one that runs already, and leaves the record there`, async () => {
    // Arrange
    await using folder = await root();
    await declareBatches(folder.path, {
      ...oneRoute,
      batches: [[2]],
      killedAfter: 2,
    });
    const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
    assert.equal(ran.exitCode, 0, ran.stderr);
    const killed = await capricious(
      command,
      'tiny-eval',
      '--root',
      folder.path,
    );
    assert.equal(killed.signal, 'SIGKILL', killed.stderr);
    const recorded = await readFile(join(folder.path, record), 'utf8');
    await rename(join(folder.path, record), join(folder.path, former));

    // Act
    const result = await capricious('plan', '--root', folder.path);

    // Assert
    assert.equal(result.exitCode, 0, result.stderr);
    const line = result.lines.find((each) =>
      each.startsWith(`${command}:tiny@test/judge: hold (manual): `),
    );
    assert.ok(
      line?.endsWith(
        `; ${pairs.length} pairs in a batch that runs already, nothing new to pay`,
      ),
      result.stdout,
    );
    assert.equal(await readFile(join(folder.path, former), 'utf8'), recorded);
    await assert.rejects(readFile(join(folder.path, record)), {
      code: 'ENOENT',
    });
  }),
);

void test.each(formerRecords, ({ command, record, former }) =>
  test(`${command} refuses two records of its batch in one line that names both files, which plan names in place of the pairs, and it changes neither and sends nothing`, async () => {
    // Arrange
    await using folder = await root();
    await declareBatches(folder.path, {
      ...oneRoute,
      batches: [[2], [2]],
      killedAfter: 2,
    });
    const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
    assert.equal(ran.exitCode, 0, ran.stderr);
    const killed = await capricious(
      command,
      'tiny-eval',
      '--root',
      folder.path,
    );
    assert.equal(killed.signal, 'SIGKILL', killed.stderr);
    const formerPath = join(folder.path, former);
    const path = join(folder.path, record);
    const other = '{"attempts":[]}\n';
    await writeFile(formerPath, other);
    const recorded = await readFile(path, 'utf8');

    // Act
    const planned = await capricious('plan', '--root', folder.path);
    const result = await capricious(
      command,
      'tiny-eval',
      '--root',
      folder.path,
    );

    // Assert
    const shown = (each: string) => relative(process.cwd(), each);
    const refusal = `${shown(formerPath)} and ${shown(path)} each record a batch of the same judge, and one of them records the batch that runs: keep that one, move the other out of the root, and run the command again; never delete a record of a batch, which may be paid for`;
    assert.equal(planned.exitCode, 0, planned.stderr);
    assert.ok(
      planned.lines.some(
        (line) =>
          line.startsWith(`${command}:tiny@test/judge: `) &&
          line.endsWith(`; pairs unknown: ${refusal}`),
      ),
      planned.stdout,
    );
    assert.equal(result.exitCode, 1, result.stdout);
    assert.equal(
      result.stderr,
      `capricious: The stage "${command}:tiny@test/judge" failed: ${refusal}\n`,
    );
    assert.equal(await startedBatches(folder.path), 1);
    assert.deepEqual(
      [await readFile(formerPath, 'utf8'), await readFile(path, 'utf8')],
      [other, recorded],
    );
  }),
);

void test.each(formerRecords, ({ command, record, former }) =>
  test(
    `${command} that may not move the record of an earlier version says in one line why, sends nothing and leaves the record, and attaches to the batch once a person moved the file to the path that the line names`,
    // Root moves a file out of a folder of any mode.
    { skip: process.getuid?.() === 0 },
    async () => {
      // Arrange
      await using folder = await root();
      await declareBatches(folder.path, {
        ...oneRoute,
        batches: [[2]],
        killedAfter: 0,
      });
      const run = () => capricious(command, 'tiny-eval', '--root', folder.path);
      const killed = await run();
      assert.equal(killed.signal, 'SIGKILL', killed.stderr);
      await declareBatches(folder.path, { ...oneRoute, batches: [[2]] });
      const formerPath = join(folder.path, former);
      const path = join(folder.path, record);
      const recorded = await readFile(path, 'utf8');
      await rename(path, formerPath);
      await chmod(dirname(formerPath), 0o555);

      // Act
      let refused: Awaited<ReturnType<typeof run>>;
      try {
        refused = await run();
      } finally {
        await chmod(dirname(formerPath), 0o755);
      }
      const left = await readFile(formerPath, 'utf8');
      await rename(formerPath, path);
      const result = await run();

      // Assert
      const shown = (each: string) => relative(process.cwd(), each);
      assert.equal(refused.exitCode, 1, refused.stdout);
      assert.equal(
        refused.stderr,
        `capricious: The stage "${command}:tiny@test/judge" failed: ${shown(formerPath)} records a batch and could not be moved to ${shown(path)}: EACCES: permission denied, rename '${formerPath}' -> '${path}'; nothing was sent, and the record is where it was: move the file to that path by hand, and run the command again\n`,
      );
      assert.equal(left, recorded);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(await startedBatches(folder.path), 1);
    },
  ),
);

void test.each(formerRecords, ({ command, judgments, pairs }) =>
  test(`${command} exits 1 in one line while a pair that it sent has no grade, plan counts only such pairs, and each later one sends only them`, async () => {
    // Arrange
    await using folder = await root();
    await declareBatches(folder.path, {
      ...oneRoute,
      batches: [[2, 2, 'failed'], ['failed'], [1]],
    });
    const at = (...args: string[]) =>
      capricious(...args, '--root', folder.path);
    const failed = pairs.length / 3;

    // Act
    const first = await at(command, 'tiny-eval');
    const planned = await at('plan');
    const second = await at(command, 'tiny-eval');
    const third = await at(command, 'tiny-eval');
    const fourth = await at(command, 'tiny-eval');

    // Assert
    const stage = `${command}:tiny@test/judge`;
    assert.equal(first.exitCode, 1, first.stdout);
    assert.equal(
      first.stderr,
      `capricious: The stage "${stage}" failed: ${failed} of the ${pairs.length} pairs sent got no grade; run the same command again: it sends only the pairs with no grade\n`,
    );
    const line = planned.lines.find((each) =>
      each.startsWith(`${stage}: hold (manual): stale: `),
    );
    assert.match(line ?? '', new RegExp(`; ${failed} pairs? in 1 attempt, `));
    assert.equal(second.exitCode, 1, second.stdout);
    assert.equal(third.exitCode, 0, third.stderr);
    assert.equal(fourth.exitCode, 0, fourth.stderr);
    assert.ok(fourth.lines.includes(`${stage}: up to date`), fourth.stdout);
    assert.equal(await startedBatches(folder.path), 3);
    // Two files that hold one pair are refused, so a pair sent again although it
    // has a grade fails here too.
    assert.deepEqual(
      (await readJudgings(folder.path, judgments))
        .flatMap(gradedPairs)
        .map((pair) => pair.slice(0, -2))
        .toSorted(),
      [...pairs],
    );
  }),
);

void test('judge that fails over exits 1 for a pair that its first route failed, although its second route graded every pair that it was sent, and the next judge sends the failed pair alone', async () => {
  // Arrange
  await using folder = await root();
  await declareBatches(folder.path, {
    prompt: 'new UmbrelaJudge()',
    models: ['claude-haiku-5-5', 'claude-sonnet-5'],
    batches: [[2, 2, 2, 2, 'failed', 'expired'], [3], [1]],
  });
  const judge = () => capricious('judge', 'tiny-eval', '--root', folder.path);

  // Act
  const first = await judge();
  const second = await judge();

  // Assert
  assert.equal(first.exitCode, 1, first.stdout);
  assert.equal(
    first.stderr,
    'capricious: The stage "judge:tiny@test/judge" failed: 1 of the 6 pairs sent got no grade; run the same command again: it sends only the pairs with no grade\n',
  );
  assert.equal(second.exitCode, 0, second.stderr);
  assert.ok(
    second.lines.includes('9 pairs: 8 judged, 1 to grade'),
    second.stdout,
  );
  assert.equal(await startedBatches(folder.path), 3);
  const judgings = await readJudgings(folder.path, judging.judgments);
  // The last batch alone gives a 1.
  const sentAgain = judgings.flatMap(({ failed }) =>
    failed.map(({ query, document }) => `${query} ${document} 1`),
  );
  assert.equal(sentAgain.length, 1);
  const graded = judgings.flatMap(gradedPairs);
  assert.deepEqual(
    graded.filter((pair) => pair.endsWith(' 1')),
    sentAgain,
  );
  assert.deepEqual(
    graded.map((pair) => pair.slice(0, -2)).toSorted(),
    sixHoles,
  );
});

void test('judge that attaches to the batch of a killed judge exits 1 for a pair that the batch failed, starts no batch, and the next judge sends the failed pair alone', async () => {
  // Arrange
  await using folder = await root();
  const batches = [[2, 'failed', 2, 2, 2, 2], [1]] as const;
  const judge = () => capricious('judge', 'tiny-eval', '--root', folder.path);
  await declareBatches(folder.path, { ...oneRoute, batches, killedAfter: 6 });
  const killed = await judge();
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  await declareBatches(folder.path, { ...oneRoute, batches });

  // Act
  const attached = await judge();
  const startedByAttach = await startedBatches(folder.path);
  const next = await judge();

  // Assert
  assert.equal(attached.exitCode, 1, attached.stdout);
  assert.equal(
    attached.stderr,
    'capricious: The stage "judge:tiny@test/judge" failed: 1 of the 6 pairs sent got no grade; run the same command again: it sends only the pairs with no grade\n',
  );
  assert.equal(startedByAttach, 1);
  assert.equal(next.exitCode, 0, next.stderr);
  assert.ok(next.lines.includes('9 pairs: 8 judged, 1 to grade'), next.stdout);
  assert.equal(await startedBatches(folder.path), 2);
  const judgings = await readJudgings(folder.path, judging.judgments);
  // The last batch alone gives a 1.
  const sentAgain = judgings.flatMap(({ failed }) =>
    failed.map(({ query, document }) => `${query} ${document} 1`),
  );
  assert.equal(sentAgain.length, 1);
  const graded = judgings.flatMap(gradedPairs);
  assert.deepEqual(
    graded.filter((pair) => pair.endsWith(' 1')),
    sentAgain,
  );
  assert.deepEqual(
    graded.map((pair) => pair.slice(0, -2)).toSorted(),
    sixHoles,
  );
});

void test.each(formerRecords, ({ command, judgments, record, pairs }) =>
  test(`plan and ${command} name the batch that is recorded for a stage that is up to date, and the next change of its judge reads that batch`, async () => {
    // Arrange
    await using folder = await root();
    const batches = [[2], [1]] as const;
    const at = (...args: string[]) =>
      capricious(...args, '--root', folder.path);
    const stage = `${command}:tiny@test/judge`;
    await declareBatches(folder.path, { ...oneRoute, batches });
    const ended = await at(command, 'tiny-eval');
    assert.equal(ended.exitCode, 0, ended.stderr);
    const endedPlan = await at('plan');
    // The other rubric sends every pair again, and the process dies.
    await declareBatches(folder.path, {
      ...otherRubric,
      batches,
      killedAfter: 0,
    });
    const killed = await at(command, 'tiny-eval');
    assert.equal(killed.signal, 'SIGKILL', killed.stderr);
    await declareBatches(folder.path, { ...oneRoute, batches });

    // Act
    const planned = await at('plan');
    const checked = await at('plan', '--check');
    const skipped = await at(command, 'tiny-eval');
    const reproduced = await at('repro', stage);
    await declareBatches(folder.path, { ...otherRubric, batches });
    const changed = await at(command, 'tiny-eval');

    // Assert
    const told = `a batch is recorded for it at ${relative(process.cwd(), join(folder.path, record))}; it is read at the next change that makes the stage stale`;
    const planLine = `${stage}: hold (manual): up to date`;
    assert.ok(endedPlan.lines.includes(planLine), endedPlan.stdout);
    for (const { lines, stdout } of [planned, checked])
      assert.ok(lines.includes(`${planLine}; ${told}`), stdout);
    for (const { exitCode, lines, stdout } of [skipped, reproduced]) {
      assert.equal(exitCode, 0);
      const skip = lines.indexOf(`${stage}: up to date`);
      assert.ok(skip >= 0, stdout);
      assert.equal(lines[skip + 1], `${stage}: ${told}`);
    }
    assert.equal(changed.exitCode, 0, changed.stderr);
    assert.equal(await startedBatches(folder.path), 2);
    const graded = (await readJudgings(folder.path, judgments)).flatMap(
      gradedPairs,
    );
    assert.deepEqual(
      graded.toSorted(),
      pairs.flatMap((pair) => [`${pair} 1`, `${pair} 2`]),
    );
  }),
);

void test('plan names a damaged line of a journal in place of the pairs, with the file, the line and how to keep the paid replies, and it stays there', async () => {
  // Arrange
  await using folder = await root();
  await declareBatches(folder.path, {
    ...oneRoute,
    batches: [[2]],
    killedAfter: 6,
  });
  const killed = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  await rm(join(folder.path, judging.record));
  const journal = join(folder.path, judging.journal);
  const damaged = (await readFile(journal, 'utf8')).replace(
    '"kind":"graded"',
    '"kind":"grad"',
  );
  await writeFile(journal, damaged);

  // Act
  const result = await capricious('plan', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  const refusal = `${journal}:2 is not an entry of the journal; repair or delete that line, never the file, which holds paid replies; a line that starts a judging, such as line 1, can only be repaired`;
  assert.ok(
    result.lines.some(
      (line) =>
        line.startsWith('judge:tiny@test/judge: ') &&
        line.endsWith(`; pairs unknown: ${refusal}`),
    ),
    result.stdout,
  );
  assert.equal(await readFile(journal, 'utf8'), damaged);
});

void test('a damaged line of a journal is refused by judge in one line that names the file, the line and how to keep the paid replies, and it stays there', async () => {
  // Arrange
  await using folder = await root();
  await declareBatches(folder.path, {
    ...oneRoute,
    batches: [[2]],
    killedAfter: 6,
  });
  const killed = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  await rm(join(folder.path, judging.record));
  const journal = join(folder.path, judging.journal);
  const damaged = (await readFile(journal, 'utf8')).replace(
    '"kind":"graded"',
    '"kind":"grad"',
  );
  await writeFile(journal, damaged);

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: The stage "judge:tiny@test/judge" failed: ${journal}:2 is not an entry of the journal; repair or delete that line, never the file, which holds paid replies; a line that starts a judging, such as line 1, can only be repaired\n`,
  );
  assert.equal(await readFile(journal, 'utf8'), damaged);
});

void test('a line of a journal that is damaged after judge read it and before the send is refused with how to keep the paid replies, and no batch starts', async () => {
  // Arrange
  await using folder = await root();
  const journal = join(folder.path, judging.journal);
  const damaged = '{"kind":"damaged"}\n';
  // judge makes its prompts between its two reads of the journal.
  await declareBatches(folder.path, {
    ...oneRoute,
    prompt: `new (class extends UmbrelaJudge {
    async prompts(...asked) {
      const { mkdir, writeFile } = await import('node:fs/promises');
      await mkdir(${JSON.stringify(dirname(journal))}, { recursive: true });
      await writeFile(${JSON.stringify(journal)}, ${JSON.stringify(damaged)});
      return super.prompts(...asked);
    }
  })()`,
    batches: [[2]],
  });

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: The stage "judge:tiny@test/judge" failed: ${journal}:1 is not an entry of the journal; repair or delete that line, never the file, which holds paid replies; a line that starts a judging, such as line 1, can only be repaired\n`,
  );
  // FakeBatches makes this folder when a batch starts.
  await assert.rejects(readdir(join(folder.path, 'provider')), {
    code: 'ENOENT',
  });
  assert.equal(await readFile(journal, 'utf8'), damaged);
});

// A host's own rubric on 0 to 2.
const rubric = {
  prompt:
    "new RubricJudge({ template: 'Query: {query} Passage: {passage} Answer 0, 1 or 2.', grades: [0, 1, 2] })",
  sampling: "{ kind: 'fixed' }",
  replies: [0, 1, 2, 3].map((score) => ({
    rationale: `Grade ${score}.`,
    score,
  })),
};

void test("judge with a RubricJudge on 0 to 2 counts each of its grades, fails a reply of 3, and its judgments fill the graded collection's holes as given", async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', rubric);

  // Act
  const judged = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(judged.exitCode, 1, judged.stdout);
  // People graded one document of each query: six holes, answered 0, 1, 2,
  // 3, 0 and 1 in the order of their requests.
  assert.ok(
    judged.lines.includes('grades: 0 2, 1 2, 2 1, failed 1'),
    judged.stdout,
  );
  assert.ok(
    judged.lines.includes('graded 1 or more: 3/6; graded 2 or more: 1/6'),
    judged.stdout,
  );
  const [path] = await Array.fromAsync(
    glob(join(folder.path, 'output/judgments/tiny/test/judge/*.json')),
  );
  if (path === undefined) throw new Error('The judge wrote no judgments file');
  const judgments = await new JudgmentsFile(path).read();
  assert.deepEqual(
    [...judgments.qrels.values()]
      .flatMap((documents) => [...documents.values()])
      .map(({ grade }) => grade)
      .toSorted((a, b) => a - b),
    [0, 0, 1, 1, 2],
  );
  assert.equal(judgments.failed.length, 1);
  const filled = await capricious('qrels', 'tiny-eval', '--root', folder.path);
  assert.equal(filled.exitCode, 0, filled.stderr);
  // The three grades of people, and the five of the judge: the failed pair
  // stays a hole.
  const qrels = z
    .record(z.string(), z.record(z.string(), z.int()))
    .parse(JSON.parse(filled.stdout));
  assert.deepEqual(
    Object.values(qrels)
      .flatMap((documents) => Object.values(documents))
      .toSorted((a, b) => a - b),
    [0, 0, 1, 1, 1, 2, 2, 2],
  );
});

void test("an evaluation whose binary collection's relevance level is a grade its judge cannot give is refused in one line that names the level and the judge's grades", async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', rubric);
  const collection = files['src/collections/tiny.ts'];
  if (collection === undefined)
    throw new Error('The files hold no src/collections/tiny.ts');
  await writeFile(
    join(folder.path, 'src/collections/tiny.ts'),
    collection.replace(
      "{ relevance: 'graded' }",
      "{ relevance: 'binary', relevanceLevel: 3 }",
    ),
  );

  // Act
  const result = await capricious('qrels', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(
    result.stderr,
    /\n- collection\.grades\.scale\.relevanceLevel: is 3, not a grade of the judge above its least: 1, 2\n/,
  );
});

// A judgments file as judge wrote it before judges declared their sampling
// and each grade kept its rationale: q1's d3 graded 3.
async function writeBeforeSampling(folder: string): Promise<string> {
  const old = join(folder, 'output/judgments/tiny/test/judge/old.json');
  await mkdir(dirname(old), { recursive: true });
  await writeFile(
    old,
    JSON.stringify({
      id: 'old',
      judge: { model: 'none', settings: {}, prompt: 'none' },
      qrels: { q1: { d3: { grade: 3, request: `sha256:${'0'.repeat(64)}` } } },
      failed: [],
      usage: { calls: 1, inputTokens: 0, outputTokens: 0, cost: 0 },
    }),
  );
  return old;
}

const beforeSampling =
  'judge.sampling: missing: the file was written before a judge declared its sampling and each grade kept its rationale (ADR 0003 of @capricious/assessor); delete it and judge its pairs again';

void test('a judgments file written before judges declared their sampling is refused in one line that names the file and the fix', async () => {
  // Arrange
  await using folder = await root();
  const old = await writeBeforeSampling(folder.path);

  // Act
  const result = await capricious('qrels', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: ${relative(process.cwd(), old)} is not a judgments file: ${beforeSampling}\n`,
  );
});

void test("plan with a judgments file written before judges declared their sampling plans, and the judge stage's line names the refusal instead of its pairs", async () => {
  // Arrange
  await using folder = await root();
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.exitCode, 0, ran.stderr);
  const old = await writeBeforeSampling(folder.path);

  // Act
  const result = await capricious('plan', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  const line = result.lines.find((each) =>
    each.startsWith('judge:tiny@test/judge: '),
  );
  assert.ok(
    line?.endsWith(
      `; pairs unknown: ${relative(process.cwd(), old)} is not a judgments file: ${beforeSampling}`,
    ),
    result.stdout,
  );
});

void test('a judge declared without its sampling is refused at judge.sampling', async () => {
  // Arrange
  await using folder = await root();
  const judge = files['src/judges/judge.ts'];
  if (judge === undefined)
    throw new Error('The files hold no src/judges/judge.ts');
  await writeFile(
    join(folder.path, 'src/judges/judge.ts'),
    judge.replace(", sampling: { kind: 'fixed' }", ''),
  );

  // Act
  const result = await capricious('list', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.ok(
    result.stderr
      .split('\n')
      .includes(
        "- judge.sampling: is missing: declare { kind: 'temperature', temperature } for a model that takes one, with a seed where its provider takes one, or { kind: 'fixed' } for a model that refuses a temperature",
      ),
    result.stderr,
  );
});

// The run file of words: each query's documents in the order words returned
// them, its tied documents too, each scored by its place from the last
// (#8129).
const wordsRun = [
  'q1 Q0 d1 1 3 words',
  'q1 Q0 d2 2 2 words',
  'q1 Q0 d3 3 1 words',
  'q2 Q0 d2 1 3 words',
  'q2 Q0 d1 2 2 words',
  'q2 Q0 d3 3 1 words',
  'q3 Q0 d3 1 3 words',
  'q3 Q0 d1 2 2 words',
  'q3 Q0 d2 3 1 words',
  '',
].join('\n');

void test('run writes the run file in the system order and beside it the speed record of a whole run: the build, the workers, the concurrency, the wall time and one time of retrieve per query, in ms, and the model calls of the build and of each query, none for a system that records none', async () => {
  await using folder = await root();

  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(
    await readFile(
      join(folder.path, 'output/runs/tiny/test/words.txt'),
      'utf8',
    ),
    wordsRun,
  );
  const text = await readFile(
    join(folder.path, 'output/runs/tiny/test/words.json'),
    'utf8',
  );
  const record = z
    .strictObject({
      kind: z.literal('whole'),
      build: z.strictObject({
        replayed: z.literal(false),
        latencyMs: z.number(),
        calls: z.array(z.unknown()),
      }),
      workers: z.number(),
      concurrency: z.number(),
      wallMs: z.number(),
      latencyMs: z.record(z.string(), z.number()),
      retries: z.record(z.string(), z.number()),
      calls: z.record(z.string(), z.array(z.unknown())),
    })
    .parse(JSON.parse(text));
  // The keys of the record in the order it writes them.
  assert.deepEqual(
    [...text.matchAll(/^ {2}"(\w+)":/gm)].map(([, key]) => key),
    [
      'kind',
      'build',
      'workers',
      'concurrency',
      'wallMs',
      'latencyMs',
      'retries',
      'calls',
    ],
  );
  const { build, workers, concurrency, wallMs, latencyMs, retries, calls } =
    record;
  assert.deepEqual(retries, { q1: 0, q2: 0, q3: 0 });
  assert.deepEqual(build.calls, []);
  assert.deepEqual(calls, { q1: [], q2: [], q3: [] });
  assert.ok(build.latencyMs >= 0, `${build.latencyMs}`);
  assert.equal(workers, 1);
  assert.equal(concurrency, 1);
  assert.ok(wallMs > 0, `${wallMs}`);
  assert.deepEqual(Object.keys(latencyMs).toSorted(), ['q1', 'q2', 'q3']);
  for (const ms of Object.values(latencyMs)) {
    assert.ok(ms >= 0, `${ms}`);
    assert.ok(ms <= wallMs, `${ms} of ${wallMs}`);
  }
});

void test('a new speed record stales the report and not the scores', async () => {
  await using folder = await root();
  await commitRun(folder.path);
  await git(folder.path, 'tag', 'v1');
  await declareComparison(
    folder.path,
    'words-vs-v1',
    comparison(`{ system: 'words', at: 'v1' }`, `['words']`),
  );
  const report = () =>
    capricious('report', 'words-vs-v1', '--root', folder.path);
  const first = await report();
  assert.equal(first.exitCode, 0, first.stderr);
  const path = join(folder.path, 'output/runs/tiny/test/words.json');
  const before = await readFile(path, 'utf8');

  // An edit of the record changes run's output, so the engine runs it again
  // and writes a record of new times beside the same run file.
  await writeFile(path, before.replace(/"wallMs": [\d.]+/, '"wallMs": 1'));
  const second = await report();

  assert.equal(second.exitCode, 0, second.stderr);
  assert.notEqual(await readFile(path, 'utf8'), before);
  assert.ok(
    second.lines.some((line) =>
      line.startsWith('score:tiny-eval@test: up to date'),
    ),
    second.stdout,
  );
  assert.ok(second.lines.includes('report:words-vs-v1: done'), second.stdout);
});

void test('the report shows the build, the latency, the cost and the throughput of each run beside its verdicts', async () => {
  await using folder = await root();
  await commitRun(folder.path);
  await git(folder.path, 'tag', 'v1');
  await declareComparison(
    folder.path,
    'words-vs-v1',
    comparison(`{ system: 'words', at: 'v1' }`, `['words']`),
  );

  const result = await capricious(
    'report',
    'words-vs-v1',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  const html = await readFile(
    join(folder.path, 'output/reports/words-vs-v1.html'),
    'utf8',
  );
  const sections = [...html.matchAll(/<section[^>]* id="([^"]+)"/g)].map(
    ([, id]) => id,
  );
  assert.deepEqual(sections.slice(0, 5), [
    'verdicts',
    'build',
    'latency',
    'cost',
    'throughput',
  ]);
  for (const header of ['latency p50', 'latency p95', 'latency p99'])
    assert.ok(html.includes(header), header);
  assert.ok(html.includes('answers/s'));
});

void test('a revision with the run file and no speed record blocks the report with an error that names the revision, the path and the command, and runs nothing', async () => {
  await using folder = await root();
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.exitCode, 0, ran.stderr);
  await git(folder.path, 'add', 'output/runs/tiny/test/words.txt');
  await git(folder.path, 'commit', '--quiet', '--message', 'run file only');
  await git(folder.path, 'tag', 'v1');
  await declareComparison(
    folder.path,
    'words-vs-v1',
    comparison(`{ system: 'words', at: 'v1' }`, `['words']`),
  );

  const result = await capricious(
    'report',
    'words-vs-v1',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    'capricious: report:words-vs-v1: blocked (automatic): the revision v1 has no output/runs/tiny/test/words.json: report reads the speed record of each run, which capricious run tiny-eval writes beside its run file; a past revision needs it committed with its run file\n',
  );
});

// words on the AI SDK's mock models, so no call leaves the process: its
// factory embeds the corpus with text-embedding-3-small in one call, and each
// query's
// retrieve asks gpt-4o-mini, which genai-prices prices, and then embeds the
// query with mock-<query>, which it does not. Apple waits longest, so the
// queries' calls interleave.
const aiWords = `import { setTimeout } from 'node:timers/promises';
import { embed, embedMany, generateText } from 'ai';
import { MockEmbeddingModelV4, MockLanguageModelV4 } from 'ai/test';

const embedding = (provider, modelId, tokens) =>
  new MockEmbeddingModelV4({
    provider,
    modelId,
    maxEmbeddingsPerCall: 10,
    doEmbed: async ({ values }) => ({
      embeddings: values.map(() => [1, 0]),
      usage: { tokens },
      warnings: [],
    }),
  });

const language = new MockLanguageModelV4({
  provider: 'openai.responses',
  modelId: 'gpt-4o-mini',
  doGenerate: async () => ({
    content: [{ type: 'text', text: 'apple' }],
    finishReason: { unified: 'stop', raw: 'stop' },
    usage: {
      inputTokens: { total: 1000000, noCache: 1000000, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 100000, text: 100000, reasoning: undefined },
    },
    warnings: [],
  }),
});

export default async function words(collection) {
  await embedMany({
    model: embedding('openai.embedding', 'text-embedding-3-small', 1000000),
    values: (await Array.fromAsync(collection.corpus)).map(([, document]) => document).map(({ text }) => text),
  });
  return {
    unavailable: [],
    retrieve: async (query) => {
      await setTimeout(query === 'apple' ? 20 : 1);
      await generateText({ model: language, prompt: query });
      await embed({ model: embedding('mock', 'mock-' + query, 7), value: query });
      return {
        passages: (await Array.fromAsync(collection.corpus))
          .map(([id, doc]) => ({
            passage: { id, source: id, content: doc.text },
            score: doc.text.includes(query) ? 2 : 1,
          }))
          .toSorted((a, b) => b.score - a.score),
        failures: new Map(),
      };
    },
  };
}
`;

const recordedCall = z.strictObject({
  replayed: z.literal(false),
  latencyMs: z.number().nonnegative(),
  requestModel: z.string(),
  usage: z.strictObject({
    input: z.number(),
    output: z.number(),
    cachedInput: z.number(),
    cost: z.number().optional(),
  }),
});

const recordedCalls = z.looseObject({
  build: z.looseObject({ calls: z.array(recordedCall) }),
  calls: z.record(z.string(), z.array(recordedCall)),
});

void test.each<{ readonly workers: number; readonly concurrency: number }>(
  [
    { workers: 1, concurrency: 3 },
    { workers: 2, concurrency: 2 },
  ],
  ({ workers, concurrency }) =>
    test(`run on ${workers} workers of ${concurrency} queries at once writes each AI SDK model call of a retrieve under its query and of a factory under build, at the standard price, with no cost for a model of unknown price`, async () => {
      await using folder = await root();
      await writeFile(join(folder.path, 'src/systems/words.ts'), aiWords);
      const prices = new ModelPrices({});
      const answer = {
        input: 1_000_000,
        output: 100_000,
        cachedInput: 0,
        cost: prices.cost({
          provider: 'openai.responses',
          model: 'gpt-4o-mini',
          usage: {
            inputTokens: 1_000_000,
            inputTokenDetails: {
              noCacheTokens: 1_000_000,
              cacheReadTokens: undefined,
              cacheWriteTokens: undefined,
            },
            outputTokens: 100_000,
            outputTokenDetails: {
              textTokens: 100_000,
              reasoningTokens: undefined,
            },
            totalTokens: 1_100_000,
          },
        }).total_price,
      };

      const result = await capricious(
        'run',
        'tiny-eval',
        '--root',
        folder.path,
        '--workers',
        String(workers),
        '--concurrency',
        String(concurrency),
      );

      assert.equal(result.exitCode, 0, result.stderr);
      const { build, calls } = recordedCalls.parse(
        JSON.parse(
          await readFile(
            join(folder.path, 'output/runs/tiny/test/words.json'),
            'utf8',
          ),
        ),
      );
      assert.deepEqual(
        build.calls.map(({ requestModel, usage }) => ({ requestModel, usage })),
        Array.from({ length: workers }, () => ({
          requestModel: 'text-embedding-3-small',
          usage: {
            input: 1_000_000,
            output: 0,
            cachedInput: 0,
            cost: prices.cost({
              provider: 'openai.embedding',
              model: 'text-embedding-3-small',
              usage: { tokens: 1_000_000 },
            }).total_price,
          },
        })),
      );
      assert.deepEqual(
        Object.fromEntries(
          Object.entries(calls).map(([query, each]) => [
            query,
            each.map(({ requestModel, usage }) => ({ requestModel, usage })),
          ]),
        ),
        Object.fromEntries(
          Object.entries({ q1: 'apple', q2: 'banana', q3: 'cherry' }).map(
            ([query, text]) => [
              query,
              [
                { requestModel: 'gpt-4o-mini', usage: answer },
                {
                  requestModel: `mock-${text}`,
                  usage: { input: 7, output: 0, cachedInput: 0 },
                },
              ],
            ],
          ),
        ),
      );
    }),
);

void test("the report's cost shows the model calls of each run's queries and the price of those whose model has one", async () => {
  await using folder = await root();
  await writeFile(join(folder.path, 'src/systems/words.ts'), aiWords);
  await commitRun(folder.path);
  await git(folder.path, 'tag', 'v1');
  await declareComparison(
    folder.path,
    'words-vs-v1',
    comparison(`{ system: 'words', at: 'v1' }`, `['words']`),
  );

  const result = await capricious(
    'report',
    'words-vs-v1',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  const html = await readFile(
    join(folder.path, 'output/reports/words-vs-v1.html'),
    'utf8',
  );
  const [, cost] =
    /<section[^>]* id="cost"[^>]*>([\s\S]*?)<\/section>/.exec(html) ?? [];
  if (cost === undefined)
    throw new Error(`The report has no cost section: ${html}`);
  for (const cell of ['model calls', 'input tokens', '(3 of 6 calls)'])
    assert.ok(cost.includes(cell), `${cell} in ${cost}`);
});

void test('a past speed record of the format before it held model calls reads as a run of no model call', async () => {
  await using folder = await root();
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.exitCode, 0, ran.stderr);
  const path = join(folder.path, 'output/runs/tiny/test/words.json');
  // That format held no kind and no retries either: they came with #8429.
  const { kind, retries, build, calls, ...older } = z
    .looseObject({
      kind: z.literal('whole'),
      retries: z.record(z.string(), z.number()),
      build: z.looseObject({ calls: z.array(z.unknown()) }),
      calls: z.record(z.string(), z.array(z.unknown())),
    })
    .parse(JSON.parse(await readFile(path, 'utf8')));
  const { calls: buildCalls, ...olderBuild } = build;
  assert.equal(kind, 'whole');
  assert.deepEqual(buildCalls, []);
  await writeFile(path, JSON.stringify({ ...older, build: olderBuild }));
  await git(folder.path, 'add', 'output/runs');
  await git(folder.path, 'commit', '--quiet', '--message', 'older record');
  await git(folder.path, 'tag', 'v1');
  await declareComparison(
    folder.path,
    'words-vs-v1',
    comparison(`{ system: 'words', at: 'v1' }`, `['words']`),
  );

  const result = await capricious(
    'report',
    'words-vs-v1',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    (
      await readFile(
        join(folder.path, 'output/reports/words-vs-v1.html'),
        'utf8',
      )
    ).includes('made no model call'),
  );
});

// words, which writes built to built.txt at the root each time its factory
// runs and each query it is asked to asked.txt, and breaks as broken says on
// the query that the file die-at at the root names, while that file is there. The marker is no file of the stage, so the
// system's code, and so the run stage's fingerprint, stays the same.
function dyingWords(broken: string, head = ''): string {
  return `${head}import { appendFileSync, readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);

function dieAt() {
  try {
    return readFileSync(new URL('die-at', root), 'utf8');
  } catch {
    return undefined;
  }
}

export default async function words(collection) {
  appendFileSync(new URL('built.txt', root), 'built\\n');
  return {
    unavailable: [],
    retrieve: async (query) => {
      appendFileSync(new URL('asked.txt', root), \`\${query}\\n\`);
      if (dieAt() === query) ${broken};
      return {
        passages: (await Array.fromAsync(collection.corpus))
          .map(([id, doc]) => ({
            passage: { id, source: id, content: doc.text },
            score: doc.text.includes(query) ? 2 : 1,
          }))
          .toSorted((a, b) => b.score - a.score),
        failures: new Map(),
      };
    },
  };
}
`;
}

const journals = 'output/.journal/tiny/test';

// How many times the system's factory ran.
async function built(folder: string): Promise<number> {
  return (await readFile(join(folder, 'built.txt'), 'utf8'))
    .split('\n')
    .filter((line) => line !== '').length;
}

// The queries a system was asked, in the order it was asked them.
async function asked(folder: string): Promise<string[]> {
  return (await readFile(join(folder, 'asked.txt'), 'utf8'))
    .split('\n')
    .filter((line) => line !== '');
}

// The journal files of the tiny collection's test split.
async function journalFiles(folder: string): Promise<string[]> {
  try {
    return (await readdir(join(folder, journals))).filter((name) =>
      name.endsWith('.jsonl'),
    );
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return [];
    throw error;
  }
}

// The queries that the one journal of words holds an answer of.
async function journaled(folder: string): Promise<string[]> {
  const [file, ...more] = await journalFiles(folder);
  if (file === undefined) throw new Error('The run left no journal');
  assert.deepEqual(more, []);
  return (await readFile(join(folder, journals, file), 'utf8'))
    .split('\n')
    .filter((line) => line !== '')
    .map((line) =>
      z
        .looseObject({ kind: z.string(), query: z.string().optional() })
        .parse(JSON.parse(line)),
    )
    .flatMap(({ kind, query }) =>
      kind === 'answer' && query !== undefined ? [query] : [],
    );
}

const resumedRecord = z.looseObject({
  kind: z.literal('resumed'),
  segments: z.array(
    z.strictObject({
      build: z.looseObject({ replayed: z.literal(false) }),
      workers: z.number(),
      concurrency: z.number(),
      wallMs: z.number(),
      queries: z.number(),
    }),
  ),
  latencyMs: z.record(z.string(), z.number()),
  retries: z.record(z.string(), z.number()),
  calls: z.record(z.string(), z.array(z.unknown())),
});

async function speedRecord(folder: string): Promise<unknown> {
  return JSON.parse(
    await readFile(join(folder, 'output/runs/tiny/test/words.json'), 'utf8'),
  );
}

void test.each<{ readonly how: string; readonly broken: string }>(
  [
    { how: 'its process exits', broken: 'process.exit(1)' },
    { how: 'the system throws', broken: "throw new Error('broken')" },
  ],
  ({ how, broken }) =>
    test(`a run that stops at its second query because ${how} asks only the rest when it runs again, writes the run file of a run that never stopped, removes its journal, and keeps the speed record of 2 segments`, async () => {
      await using folder = await root();
      await writeFile(
        join(folder.path, 'src/systems/words.ts'),
        dyingWords(broken),
      );
      await writeFile(join(folder.path, 'die-at'), 'banana');
      const failed = await capricious(
        'run',
        'tiny-eval',
        '--root',
        folder.path,
      );
      assert.notEqual(failed.exitCode, 0, failed.stdout);
      assert.deepEqual(await journaled(folder.path), ['q1']);
      await rm(join(folder.path, 'die-at'));

      const result = await capricious(
        'run',
        'tiny-eval',
        '--root',
        folder.path,
      );

      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(await asked(folder.path), [
        'apple',
        'banana',
        'banana',
        'cherry',
      ]);
      assert.equal(
        await readFile(
          join(folder.path, 'output/runs/tiny/test/words.txt'),
          'utf8',
        ),
        wordsRun,
      );
      assert.deepEqual(await journalFiles(folder.path), []);
      const record = resumedRecord.parse(await speedRecord(folder.path));
      assert.deepEqual(
        record.segments.map(({ queries }) => queries),
        [1, 2],
      );
      assert.deepEqual(Object.keys(record.latencyMs), ['q1', 'q2', 'q3']);
      assert.deepEqual(record.retries, { q1: 0, q2: 0, q3: 0 });
      assert.deepEqual(record.calls, { q1: [], q2: [], q3: [] });
    }),
);

void test('a run on 2 workers that fails at a query asks again only the queries that its journal lacks, and writes the run file of a run that never stopped', async () => {
  await using folder = await root();
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    dyingWords("throw new Error('broken')"),
  );
  await writeFile(join(folder.path, 'die-at'), 'cherry');
  const failed = await capricious(
    'run',
    'tiny-eval',
    '--root',
    folder.path,
    '--workers',
    '2',
  );
  assert.notEqual(failed.exitCode, 0, failed.stdout);
  const kept = await journaled(folder.path);
  assert.notEqual(kept.length, 0);
  assert.ok(!kept.includes('q3'), kept.join(', '));
  await rm(join(folder.path, 'die-at'));
  const before = (await asked(folder.path)).length;

  const result = await capricious(
    'run',
    'tiny-eval',
    '--root',
    folder.path,
    '--workers',
    '2',
  );

  assert.equal(result.exitCode, 0, result.stderr);
  const texts: Record<string, string> = {
    q1: 'apple',
    q2: 'banana',
    q3: 'cherry',
  };
  assert.deepEqual(
    (await asked(folder.path)).slice(before).toSorted(),
    ['q1', 'q2', 'q3']
      .filter((query) => !kept.includes(query))
      .map((query) => texts[query]),
  );
  assert.equal(
    await readFile(
      join(folder.path, 'output/runs/tiny/test/words.txt'),
      'utf8',
    ),
    wordsRun,
  );
  assert.deepEqual(await journalFiles(folder.path), []);
  const record = resumedRecord.parse(await speedRecord(folder.path));
  assert.equal(record.segments.length, 2);
  assert.deepEqual(
    record.segments.map(({ workers }) => workers),
    [2, 2],
  );
});

void test("an edit of a system's file after its run stopped starts its run again from its first query, and deletes the journal of the earlier code", async () => {
  await using folder = await root();
  const system = join(folder.path, 'src/systems/words.ts');
  await writeFile(system, dyingWords('process.exit(1)'));
  await writeFile(join(folder.path, 'die-at'), 'banana');
  const failed = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.notEqual(failed.exitCode, 0, failed.stdout);
  const [earlier] = await journalFiles(folder.path);
  assert.notEqual(earlier, undefined);
  await rm(join(folder.path, 'die-at'));
  await appendFile(system, '// edited\n');
  // The run of the edited system stops too, so its journal is left.
  await writeFile(join(folder.path, 'die-at'), 'cherry');

  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  assert.notEqual(result.exitCode, 0, result.stdout);
  assert.deepEqual(await asked(folder.path), [
    'apple',
    'banana',
    'apple',
    'banana',
    'cherry',
  ]);
  const [now, ...more] = await journalFiles(folder.path);
  assert.deepEqual(more, []);
  assert.notEqual(now, undefined);
  assert.notEqual(now, earlier);
  assert.deepEqual(await journaled(folder.path), ['q1', 'q2']);
});

void test('a run whose system file imports a module by an expression, which the lock cannot follow, keeps no journal and asks every query again', async () => {
  await using folder = await root();
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    dyingWords(
      'process.exit(1)',
      "await import(['node', 'path'].join(':'));\n",
    ),
  );
  await writeFile(join(folder.path, 'die-at'), 'banana');
  const failed = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.notEqual(failed.exitCode, 0, failed.stdout);
  assert.deepEqual(await journalFiles(folder.path), []);
  await rm(join(folder.path, 'die-at'));

  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await asked(folder.path), [
    'apple',
    'banana',
    'apple',
    'banana',
    'cherry',
  ]);
  assert.equal(
    z.looseObject({ kind: z.string() }).parse(await speedRecord(folder.path))
      .kind,
    'whole',
  );
});

void test('a journal whose last line a crash cut short drops that line, and the rerun asks its query again', async () => {
  await using folder = await root();
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    dyingWords('process.exit(1)'),
  );
  await writeFile(join(folder.path, 'die-at'), 'cherry');
  const failed = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.notEqual(failed.exitCode, 0, failed.stdout);
  assert.deepEqual(await journaled(folder.path), ['q1', 'q2']);
  const [file = ''] = await journalFiles(folder.path);
  const path = join(folder.path, journals, file);
  // The answer of q2 cut in the middle, with no newline.
  const text = await readFile(path, 'utf8');
  await writeFile(path, text.slice(0, text.lastIndexOf('"query"')));
  await rm(join(folder.path, 'die-at'));

  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual((await asked(folder.path)).slice(3), ['banana', 'cherry']);
  assert.equal(
    await readFile(
      join(folder.path, 'output/runs/tiny/test/words.txt'),
      'utf8',
    ),
    wordsRun,
  );
});

void test('a run on 2 workers keeps the answer of a query that was in flight when another query failed, and the rerun does not ask it again', async () => {
  await using folder = await root();
  // apple fails after 50 ms while the file fail is in the root; banana
  // answers after 300 ms and does not stop at the abort, as a fetch that
  // ignores its signal does.
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    `import { appendFileSync, existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const root = new URL('../../', import.meta.url);

export default async function words(collection) {
  return {
    unavailable: [],
    retrieve: async (query) => {
      appendFileSync(new URL('asked.txt', root), \`\${query}\\n\`);
      if (query === 'apple' && existsSync(new URL('fail', root))) {
        await sleep(50);
        throw new Error('broken');
      }
      if (query === 'banana') await sleep(300);
      return {
        passages: (await Array.fromAsync(collection.corpus))
          .map(([id, doc]) => ({
            passage: { id, source: id, content: doc.text },
            score: doc.text.includes(query) ? 2 : 1,
          }))
          .toSorted((a, b) => b.score - a.score),
        failures: new Map(),
      };
    },
  };
}
`,
  );
  await writeFile(join(folder.path, 'fail'), '');
  const run = () =>
    capricious('run', 'tiny-eval', '--root', folder.path, '--workers', '2');
  const failed = await run();
  assert.notEqual(failed.exitCode, 0, failed.stdout);
  assert.deepEqual(await journaled(folder.path), ['q2']);
  await rm(join(folder.path, 'fail'));

  const result = await run();

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual((await asked(folder.path)).slice(2).toSorted(), [
    'apple',
    'cherry',
  ]);
  assert.equal(
    await readFile(
      join(folder.path, 'output/runs/tiny/test/words.txt'),
      'utf8',
    ),
    wordsRun,
  );
});

// A journal's answer lines, by query.
async function journalAnswers(
  folder: string,
): Promise<Map<string, Record<string, unknown>>> {
  const [file = ''] = await journalFiles(folder);
  return new Map(
    (await readFile(join(folder, journals, file), 'utf8'))
      .split('\n')
      .filter((line) => line !== '')
      .map((line) =>
        z
          .looseObject({ kind: z.string(), query: z.string().optional() })
          .parse(JSON.parse(line)),
      )
      .flatMap((line) =>
        line.kind === 'answer' && line.query !== undefined
          ? [[line.query, line] as const]
          : [],
      ),
  );
}

void test("a resumed run's speed record keeps the time, the retries and the model calls of each query that an earlier process answered, as its journal holds them", async () => {
  await using folder = await root();
  // Each retrieve asks a mock model through the AI SDK, so its call is
  // recorded; apple's first answer fails for a moment, so it is asked again.
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

const root = new URL('../../', import.meta.url);

const language = new MockLanguageModelV4({
  provider: 'openai.responses',
  modelId: 'gpt-4o-mini',
  doGenerate: async () => ({
    content: [{ type: 'text', text: 'apple' }],
    finishReason: { unified: 'stop', raw: 'stop' },
    usage: {
      inputTokens: { total: 1000, noCache: 1000, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 100, text: 100, reasoning: undefined },
    },
    warnings: [],
  }),
});

function dieAt() {
  try {
    return readFileSync(new URL('die-at', root), 'utf8');
  } catch {
    return undefined;
  }
}

export default async function words(collection) {
  return {
    unavailable: [],
    retrieve: async (query) => {
      appendFileSync(new URL('asked.txt', root), \`\${query}\\n\`);
      if (dieAt() === query) process.exit(1);
      await generateText({ model: language, prompt: query });
      const failed = new URL('apple-failed', root);
      if (query === 'apple' && !existsSync(failed)) {
        writeFileSync(failed, '');
        return { passages: [], failures: new Map([['index', new Error('busy')]]) };
      }
      return {
        passages: (await Array.fromAsync(collection.corpus))
          .map(([id, doc]) => ({
            passage: { id, source: id, content: doc.text },
            score: doc.text.includes(query) ? 2 : 1,
          }))
          .toSorted((a, b) => b.score - a.score),
        failures: new Map(),
      };
    },
  };
}
`,
  );
  await writeFile(join(folder.path, 'die-at'), 'cherry');
  const failed = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.notEqual(failed.exitCode, 0, failed.stdout);
  const kept = await journalAnswers(folder.path);
  await rm(join(folder.path, 'die-at'));

  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  const record = resumedRecord.parse(await speedRecord(folder.path));
  for (const query of ['q1', 'q2']) {
    const answer = kept.get(query);
    assert.ok(answer, query);
    assert.equal(record.latencyMs[query], answer.latencyMs, query);
    assert.equal(record.retries[query], answer.retries, query);
    assert.deepEqual(record.calls[query], answer.calls, query);
  }
  assert.deepEqual(record.retries, { q1: 1, q2: 0, q3: 0 });
  assert.deepEqual(
    Object.values(record.calls).map((calls) => calls.length),
    [2, 1, 1],
  );
});

void test('a process that stopped before its first answer is no segment of the resumed run', async () => {
  await using folder = await root();
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    dyingWords('process.exit(1)'),
  );
  for (const query of ['apple', 'cherry']) {
    await writeFile(join(folder.path, 'die-at'), query);
    const failed = await capricious('run', 'tiny-eval', '--root', folder.path);
    assert.notEqual(failed.exitCode, 0, failed.stdout);
  }
  await rm(join(folder.path, 'die-at'));

  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await asked(folder.path), [
    'apple',
    'apple',
    'banana',
    'cherry',
    'cherry',
  ]);
  const record = resumedRecord.parse(await speedRecord(folder.path));
  assert.deepEqual(
    record.segments.map(({ queries }) => queries),
    [2, 1],
  );
});

void test('a damaged line of the journal of a run is refused in one line that names the file and the line', async () => {
  // Arrange
  await using folder = await root();
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    dyingWords('process.exit(1)'),
  );
  await writeFile(join(folder.path, 'die-at'), 'banana');
  const died = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.notEqual(died.exitCode, 0, died.stdout);
  const [file] = await journalFiles(folder.path);
  if (file === undefined) throw new Error('The run left no journal');
  const journal = join(folder.path, journals, file);
  const damaged = (await readFile(journal, 'utf8')).replace(
    '"kind":"answer"',
    '"kind":"answ"',
  );
  await writeFile(journal, damaged);

  // Act
  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: The stage "run:tiny@test/words" failed: ${journal}:2 is not an entry of the journal\n`,
  );
  assert.equal(await readFile(journal, 'utf8'), damaged);
});

void test('a rerun whose journal holds every answer builds no system, and writes the run file and the speed record from the journal', async () => {
  await using folder = await root();
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    dyingWords('process.exit(1)'),
  );
  // A folder where the run file goes fails its write after every answer.
  const runFile = join(folder.path, 'output/runs/tiny/test/words.txt');
  await mkdir(runFile, { recursive: true });
  const failed = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.notEqual(failed.exitCode, 0, failed.stdout);
  assert.deepEqual(await journaled(folder.path), ['q1', 'q2', 'q3']);
  await rm(runFile, { recursive: true });

  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await built(folder.path), 1);
  assert.deepEqual(await asked(folder.path), ['apple', 'banana', 'cherry']);
  assert.equal(await readFile(runFile, 'utf8'), wordsRun);
  assert.equal(
    z.looseObject({ kind: z.string() }).parse(await speedRecord(folder.path))
      .kind,
    'whole',
  );
  assert.deepEqual(await journalFiles(folder.path), []);
});

void test('a rerun whose journal holds every answer of two processes asks no query, and its speed record reads back with their two segments only', async () => {
  await using folder = await root();
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    dyingWords('process.exit(1)'),
  );
  await writeFile(join(folder.path, 'die-at'), 'banana');
  const died = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.notEqual(died.exitCode, 0, died.stdout);
  await rm(join(folder.path, 'die-at'));
  // A folder where the run file goes fails its write after every answer.
  const runFile = join(folder.path, 'output/runs/tiny/test/words.txt');
  await mkdir(runFile, { recursive: true });
  const failed = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.notEqual(failed.exitCode, 0, failed.stdout);
  await rm(runFile, { recursive: true });
  const builds = await built(folder.path);
  const queries = await asked(folder.path);

  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await built(folder.path), builds);
  assert.deepEqual(await asked(folder.path), queries);
  const record = new SpeedRecord().parse(
    await readFile(
      join(folder.path, 'output/runs/tiny/test/words.json'),
      'utf8',
    ),
  );
  if (record.kind !== 'resumed')
    throw new Error(`The speed record is of the kind ${record.kind}`);
  // Two processes answered the three queries, each one or more.
  assert.deepEqual(
    record.segments.map(({ queries }) => queries).toSorted((a, b) => a - b),
    [1, 2],
  );
});

void test('a run whose code the lock cannot follow deletes the journal that a tracked run of its system left', async () => {
  await using folder = await root();
  const system = join(folder.path, 'src/systems/words.ts');
  await writeFile(system, dyingWords('process.exit(1)'));
  await writeFile(join(folder.path, 'die-at'), 'banana');
  const failed = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.notEqual(failed.exitCode, 0, failed.stdout);
  assert.equal((await journalFiles(folder.path)).length, 1);
  await rm(join(folder.path, 'die-at'));
  await writeFile(
    system,
    dyingWords(
      'process.exit(1)',
      "await import(['node', 'path'].join(':'));\n",
    ),
  );

  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await journalFiles(folder.path), []);
});

void test('the report of a resumed run shows the build and the wall time of each of its segments, and Build and Throughput show the whole runs', async () => {
  await using folder = await root();
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    dyingWords('process.exit(1)'),
  );
  await commitRun(folder.path);
  await git(folder.path, 'tag', 'v1');
  await declareComparison(
    folder.path,
    'words-vs-v1',
    comparison(`{ system: 'words', at: 'v1' }`, `['words']`),
  );
  // A missing output makes the run stage run again.
  await rm(join(folder.path, 'output/runs/tiny/test/words.txt'));
  await writeFile(join(folder.path, 'die-at'), 'banana');
  const failed = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.notEqual(failed.exitCode, 0, failed.stdout);
  await rm(join(folder.path, 'die-at'));

  const result = await capricious(
    'report',
    'words-vs-v1',
    '--root',
    folder.path,
  );

  assert.equal(result.exitCode, 0, result.stderr);
  const html = await readFile(
    join(folder.path, 'output/reports/words-vs-v1.html'),
    'utf8',
  );
  const section = (id: string) =>
    new RegExp(`<section[^>]* id="${id}"[^>]*>([\\s\\S]*?)</section>`).exec(
      html,
    )?.[1] ?? '';
  assert.deepEqual(
    [...html.matchAll(/<section[^>]* id="([^"]+)"/g)]
      .map(([, id]) => id)
      .slice(0, 6),
    ['verdicts', 'build', 'latency', 'cost', 'throughput', 'resumed'],
  );
  assert.ok(
    section('resumed').includes('words was resumed in 2 segments'),
    section('resumed'),
  );
  assert.ok(section('resumed').includes('1 of 2'), section('resumed'));
  assert.ok(section('build').includes('words@v1'), section('build'));
  assert.ok(!section('build').includes('>words<'), section('build'));
});

// words, with each worker's scope disposal written to a file named for its
// thread, and a retrieve that ask(query, signal) answers.
function wordsSystem(ask: string): string {
  return `import { writeFile } from 'node:fs/promises';
import { threadId } from 'node:worker_threads';

export default async function words(collection, scope) {
  scope.defer(() => writeFile(new URL(\`../../disposed-\${threadId}\`, import.meta.url), ''));
  const ask = ${ask};
  return {
    unavailable: [],
    retrieve: async (query, { signal }) => {
      await ask(query, signal);
      return {
        passages: (await Array.fromAsync(collection.corpus))
          .map(([id, doc]) => ({
            passage: { id, source: id, content: doc.text },
            score: doc.text.includes(query) ? 2 : 1,
          }))
          .toSorted((a, b) => b.score - a.score),
        failures: query === 'banana' ? new Map([['words', new Error('no bananas')]]) : new Map(),
      };
    },
  };
}
`;
}

async function disposals(folder: string): Promise<string[]> {
  return Array.fromAsync(glob('disposed-*', { cwd: folder }));
}

void test.each<{ readonly workers: number; readonly concurrency: number }>(
  [
    { workers: 3, concurrency: 1 },
    { workers: 2, concurrency: 2 },
  ],
  ({ workers, concurrency }) =>
    test(`run on ${workers} workers of ${concurrency} queries at once writes the run file of one thread, and its record holds the workers and the concurrency`, async () => {
      await using folder = await root();

      const result = await capricious(
        'run',
        'tiny-eval',
        '--root',
        folder.path,
        '--workers',
        String(workers),
        '--concurrency',
        String(concurrency),
      );

      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(
        await readFile(
          join(folder.path, 'output/runs/tiny/test/words.txt'),
          'utf8',
        ),
        wordsRun,
      );
      const record = z
        .looseObject({
          workers: z.number(),
          concurrency: z.number(),
          latencyMs: z.record(z.string(), z.number()),
        })
        .parse(
          JSON.parse(
            await readFile(
              join(folder.path, 'output/runs/tiny/test/words.json'),
              'utf8',
            ),
          ),
        );
      assert.equal(record.workers, workers);
      assert.equal(record.concurrency, concurrency);
      assert.deepEqual(Object.keys(record.latencyMs).toSorted(), [
        'q1',
        'q2',
        'q3',
      ]);
    }),
);

void test('a query whose answer fails ends a run on workers as it ends a run on one thread, and every worker disposes its system', async () => {
  const runs = await Promise.all(
    ['1', '2'].map(async (workers) => {
      await using folder = await root();
      await writeFile(
        join(folder.path, 'src/systems/words.ts'),
        wordsSystem('async () => {}'),
      );
      const result = await capricious(
        'run',
        'tiny-eval',
        '--root',
        folder.path,
        '--workers',
        workers,
      );
      return {
        ...result,
        disposed: (await disposals(folder.path)).length,
        stderr: result.stderr.replaceAll(folder.path, '<root>'),
      };
    }),
  );

  const [one, two] = runs;
  assert.equal(one?.exitCode, 1, one?.stdout);
  assert.ok(
    one.stderr.includes('words failed on 1 query:\n- q2: words: no bananas'),
    one.stderr,
  );
  assert.equal(two?.exitCode, one.exitCode);
  assert.equal(two.stderr, one.stderr);
  assert.deepEqual([one.disposed, two.disposed], [1, 2]);
});

void test('an error thrown by a retrieve on a worker ends the run with that error, and every worker disposes its system', async () => {
  await using folder = await root();
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    wordsSystem(
      "async (query) => { if (query === 'cherry') throw new Error('the cherry index is gone'); }",
    ),
  );

  const result = await capricious(
    'run',
    'tiny-eval',
    '--root',
    folder.path,
    '--workers',
    '2',
  );

  assert.equal(result.exitCode, 1, result.stdout);
  assert.ok(result.stderr.includes('the cherry index is gone'), result.stderr);
  assert.equal((await disposals(folder.path)).length, 2);
  await assert.rejects(
    readFile(join(folder.path, 'output/runs/tiny/test/words.txt')),
    { code: 'ENOENT' },
  );
});

void test('SIGINT during a run on workers aborts the retrievals of every worker, which each dispose their system, and writes no run file', async () => {
  await using folder = await root();
  // Each retrieve waits until its signal aborts.
  await writeFile(
    join(folder.path, 'src/systems/words.ts'),
    wordsSystem(
      "(query, signal) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))",
    ),
  );
  const child = spawn(
    process.execPath,
    [cli, 'run', 'tiny-eval', '--root', folder.path, '--workers', '3'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const stderr = text(child.stderr);
  const closed = once(child, 'close');
  // The workers are ready once the build is printed. The test reads stdout
  // to its end: a pipe closed early would end the bin on EPIPE.
  const ready: PromiseWithResolvers<void> = Promise.withResolvers();
  let stdout = '';
  child.stdout.on('data', (chunk) => {
    stdout += String(chunk);
    if (stdout.includes('indexed in')) ready.resolve();
  });
  await ready.promise;

  child.kill('SIGINT');
  await closed;

  assert.deepEqual(
    { exitCode: child.exitCode, signalCode: child.signalCode },
    { exitCode: null, signalCode: 'SIGINT' },
    await stderr,
  );
  assert.match(await stderr, /^capricious: The process received SIGINT$/m);
  assert.equal((await disposals(folder.path)).length, 3);
  await assert.rejects(
    readFile(join(folder.path, 'output/runs/tiny/test/words.txt')),
    { code: 'ENOENT' },
  );
});

void test.each(['1', '2'], (workers) =>
  test(`SIGINT while a system that never settles is being built on --workers ${workers} ends the bin by SIGINT and writes no run file`, async (t) => {
    await using folder = await root();
    // A timer keeps the build's process or thread alive until the abort, as
    // the socket of a server that does not answer.
    await writeFile(
      join(folder.path, 'src/systems/words.ts'),
      `export default async function words(collection, scope, snapshot, signal) {
  const waiting = setInterval(() => {}, 1000);
  signal.addEventListener('abort', () => clearInterval(waiting));
  console.log('building');
  await new Promise(() => {});
}
`,
    );
    const child = spawn(
      process.execPath,
      [cli, 'run', 'tiny-eval', '--root', folder.path, '--workers', workers],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    try {
      const stderr = text(child.stderr);
      const closed = once(child, 'close', { signal: t.signal });
      const building: PromiseWithResolvers<void> = Promise.withResolvers();
      let stdout = '';
      child.stdout.on('data', (chunk) => {
        stdout += String(chunk);
        if (stdout.split('building').length > Number(workers))
          building.resolve();
      });
      // A bin that ends before its builds start fails here, not at the limit.
      await Promise.race([building.promise, closed]);

      child.kill('SIGINT');
      await closed;

      assert.deepEqual(
        { exitCode: child.exitCode, signalCode: child.signalCode },
        { exitCode: null, signalCode: 'SIGINT' },
        await stderr,
      );
      assert.match(await stderr, /^capricious: The process received SIGINT$/m);
      await assert.rejects(
        readFile(join(folder.path, 'output/runs/tiny/test/words.txt')),
        { code: 'ENOENT' },
      );
    } finally {
      child.kill('SIGKILL');
    }
  }),
);

// tiny as a collection that no one graded yet: NoGrades of the same
// corpus and queries, and no qrels file.
async function topicsRoot() {
  const folder = await root();
  await writeFile(
    join(folder.path, 'src/collections/tiny.ts'),
    `import { fileURLToPath } from 'node:url';
import { JsonQrelsLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, NoGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  () => new JsonQrelsLayout(),
  new NoGrades(),
  { ignoreIdenticalIds: false, splits: ['test'] },
);
`,
  );
  await rm(join(folder.path, 'data/qrels.json'));
  return folder;
}

void test('a collection of topics, a folder with no qrels file, plans each stage and runs its systems', async () => {
  // Arrange
  await using folder = await topicsRoot();

  // Act
  const planned = await capricious('plan', '--root', folder.path);
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.deepEqual(
    planned.lines
      .filter(Boolean)
      .map((line) => /^(.+?: \w+ \(\w+\))/.exec(line)?.[1]),
    [
      'run:tiny@test/words: run (automatic)',
      'judge:tiny@test/judge: hold (manual)',
      'score:tiny-eval@test: run (automatic)',
    ],
  );
  assert.equal(ran.exitCode, 0, ran.stderr);
  assert.equal(
    await readFile(
      join(folder.path, 'output/runs/tiny/test/words.txt'),
      'utf8',
    ),
    wordsRun,
  );
});

void test("plan's estimate of the judge of a collection of topics pools every pair of the runs as a hole", async () => {
  // Arrange
  await using folder = await topicsRoot();
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.exitCode, 0, ran.stderr);

  // Act
  const result = await capricious('plan', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  // words ranks each of the 3 documents for each of the 3 queries.
  const judge = result.lines.find((line) => line.startsWith('judge:'));
  if (judge === undefined)
    throw new Error(`plan prints no judge stage: ${result.stdout}`);
  assert.match(judge, /; 9 pairs, /);
});

void test('after a judgments file that grades two pairs of q1 in a collection of topics, the judge pools the other seven as holes, and score scores q1 alone on the grades as given', async () => {
  // Arrange
  await using folder = await topicsRoot();
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.exitCode, 0, ran.stderr);
  await writeJudgments(
    folder.path,
    'output/judgments/tiny/test/judge/by-hand.json',
    { q1: { d1: 3, d2: 0 } },
  );

  // Act
  const planned = await capricious('plan', '--root', folder.path);
  const scored = await capricious('score', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(planned.exitCode, 0, planned.stderr);
  const judgeLine = planned.lines.find((line) => line.startsWith('judge:'));
  if (judgeLine === undefined)
    throw new Error(`plan prints no judge stage: ${planned.stdout}`);
  assert.match(judgeLine, /; 7 pairs, /);
  assert.equal(scored.exitCode, 0, scored.stderr);
  const scores = new TrecRes().parse(
    await readFile(
      join(folder.path, 'output/scores/tiny-eval/test/words.txt'),
      'utf8',
    ),
  ).scores;
  const nDcg = scores.get('nDCG@10');
  assert.ok(nDcg, [...scores.keys()].join(', '));
  assert.deepEqual([...nDcg.keys()], ['q1']);
  const filled = await capricious('qrels', 'tiny-eval', '--root', folder.path);
  assert.equal(filled.exitCode, 0, filled.stderr);
  assert.deepEqual(JSON.parse(filled.stdout), { q1: { d1: 3, d2: 0 } });
});

void test('score of a collection of topics that no judge graded yet is refused in one line that names the judgments folder and the judge command', async () => {
  // Arrange
  await using folder = await topicsRoot();
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.exitCode, 0, ran.stderr);

  // Act
  const result = await capricious('score', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: The stage "score:tiny-eval@test" failed: ${relative(process.cwd(), join(folder.path, 'output/judgments/tiny/test/judge'))} holds no grade, and the collection of tiny-eval has no human grade: a score needs one graded query or more; capricious judge tiny-eval grades the pool\n`,
  );
});

// words, which appends a line to <root>/built-words each time it is built.
const markedWords = `import { appendFile } from 'node:fs/promises';

export default async function words(collection) {
  await appendFile(new URL('../../built-words', import.meta.url), 'built\\n');
  return {
    unavailable: [],
    retrieve: async (query) => ({
      passages: (await Array.fromAsync(collection.corpus))
        .map(([id, doc]) => ({
          passage: { id, source: id, content: doc.text },
          score: doc.text.includes(query) ? 2 : 1,
        }))
        .toSorted((a, b) => b.score - a.score),
      failures: new Map(),
    }),
  };
}
`;

void test('run --limit 2 on a collection of topics that no judge graded yet runs each system on the first 2 queries and says nothing is scored', async () => {
  // Arrange
  await using folder = await topicsRoot();
  await writeFile(join(folder.path, 'src/systems/words.ts'), markedWords);

  // Act
  const result = await capricious(
    'run',
    'tiny-eval',
    '--limit',
    '2',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(
    await readFile(join(folder.path, 'built-words'), 'utf8'),
    'built\n',
  );
  assert.deepEqual(result.lines.slice(1), [
    'test: words answered 2 queries, 3 documents deep at most',
    'test: nothing is scored, as none of its first 2 queries is graded',
    '',
  ]);
});

void test('run --limit 2 on a collection of topics whose judge graded only its third query runs each system and says nothing is scored; --limit 3 scores the third', async () => {
  // Arrange
  await using folder = await topicsRoot();
  await writeFile(join(folder.path, 'src/systems/words.ts'), markedWords);
  await writeJudgments(
    folder.path,
    'output/judgments/tiny/test/judge/by-hand.json',
    { q3: { d3: 3 } },
  );

  // Act
  const two = await capricious(
    'run',
    'tiny-eval',
    '--limit',
    '2',
    '--root',
    folder.path,
  );
  const three = await capricious(
    'run',
    'tiny-eval',
    '--limit',
    '3',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(two.exitCode, 0, two.stderr);
  assert.deepEqual(two.lines.slice(1), [
    'test: words answered 2 queries, 3 documents deep at most',
    'test: nothing is scored, as none of its first 2 queries is graded',
    '',
  ]);
  assert.equal(three.exitCode, 0, three.stderr);
  assert.equal(three.lines[1], 'test: means over 1 query');
  assert.equal(
    await readFile(join(folder.path, 'built-words'), 'utf8'),
    'built\nbuilt\n',
  );
});

void test('a CollectionLoader of a folder with no qrels file is refused, and the refusal names the file', async () => {
  // Arrange
  await using folder = await root();
  await rm(join(folder.path, 'data/qrels.json'));

  // Act
  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(result.stderr, /- qrels\.json is missing\n/);
});

void test.each<{ readonly workers: number }>(
  [{ workers: 1 }, { workers: 2 }],
  ({ workers }) =>
    test(`a system run on ${workers} workers gets the topics of a graded collection, with no qrels on them`, async () => {
      // Arrange
      await using folder = await root();
      await writeFile(
        join(folder.path, 'src/systems/words.ts'),
        `import { appendFileSync } from 'node:fs';

export default async function words(collection) {
  appendFileSync(new URL('../../seen.log', import.meta.url), \`\${Object.keys(collection).toSorted().join(',')}\\n\`);
  return {
    unavailable: [],
    retrieve: async () => ({
      passages: [{ passage: { id: 'd1', source: 'd1', content: '' } }],
      failures: new Map(),
    }),
  };
}
`,
      );

      // Act
      const result = await capricious(
        'run',
        'tiny-eval',
        '--root',
        folder.path,
        '--workers',
        String(workers),
      );

      // Assert
      assert.equal(result.exitCode, 0, result.stderr);
      const seen = (await readFile(join(folder.path, 'seen.log'), 'utf8'))
        .split('\n')
        .filter(Boolean);
      assert.equal(seen.length, workers);
      for (const keys of seen)
        assert.equal(keys, 'corpus,ignoreIdenticalIds,queries');
    }),
);

// tiny as a collection of eight one-word queries, split dev (q1 to q3) and
// test (q4 to q8), with words and reverse, which ranks last the document that
// holds the query's word, so its Success@1 is 0. The decision pick holds test
// out, with the confirm given as TypeScript source.
async function declareDecision(folder: string, confirm: string) {
  const words = [
    'apple',
    'banana',
    'cherry',
    'damson',
    'elder',
    'fig',
    'grape',
    'hazel',
  ];
  const lines = (line: (word: string, at: number) => string) =>
    `${words.map((word, at) => line(word, at + 1)).join('\n')}\n`;
  const qrels = (queries: readonly number[]) =>
    `query-id\tcorpus-id\tscore\n${queries.map((at) => `q${at}\td${at}\t1\n`).join('')}`;
  const declared: Record<string, string> = {
    'data/corpus.jsonl': lines(
      (word, at) => `{"_id":"d${at}","title":"","text":"${word} pie"}`,
    ),
    'data/queries.jsonl': lines(
      (word, at) => `{"_id":"q${at}","text":"${word}"}`,
    ),
    'data/qrels/dev.tsv': qrels([1, 2, 3]),
    'data/qrels/test.tsv': qrels([4, 5, 6, 7, 8]),
    'src/collections/tiny.ts': `import { fileURLToPath } from 'node:url';
import { BeirLayout } from '@capricious/collections';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  (split) => new BeirLayout({ split }),
  new HumanGrades({ relevance: 'graded' }),
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
`,
    'src/systems/reverse.ts': `export default async function reverse(collection) {
  return {
    unavailable: [],
    retrieve: async (query) => ({
      passages: (await Array.fromAsync(collection.corpus))
        .map(([id, doc]) => ({
          passage: { id, source: id, content: doc.text },
          score: doc.text.includes(query) ? 1 : 2,
        }))
        .toSorted((a, b) => b.score - a.score),
      failures: new Map(),
    }),
  };
}
`,
    'src/evaluations/tiny-eval.ts': `import { HitRate, NormalizedDcg, ReciprocalRank } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import judge from '../judges/judge.ts';
import words from '../systems/words.ts';
import reverse from '../systems/reverse.ts';

export default {
  collection: tiny,
  systems: { words, reverse },
  depth: 3,
  pool: { depth: 3 },
  judge,
  measures: [new NormalizedDcg({ k: 10 }), new ReciprocalRank(), new HitRate({ k: 1 })],
};
`,
    'src/decisions/pick.ts': decision(confirm),
  };
  for (const [path, text] of Object.entries(declared)) {
    await mkdir(join(folder, path, '..'), { recursive: true });
    await writeFile(join(folder, path), text);
  }
  await rm(join(folder, 'data/qrels.json'));
  return join(folder, 'src/decisions/pick.ts');
}

function decision(
  confirm: string,
  resampled = '{ resamples: 200, seed: 1 }',
): string {
  return `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  selection: 'dev',
  confirm: ${confirm},
  test: ${resampled},
};
`;
}

const unset = `{ splits: ['test'], baseline: 'reverse', rule: { success: ['nDCG@10'], guardrails: [], secondaries: ['RR'] } }`;

// The confirm of words against reverse, or of reverse against words.
function confirmSource(baseline: string, change: string): string {
  return `{ splits: ['test'], baseline: '${baseline}', change: '${change}', rule: { success: ['nDCG@10'], guardrails: [], secondaries: ['RR'] } }`;
}

void test.each<{ readonly rule: string; readonly problem: string }>(
  [
    {
      rule: `{ success: ['MRR'], guardrails: [], secondaries: [] }`,
      problem: 'confirm.rule.success: MRR is not a measure of the evaluation',
    },
    {
      rule: `{ success: [], guardrails: [{ measure: 'S@1', margin: { absolute: 0.1 } }], secondaries: [] }`,
      problem:
        'confirm.rule.guardrails: S@1 is not a measure of the evaluation',
    },
    {
      rule: `{ success: ['nDCG@10'], guardrails: [], secondaries: ['unjudged@3'] }`,
      problem:
        'confirm.rule.secondaries: unjudged@3 is not a measure of the evaluation',
    },
  ],
  ({ rule, problem }) =>
    test(`a decision whose rule names a measure that no measure of its evaluation gives itself is refused: ${problem}`, async () => {
      // Arrange
      await using folder = await root();
      await declareDecision(
        folder.path,
        `{ splits: ['test'], baseline: 'reverse', rule: ${rule} }`,
      );

      // Act
      const result = await capricious('list', '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.ok(
        result.stderr.split('\n').includes(`- ${problem}`),
        result.stderr,
      );
    }),
);

void test("a decision of an evaluation with neither a pool nor a judge plans no judge stage, and confirm scores the held-out split on its collection's qrels", async () => {
  // Arrange
  await using folder = await root();
  await declareDecision(folder.path, confirmSource('reverse', 'words'));
  const evaluation = join(folder.path, 'src/evaluations/tiny-eval.ts');
  await writeFile(
    evaluation,
    (await readFile(evaluation, 'utf8'))
      .replace("import judge from '../judges/judge.ts';\n", '')
      .replace('  pool: { depth: 3 },\n  judge,\n', ''),
  );
  await rm(join(folder.path, 'src/judges'), { recursive: true });

  // Act
  const planned = await capricious('plan', 'pick', '--root', folder.path);
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.deepEqual(
    planned.lines
      .filter((line) => line !== '')
      .map((line) => line.slice(0, line.indexOf(': '))),
    ['run:tiny@test/words', 'run:tiny@test/reverse', 'confirm:pick@test'],
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    result.lines.includes('test: ship, words against reverse'),
    result.stdout,
  );
});

void test('confirm of an evaluation with a judge warns of the unjudged share of each run at the pool depth, and that the judge grades before confirm', async () => {
  // Arrange
  await using folder = await root();
  await declareDecision(folder.path, confirmSource('reverse', 'words'));
  const evaluation = join(folder.path, 'src/evaluations/tiny-eval.ts');
  await writeFile(
    evaluation,
    (await readFile(evaluation, 'utf8')).replace(
      'pool: { depth: 3 }',
      'pool: { depth: 2 }',
    ),
  );

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  const warned =
    'the top holds pairs no one graded; they count as not relevant in this confirmation; capricious judge tiny-eval grades them before confirm';
  assert.equal(
    result.stderr,
    `reverse: Unjudged@2 1 > 0: ${warned}\nwords: Unjudged@2 0.5 > 0: ${warned}\n`,
  );
});

void test('confirm of an evaluation with no judge warns of the unjudged share of each run at its whole depth', async () => {
  // Arrange
  await using folder = await root();
  await declareDecision(folder.path, confirmSource('reverse', 'words'));
  const evaluation = join(folder.path, 'src/evaluations/tiny-eval.ts');
  await writeFile(
    evaluation,
    (await readFile(evaluation, 'utf8'))
      .replace("import judge from '../judges/judge.ts';\n", '')
      .replace('  pool: { depth: 3 },\n  judge,\n', ''),
  );
  await rm(join(folder.path, 'src/judges'), { recursive: true });

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  const warned =
    'the top holds pairs no one graded; they count as not relevant, as tiny-eval declares no judge';
  assert.equal(
    result.stderr,
    `reverse: Unjudged@3 1 > 0: ${warned}\nwords: Unjudged@3 0.6667 > 0: ${warned}\n`,
  );
});

void test('run of an evaluation runs no stage of a split that a decision holds out', async () => {
  // Arrange
  await using folder = await root();
  await declareDecision(folder.path, confirmSource('reverse', 'words'));

  // Act
  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(
    result.lines.filter((line) => /^\w+:\S+: /.test(line)).toSorted(),
    [
      'run:tiny@dev/reverse: done',
      'run:tiny@dev/reverse: running',
      'run:tiny@dev/words: done',
      'run:tiny@dev/words: running',
    ],
  );
});

void test('a comparison of a split that a decision holds out is refused, and the problem names the decision', async () => {
  // Arrange
  await using folder = await root();
  const pick = await declareDecision(
    folder.path,
    confirmSource('reverse', 'words'),
  );
  const file = await declareComparison(
    folder.path,
    'words-vs-reverse',
    `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  design: { kind: 'many-to-one', baseline: 'reverse', changes: ['words'], primary: 'nDCG@10', secondaries: [] },
  test: { resamples: 100, seed: 1 },
  split: 'test',
};
`,
  );

  // Act
  const result = await capricious('list', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: 1 of 1 comparisons do not load\n${file} has 1 problem:\n- split: test is held out by decision pick, ${pick}: only its confirm reads the split's scores\n`,
  );
});

void test('plan holds every stage of a held-out split while the change is not set, and names the leader on the selection split', async () => {
  // Arrange
  await using folder = await root();
  await declareDecision(folder.path, unset);
  const scored = await capricious('score', 'tiny-eval', '--root', folder.path);
  assert.equal(scored.exitCode, 0, scored.stderr);

  // Act
  const result = await capricious('plan', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.lines.filter(Boolean), [
    'confirm:pick@test: blocked (manual): confirm.change is not set; on dev the leader on nDCG@10 is words',
  ]);
});

void test('confirm while the change is not set runs nothing and exits 1 with the line of each blocked confirm stage', async () => {
  // Arrange
  await using folder = await root();
  await declareDecision(folder.path, unset);
  const scored = await capricious('score', 'tiny-eval', '--root', folder.path);
  assert.equal(scored.exitCode, 0, scored.stderr);

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    'capricious: confirm:pick@test: blocked (manual): confirm.change is not set; on dev the leader on nDCG@10 is words\n',
  );
});

void test('a scores file that the trec_eval reader refuses fails the command in one line that names the file and the line, with no stack', async () => {
  // Arrange
  await using folder = await root();
  await declareDecision(folder.path, unset);
  const scored = await capricious('score', 'tiny-eval', '--root', folder.path);
  assert.equal(scored.exitCode, 0, scored.stderr);
  const scores = join(folder.path, 'output/scores/tiny-eval/dev/words.txt');
  // A merge conflict committed in the scores file.
  await writeFile(scores, `<<<<<<< HEAD\n${await readFile(scores, 'utf8')}`);

  // Act
  const result = await capricious('plan', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: ${relative(process.cwd(), scores)}: line 1: a line of trec_eval -q scores has 3 fields, measure query value, not 2: "<<<<<<< HEAD"\n`,
  );
});

void test.each<{
  readonly name: string;
  readonly baseline: string;
  readonly change: string;
  readonly code: number;
  readonly decided: 'ship' | 'dont-ship';
}>(
  [
    {
      name: 'ships',
      baseline: 'reverse',
      change: 'words',
      code: 0,
      decided: 'ship',
    },
    {
      name: 'does not ship',
      baseline: 'words',
      change: 'reverse',
      code: 3,
      decided: 'dont-ship',
    },
  ],
  ({ name, baseline, change, code, decided }) =>
    test(`confirm of a change that ${name} writes the record of the held-out split and exits ${code}`, async () => {
      // Arrange
      await using folder = await root();
      await declareDecision(folder.path, confirmSource(baseline, change));

      // Act
      const result = await capricious('confirm', 'pick', '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, code, result.stderr);
      assert.ok(
        result.lines.includes(
          `test: ${decided}, ${change} against ${baseline}`,
        ),
        result.stdout,
      );
      const record = await readFile(
        join(folder.path, await new DecisionRecords(folder.path).only('pick')),
        'utf8',
      );
      assert.equal(new JsonDecision().parse(record).decision, decided);
      assert.deepEqual(
        z
          .object({
            confirmation: z.object({
              collection: z.string(),
              split: z.string(),
              commit: z.null(),
              foreknowledge: z.array(z.string()),
            }),
          })
          .parse(JSON.parse(record)).confirmation,
        { collection: 'tiny', split: 'test', commit: null, foreknowledge: [] },
      );
      const { queries } = z
        .object({
          confirmation: z.object({
            queries: z.array(z.string().regex(/^[\da-f]{16}$/)),
          }),
        })
        .parse(JSON.parse(record)).confirmation;
      assert.equal(new Set(queries).size, 5);
    }),
);

// The declaration that the tests of a spent split confirm and commit first.
const committedConfirm = `{ splits: ['test'], baseline: 'reverse', change: 'words', rule: { success: ['nDCG@10'], guardrails: [{ measure: 'RR', margin: { absolute: 0.1 } }], secondaries: ['Success@1'] } }`;

// A root whose decision pick confirmed committedConfirm on test, committed.
async function committedPick(folder: string): Promise<string> {
  const pick = await declareDecision(folder, committedConfirm);
  const first = await capricious('confirm', 'pick', '--root', folder);
  assert.equal(first.exitCode, 0, first.stderr);
  await git(folder, 'add', '.');
  await git(folder, 'commit', '--quiet', '--message', 'confirm pick');
  return pick;
}

const spentAtCommit =
  /^capricious: confirm:pick@test: blocked \(manual\): split 'test' of tiny is spent: decision pick confirmed tiny@test at [\da-f]{12}; replace it in confirm\.splits with a new held-out split\n$/;

// The line of a held-out split that the committed record of its declaration
// confirmed.
const confirmedAtCommit =
  /^confirm:pick@test: confirmed at [\da-f]{12} \(output\/decisions\/pick\/test\.[\da-f]{16}\.json\)$/;

void test.each<{ readonly name: string; readonly source: string }>(
  [
    {
      name: 'another margin',
      source: decision(
        committedConfirm.replace('absolute: 0.1', 'absolute: 0.2'),
      ),
    },
    {
      name: 'another success measure',
      source: decision(
        `{ splits: ['test'], baseline: 'reverse', change: 'words', rule: { success: ['Success@1'], guardrails: [{ measure: 'RR', margin: { absolute: 0.1 } }], secondaries: ['nDCG@10'] } }`,
      ),
    },
    {
      name: 'another baseline and change',
      source: decision(
        committedConfirm.replace(
          "baseline: 'reverse', change: 'words'",
          "baseline: 'words', change: 'reverse'",
        ),
      ),
    },
    {
      name: 'another seed',
      source: decision(committedConfirm, '{ resamples: 200, seed: 2 }'),
    },
  ],
  ({ name, source }) =>
    test(`confirm of a decision with ${name} after git holds its record refuses in one line, and writes nothing`, async () => {
      // Arrange
      await using folder = await root();
      const pick = await committedPick(folder.path);
      const path = join(
        folder.path,
        await new DecisionRecords(folder.path).only('pick'),
      );
      const committed = await readFile(path, 'utf8');
      await writeFile(pick, source);

      // Act
      const result = await capricious('confirm', 'pick', '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.match(result.stderr, spentAtCommit);
      assert.equal(await readFile(path, 'utf8'), committed);
    }),
);

void test.each<{ readonly name: string; readonly source: string }>(
  [
    {
      name: 'a comment',
      source: `// Confirmed once, on #8014.\n${decision(committedConfirm)}`,
    },
    {
      name: 'a reflow',
      source: `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  test: { seed: 1, resamples: 200 },
  confirm: {
    rule: {
      secondaries: ['Success@1'],
      guardrails: [
        {
          margin: { absolute: 0.1 },
          measure: 'RR',
        },
      ],
      success: ['nDCG@10'],
    },
    change: 'words',
    baseline: 'reverse',
    splits: ['test'],
  },
  selection: 'dev',
  evaluation,
};
`,
    },
  ],
  ({ name, source }) =>
    test(`confirm of a decision whose file gained ${name} after git holds its record prints the record, and exits 0`, async () => {
      // Arrange
      await using folder = await root();
      const pick = await committedPick(folder.path);
      const path = join(
        folder.path,
        await new DecisionRecords(folder.path).only('pick'),
      );
      const committed = await readFile(path, 'utf8');
      await writeFile(pick, source);

      // Act
      const result = await capricious('confirm', 'pick', '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 0, result.stderr);
      assert.match(result.lines[0] ?? '', confirmedAtCommit);
      assert.equal(await readFile(path, 'utf8'), committed);
    }),
);

void test('confirm of a renamed decision with another declaration refuses the split that git holds a record of', async () => {
  // Arrange
  await using folder = await root();
  const pick = await committedPick(folder.path);
  await rm(pick);
  await writeFile(
    join(folder.path, 'src/decisions/pick-again.ts'),
    decision(committedConfirm, '{ resamples: 200, seed: 2 }'),
  );

  // Act
  const result = await capricious(
    'confirm',
    'pick-again',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(
    result.stderr,
    /^capricious: confirm:pick-again@test: blocked \(manual\): split 'test' of tiny is spent: decision pick confirmed tiny@test at [\da-f]{12}; replace it in confirm\.splits with a new held-out split\n$/,
  );
  await assert.rejects(
    readdir(join(folder.path, 'output/decisions/pick-again')),
    { code: 'ENOENT' },
  );
});

void test('confirm of a second decision on a held-out split that a record on disk confirmed refuses, and names the file', async () => {
  // Arrange
  await using folder = await root();
  await declareDecision(folder.path, confirmSource('reverse', 'words'));
  const first = await capricious('confirm', 'pick', '--root', folder.path);
  assert.equal(first.exitCode, 0, first.stderr);
  await writeFile(
    join(folder.path, 'src/decisions/other.ts'),
    decision(confirmSource('words', 'reverse')),
  );

  // Act
  const result = await capricious('confirm', 'other', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(
    result.stderr,
    /^capricious: confirm:other@test: blocked \(manual\): split 'test' of tiny is spent: decision pick confirmed tiny@test in \S*output\/decisions\/pick\/test\.[\da-f]{16}\.json; replace it in confirm\.splits with a new held-out split\n$/,
  );
  await assert.rejects(readdir(join(folder.path, 'output/decisions/other')), {
    code: 'ENOENT',
  });
});

void test.each<{
  readonly name: string;
  readonly edit: (folder: string) => Promise<void>;
  readonly ran: readonly string[];
}>(
  [
    {
      name: 'an edited change system',
      // reverse now ranks as words does: the same system key, another run.
      edit: (folder) =>
        writeFile(
          join(folder, 'src/systems/reverse.ts'),
          (files['src/systems/words.ts'] ?? '').replace(
            'function words',
            'function reverse',
          ),
        ),
      ran: [],
    },
    {
      // Other data: the split's key differs, and the record of its own
      // declaration shares its queries.
      name: 'another grade in the qrels',
      edit: (folder) =>
        writeFile(
          join(folder, 'data/qrels/test.tsv'),
          'query-id\tcorpus-id\tscore\nq4\td4\t2\nq5\td5\t1\nq6\td6\t1\nq7\td7\t1\nq8\td8\t1\n',
        ),
      ran: [],
    },
  ],
  ({ name, edit, ran }) =>
    test(`confirm after ${name} prints the committed record, writes nothing, and exits as the record decided`, async (t) => {
      // Arrange
      await using folder = await root();
      await declareDecision(folder.path, confirmSource('words', 'reverse'));
      const records = new DecisionRecords(folder.path);
      const path = join(folder.path, await records.confirm('pick', t.signal));
      await git(folder.path, 'add', '.');
      await git(folder.path, 'commit', '--quiet', '--message', 'confirm pick');
      const recorded = await readFile(path, 'utf8');
      await edit(folder.path);

      // Act
      const result = await capricious('confirm', 'pick', '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 3, result.stderr);
      assert.ok(
        result.lines.some((line) => confirmedAtCommit.test(line)),
        result.stdout,
      );
      assert.ok(
        result.lines.includes('test: dont-ship, reverse against words'),
        result.stdout,
      );
      assert.deepEqual(
        result.lines.filter((line) => line.endsWith(': running')).toSorted(),
        ran,
      );
      assert.equal(await readFile(path, 'utf8'), recorded);
    }),
);

void test('confirm of a renamed held-out split of the same queries refuses, and names the record', async () => {
  // Arrange
  await using folder = await root();
  await declareDecision(folder.path, confirmSource('reverse', 'words'));
  const first = await capricious('confirm', 'pick', '--root', folder.path);
  assert.equal(first.exitCode, 0, first.stderr);
  const collection = join(folder.path, 'src/collections/tiny.ts');
  await writeFile(
    collection,
    (await readFile(collection, 'utf8')).replace("'test'", "'holdout'"),
  );
  await writeFile(
    join(folder.path, 'data/qrels/holdout.tsv'),
    await readFile(join(folder.path, 'data/qrels/test.tsv'), 'utf8'),
  );
  await writeFile(
    join(folder.path, 'src/decisions/pick.ts'),
    decision(confirmSource('reverse', 'words').replace("'test'", "'holdout'")),
  );

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(
    result.stderr,
    /^capricious: confirm:pick@holdout: blocked \(manual\): split 'holdout' of tiny is spent: decision pick confirmed tiny@test in \S*output\/decisions\/pick\/test\.[\da-f]{16}\.json; replace it in confirm\.splits with a new held-out split\n$/,
  );
  assert.equal(result.stdout, '');
});

void test('confirm of a decision with another declaration under another outDir refuses the record of the first outDir', async () => {
  // Arrange
  await using folder = await root();
  const pick = await declareDecision(
    folder.path,
    confirmSource('reverse', 'words'),
  );
  const first = await capricious('confirm', 'pick', '--root', folder.path);
  assert.equal(first.exitCode, 0, first.stderr);
  await writeFile(
    join(folder.path, 'capricious.config.ts'),
    "export default { outDir: 'out2' };\n",
  );
  await writeFile(
    pick,
    decision(confirmSource('reverse', 'words'), '{ resamples: 200, seed: 2 }'),
  );

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(
    result.stderr,
    /^capricious: confirm:pick@test: blocked \(manual\): split 'test' of tiny is spent: decision pick confirmed tiny@test in \S*output\/decisions\/pick\/test\.[\da-f]{16}\.json; replace it in confirm\.splits with a new held-out split\n$/,
  );
  await assert.rejects(readdir(join(folder.path, 'out2/decisions')), {
    code: 'ENOENT',
  });
});

void test('confirm of a record that a reset left only in the reflog refuses another declaration', async () => {
  // Arrange
  await using folder = await root();
  const pick = await declareDecision(folder.path, committedConfirm);
  await git(folder.path, 'add', '.');
  await git(folder.path, 'commit', '--quiet', '--message', 'declare pick');
  const first = await capricious('confirm', 'pick', '--root', folder.path);
  assert.equal(first.exitCode, 0, first.stderr);
  await git(folder.path, 'add', '.');
  await git(folder.path, 'commit', '--quiet', '--message', 'confirm pick');
  await git(folder.path, 'reset', '--quiet', '--hard', 'HEAD~1');
  await rm(join(folder.path, 'output'), { recursive: true, force: true });
  await writeFile(
    pick,
    decision(committedConfirm.replace('absolute: 0.1', 'absolute: 0.2')),
  );

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(result.stderr, spentAtCommit);
});

void test('a held-out split added with new documents to a committed decision confirms, and the confirmed split stays confirmed', async () => {
  // Arrange
  await using folder = await root();
  const pick = await committedPick(folder.path);
  const record = join(
    folder.path,
    await new DecisionRecords(folder.path).only('pick'),
  );
  const recorded = await readFile(record, 'utf8');
  const append = async (path: string, text: string) =>
    writeFile(
      join(folder.path, path),
      `${await readFile(join(folder.path, path), 'utf8')}${text}`,
    );
  await append(
    'data/corpus.jsonl',
    '{"_id":"d9","title":"","text":"kiwi pie"}\n{"_id":"d10","title":"","text":"lime pie"}\n',
  );
  await append(
    'data/queries.jsonl',
    '{"_id":"q9","text":"kiwi"}\n{"_id":"q10","text":"lime"}\n',
  );
  await writeFile(
    join(folder.path, 'data/qrels/fresh.tsv'),
    'query-id\tcorpus-id\tscore\nq9\td9\t1\nq10\td10\t1\n',
  );
  const collection = join(folder.path, 'src/collections/tiny.ts');
  await writeFile(
    collection,
    (await readFile(collection, 'utf8')).replace(
      "splits: ['dev', 'test']",
      "splits: ['dev', 'test', 'fresh']",
    ),
  );
  await writeFile(
    pick,
    decision(
      committedConfirm.replace("splits: ['test']", "splits: ['test', 'fresh']"),
    ),
  );

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    result.lines.some((line) => confirmedAtCommit.test(line)),
    result.stdout,
  );
  assert.ok(result.lines.includes('confirm:pick@fresh: done'), result.stdout);
  assert.equal(await readFile(record, 'utf8'), recorded);
  assert.ok(
    result.lines.includes('test: ship, words against reverse'),
    result.stdout,
  );
  assert.ok(
    result.lines.includes('fresh: ship, words against reverse'),
    result.stdout,
  );
});

void test.each<{
  readonly name: string;
  readonly source: string;
  readonly code: number;
}>(
  [
    {
      name: 'the same declaration',
      source: decision(committedConfirm),
      code: 0,
    },
    {
      name: 'another seed',
      source: decision(committedConfirm, '{ resamples: 200, seed: 2 }'),
      code: 1,
    },
  ],
  ({ name, source, code }) =>
    test(`confirm with ${name} on an orphan branch reads the record that another branch committed, and exits ${code}`, async () => {
      // Arrange
      await using folder = await root();
      const pick = await committedPick(folder.path);
      await git(folder.path, 'checkout', '--quiet', '--orphan', 'fresh');
      await rm(join(folder.path, 'output'), { recursive: true, force: true });
      await writeFile(pick, source);

      // Act
      const result = await capricious('confirm', 'pick', '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, code, result.stdout + result.stderr);
      if (code === 0) {
        assert.match(result.lines[0] ?? '', confirmedAtCommit);
        assert.ok(
          result.lines.includes('test: ship, words against reverse'),
          result.stdout,
        );
      } else assert.match(result.stderr, spentAtCommit);
      await assert.rejects(readdir(join(folder.path, 'output/decisions')), {
        code: 'ENOENT',
      });
    }),
);

void test('confirm of a second root of the same repository over the same data is refused by the record that the first root committed', async () => {
  // Arrange
  await using folder = await repository('apps/a', 'apps/b');
  const first = join(folder.path, 'apps/a');
  const second = join(folder.path, 'apps/b');
  await committedPick(first);
  const other = await declareDecision(
    second,
    confirmSource('words', 'reverse'),
  );
  await rm(other);
  await writeFile(
    join(second, 'src/decisions/other.ts'),
    decision(confirmSource('words', 'reverse')),
  );

  // Act
  const result = await capricious('confirm', 'other', '--root', second);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(
    result.stderr,
    /^capricious: confirm:other@test: blocked \(manual\): split 'test' of tiny is spent: decision pick confirmed tiny@test at [\da-f]{12}; replace it in confirm\.splits with a new held-out split\n$/,
  );
});

void test('plan of a decision whose split git holds a record of prints the split as confirmed, and no other stage', async () => {
  // Arrange
  await using folder = await root();
  await committedPick(folder.path);

  // Act
  const result = await capricious('plan', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.lines.filter(Boolean).length, 1, result.stdout);
  assert.match(result.lines[0] ?? '', confirmedAtCommit);
});

// A repository whose roots sit at the given folders, each with the files of
// the tests' root, and node_modules at its top.
async function repository(...roots: readonly string[]) {
  const folder = await temporaryRoot(
    Object.fromEntries(
      roots.flatMap((each) =>
        Object.entries(files).map(([path, text]) => [`${each}/${path}`, text]),
      ),
    ),
  );
  await git(folder.path, 'init', '--quiet');
  return folder;
}

void test('confirm of a second root of the same repository over other data with the same names confirms its own queries', async () => {
  // Arrange
  await using folder = await repository('apps/a', 'apps/b');
  const second = join(folder.path, 'apps/b');
  await committedPick(join(folder.path, 'apps/a'));
  await declareDecision(second, committedConfirm);
  // b's test holds r4 to r8: other queries of other data.
  const queries = join(second, 'data/queries.jsonl');
  await writeFile(
    queries,
    (await readFile(queries, 'utf8')).replaceAll(/"q([4-8])"/g, '"r$1"'),
  );
  await writeFile(
    join(second, 'data/qrels/test.tsv'),
    `query-id\tcorpus-id\tscore\n${[4, 5, 6, 7, 8].map((at) => `r${at}\td${at}\t1\n`).join('')}`,
  );

  // Act
  const result = await capricious('confirm', 'pick', '--root', second);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.lines.includes('confirm:pick@test: done'), result.stdout);
  assert.equal(
    new JsonDecision().parse(
      await readFile(
        join(second, await new DecisionRecords(second).only('pick')),
        'utf8',
      ),
    ).decision,
    'ship',
  );
});

void test('plan of a decision whose record is under a dot outDir prints the split as confirmed', async () => {
  // Arrange
  await using folder = await root();
  await declareDecision(folder.path, committedConfirm);
  await writeFile(
    join(folder.path, 'capricious.config.ts'),
    "export default { outDir: '.out' };\n",
  );
  const first = await capricious('confirm', 'pick', '--root', folder.path);
  assert.equal(first.exitCode, 0, first.stderr);

  // Act
  const result = await capricious('plan', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.lines.filter(Boolean), [
    `confirm:pick@test: confirmed in ${await new DecisionRecords(folder.path, '.out').only('pick')}`,
  ]);
});

void test('plan of a decision whose record git holds under a root of a non-ASCII name prints the split as confirmed at its commit', async () => {
  // Arrange
  await using folder = await repository('apps/évals');
  const first = join(folder.path, 'apps/évals');
  await committedPick(first);
  await rm(join(first, 'output'), { recursive: true, force: true });

  // Act
  const result = await capricious('plan', 'pick', '--root', first);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.lines.filter(Boolean).length, 1, result.stdout);
  assert.match(
    result.lines[0] ?? '',
    /^confirm:pick@test: confirmed at [\da-f]{12} \(apps\/évals\/output\/decisions\/pick\/test\.[\da-f]{16}\.json\)$/,
  );
});

// The canonical JSON of RFC 8785 sorts the keys of each object.
function keysSorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(keysSorted);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([one], [other]) => (one < other ? -1 : 1))
      .map(([key, each]) => [key, keysSorted(each)]),
  );
}

// A root whose committed record of pick holds a key of confirmation that
// this version does not know.
async function committedPickWithExtraKey(folder: string): Promise<void> {
  await declareDecision(folder, committedConfirm);
  const first = await capricious('confirm', 'pick', '--root', folder);
  assert.equal(first.exitCode, 0, first.stderr);
  const path = join(folder, await new DecisionRecords(folder).only('pick'));
  const record = z
    .looseObject({ confirmation: z.looseObject({ digest: z.string() }) })
    .parse(JSON.parse(await readFile(path, 'utf8')));
  const { digest: _, ...confirmation } = record.confirmation;
  const later = {
    ...record,
    confirmation: { ...confirmation, later: true },
  };
  const digest = `sha256:${hash('sha256', JSON.stringify(keysSorted(later)))}`;
  await writeFile(
    path,
    `${JSON.stringify({ ...later, confirmation: { ...later.confirmation, digest } }, null, 2)}\n`,
  );
  await git(folder, 'add', '.');
  await git(folder, 'commit', '--quiet', '--message', 'confirm pick');
}

void test('plan of a decision reads a committed record with a key it does not know as final', async () => {
  // Arrange
  await using folder = await root();
  await committedPickWithExtraKey(folder.path);

  // Act
  const result = await capricious('plan', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.lines.filter(Boolean).length, 1, result.stdout);
  assert.match(result.lines[0] ?? '', confirmedAtCommit);
});

void test('run of an evaluation reads a committed record with a key it does not know, and runs no stage of the confirmed split', async () => {
  // Arrange
  await using folder = await root();
  await committedPickWithExtraKey(folder.path);

  // Act
  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    result.lines.every((line) => !line.includes('@test')),
    result.stdout,
  );
});

void test('confirm of a committed record with a key it does not know fails, and names the commit and the path', async () => {
  // Arrange
  await using folder = await root();
  await committedPickWithExtraKey(folder.path);

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(
    result.stderr,
    /^capricious: [\da-f]{40}:output\/decisions\/pick\/test\.[\da-f]{16}\.json: /,
  );
});

void test('run and plan of a root outside git with a decision whose change is set read the records on disk', async () => {
  // Arrange
  await using folder = await temporaryRoot(files);
  await declareDecision(folder.path, committedConfirm);

  // Act
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  const planned = await capricious('plan', 'pick', '--root', folder.path);

  // Assert
  assert.equal(ran.exitCode, 0, ran.stderr);
  assert.equal(planned.exitCode, 0, planned.stderr);
  assert.ok(
    planned.lines.includes(
      'confirm:pick@test: run (manual): never run, upstream "run:tiny@test/words", upstream "run:tiny@test/reverse"',
    ),
    planned.stdout,
  );
});

void test('confirm after the data changed prints the record that only git holds, runs nothing, and exits as it decided', async () => {
  // Arrange
  await using folder = await root();
  await committedPick(folder.path);
  await rm(join(folder.path, 'output'), { recursive: true, force: true });
  const corpus = join(folder.path, 'data/corpus.jsonl');
  await writeFile(
    corpus,
    `${await readFile(corpus, 'utf8')}{"_id":"d9","title":"","text":"kiwi pie"}\n`,
  );

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(
    result.lines.some((line) => confirmedAtCommit.test(line)),
    result.stdout,
  );
  assert.ok(
    result.lines.includes('test: ship, words against reverse'),
    result.stdout,
  );
  assert.ok(!result.stdout.includes(': running'), result.stdout);
});

void test('repro of the confirm stage of a confirmed split prints the confirmed line', async () => {
  // Arrange
  await using folder = await root();
  await committedPick(folder.path);

  // Act
  const result = await capricious(
    'repro',
    'confirm:pick@test',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.lines.filter(Boolean).length, 1, result.stdout);
  assert.match(result.lines[0] ?? '', confirmedAtCommit);
});

void test('dag of a decision whose split is confirmed draws no stage of the split', async () => {
  // Arrange
  await using folder = await root();
  await committedPick(folder.path);

  // Act
  const result = await capricious('dag', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes('@dev'), result.stdout);
  assert.ok(!result.stdout.includes('@test'), result.stdout);
});

void test('plan --json of a decision whose split is confirmed gives the place of its record', async () => {
  // Arrange
  await using folder = await root();
  await committedPick(folder.path);

  // Act
  const result = await capricious(
    'plan',
    'pick',
    '--json',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  const { steps } = z
    .object({ steps: z.array(z.unknown()) })
    .parse(JSON.parse(result.stdout));
  assert.equal(steps.length, 1, result.stdout);
  const step = z
    .strictObject({
      action: z.literal('confirmed'),
      stage: z.literal('confirm:pick@test'),
      place: z.strictObject({
        kind: z.literal('commit'),
        commit: z.string().regex(/^[\da-f]{40}$/),
        path: z.literal(await new DecisionRecords(folder.path).only('pick')),
      }),
    })
    .safeParse(steps[0]);
  assert.ok(step.success, result.stdout);
});

void test('judge of an evaluation judges no split that a record confirmed', async () => {
  // Arrange
  await using folder = await root();
  await committedPick(folder.path);
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);

  // Act
  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(
    result.lines.filter((line) => line.startsWith('judge:')),
    ['judge:tiny@dev/judge: running', 'judge:tiny@dev/judge: done'],
  );
});

void test('an evaluation over a copy of the collection file runs and scores no held-out split, and a comparison of one is refused', async () => {
  // Arrange
  await using folder = await root();
  const pick = await declareDecision(
    folder.path,
    confirmSource('reverse', 'words'),
  );
  await writeFile(
    join(folder.path, 'src/collections/tiny2.ts'),
    await readFile(join(folder.path, 'src/collections/tiny.ts'), 'utf8'),
  );
  await writeFile(
    join(folder.path, 'src/evaluations/peek.ts'),
    (
      await readFile(join(folder.path, 'src/evaluations/tiny-eval.ts'), 'utf8')
    ).replace("'../collections/tiny.ts'", "'../collections/tiny2.ts'"),
  );

  // Act
  const scored = await capricious('score', 'peek', '--root', folder.path);
  const file = await declareComparison(
    folder.path,
    'peek-at-test',
    `import evaluation from '../evaluations/peek.ts';

export default {
  evaluation,
  design: { kind: 'many-to-one', baseline: 'reverse', changes: ['words'], primary: 'nDCG@10', secondaries: [] },
  test: { resamples: 100, seed: 1 },
  split: 'test',
};
`,
  );
  const compared = await capricious('list', '--root', folder.path);

  // Assert
  assert.equal(scored.exitCode, 0, scored.stderr);
  assert.deepEqual(
    scored.lines.filter((line) => /^score:/.test(line)),
    ['score:peek@dev: running', 'score:peek@dev: done'],
  );
  assert.equal(compared.exitCode, 1, compared.stdout);
  assert.equal(
    compared.stderr,
    `capricious: 1 of 1 comparisons do not load\n${file} has 1 problem:\n- split: test is held out by decision pick, ${pick}: only its confirm reads the split's scores\n`,
  );
});

void test('qrels of a held-out split is refused, as a comparison of it is', async () => {
  // Arrange
  await using folder = await root();
  const pick = await declareDecision(
    folder.path,
    confirmSource('reverse', 'words'),
  );

  // Act
  const result = await capricious(
    'qrels',
    'tiny-eval',
    '--split',
    'test',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    `capricious: ${join(folder.path, 'src/evaluations/tiny-eval.ts')} has 1 problem:\n- split: test is held out by decision pick, ${pick}: only its confirm reads the split's scores\n`,
  );
});

void test('confirm whose rule fails on the held-out scores writes no record', async () => {
  // Arrange
  await using folder = await root();
  // reverse ranks no relevant document first, so its mean Success@1 is 0, and
  // a share of 0 is no margin.
  const pick = await declareDecision(
    folder.path,
    `{ splits: ['test'], baseline: 'reverse', change: 'words', rule: { success: [], guardrails: [{ measure: 'Success@1', margin: { relative: 0.1 } }], secondaries: [] } }`,
  );

  // Act
  const result = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(
    result.stderr,
    new RegExp(
      `^capricious: The stage "confirm:pick@test" failed: ${RegExp.escape(pick)} has 1 problem:\\n- confirm\\.rule: The relative margin of Success@1 `,
      'm',
    ),
  );
  await assert.rejects(readdir(join(folder.path, 'output/decisions')), {
    code: 'ENOENT',
  });
});

// The bytes of each file of the root's output folder and its lock.
async function readOutputs(root: string) {
  const entries = await readdir(join(root, 'output'), {
    recursive: true,
    withFileTypes: true,
  });
  const files: Record<string, string> = {};
  for (const path of entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name)))
    files[relative(root, path)] = await readFile(path, 'base64');
  const lock = await readFile(join(root, 'capricious.lock.json'), 'utf8');
  return { files, lock };
}

// Reports words-vs-v1, words against its run file at the tag v1. Gives the
// file of the comparison and the name of the past run's scores.
async function reportWordsVsV1(folder: string) {
  await commitRun(folder);
  await git(folder, 'tag', 'v1');
  const run = await git(
    folder,
    'rev-parse',
    'v1:output/runs/tiny/test/words.txt',
  );
  const file = await declareComparison(
    folder,
    'words-vs-v1',
    comparison(`{ system: 'words', at: 'v1' }`, `['words']`),
  );
  const reported = await capricious('report', 'words-vs-v1', '--root', folder);
  assert.equal(reported.exitCode, 0, reported.stderr);
  return { file, past: `words@${run.slice(0, 12)}` };
}

void test('prune after a comparison is removed deletes its verdicts, its page and the scores of its past run, which repro leaves and --dry-run lists, and a second prune finds nothing', async () => {
  // Arrange
  await using folder = await root();
  const { file, past } = await reportWordsVsV1(folder.path);
  await rm(file);
  const reproduced = await capricious('repro', '--root', folder.path);
  assert.equal(reproduced.exitCode, 0, reproduced.stderr);
  const before = await readOutputs(folder.path);

  // Act
  const dry = await capricious('prune', '--dry-run', '--root', folder.path);
  const afterDry = await readOutputs(folder.path);
  const pruned = await capricious('prune', '--root', folder.path);
  const after = await readOutputs(folder.path);
  const again = await capricious('prune', '--root', folder.path);

  // Assert
  const lines = [
    'compare:words-vs-v1: delete "output/verdicts/words-vs-v1.json"',
    'compare:words-vs-v1: forget',
    'report:words-vs-v1: delete "output/reports/words-vs-v1.html"',
    'report:words-vs-v1: forget',
    `score:tiny-eval@test:${past}: delete "output/scores/tiny-eval/test/unjudged/${past}.txt"`,
    `score:tiny-eval@test:${past}: delete "output/scores/tiny-eval/test/${past}.txt"`,
    `score:tiny-eval@test:${past}: forget`,
    '',
  ];
  assert.equal(dry.exitCode, 0, dry.stderr);
  assert.deepEqual(dry.lines, lines);
  assert.deepEqual(afterDry, before);
  assert.equal(pruned.exitCode, 0, pruned.stderr);
  assert.deepEqual(pruned.lines, lines);
  const gone = [
    'output/verdicts/words-vs-v1.json',
    'output/reports/words-vs-v1.html',
    `output/scores/tiny-eval/test/unjudged/${past}.txt`,
    `output/scores/tiny-eval/test/${past}.txt`,
  ];
  for (const path of gone) assert.ok(path in before.files, path);
  assert.notEqual(after.lock, before.lock);
  assert.deepEqual(
    after.files,
    Object.fromEntries(
      Object.entries(before.files).filter(([path]) => !gone.includes(path)),
    ),
  );
  assert.equal(again.exitCode, 0, again.stderr);
  assert.equal(again.stdout, 'nothing to prune\n');
});

void test('prune leaves every file of a comparison whose tag is gone and names its blocked stages, and once the tag is back plan shows them up to date', async () => {
  // Arrange
  await using folder = await root();
  const { file, past } = await reportWordsVsV1(folder.path);
  const tagged = (await git(folder.path, 'rev-parse', 'v1')).trim();
  await git(folder.path, 'tag', '--delete', 'v1');
  const before = await readOutputs(folder.path);

  // Act
  const dry = await capricious('prune', '--dry-run', '--root', folder.path);
  const pruned = await capricious('prune', '--root', folder.path);
  const after = await readOutputs(folder.path);
  await git(folder.path, 'tag', 'v1', tagged);
  const plan = await capricious('plan', 'words-vs-v1', '--root', folder.path);

  // Assert
  assert.equal(pruned.exitCode, 0, pruned.stderr);
  assert.deepEqual(after, before);
  const used = 'used by "compare:words-vs-v1"';
  assert.deepEqual(pruned.lines.slice(0, 2), [
    `score:tiny-eval@test:${past}: leave "output/scores/tiny-eval/test/unjudged/${past}.txt": ${used}`,
    `score:tiny-eval@test:${past}: leave "output/scores/tiny-eval/test/${past}.txt": ${used}`,
  ]);
  const blocked = pruned.lines.slice(2).filter(Boolean);
  assert.equal(blocked.length, 2, pruned.stdout);
  for (const [at, stage] of ['compare', 'report'].entries())
    assert.ok(
      blocked[at]?.startsWith(
        `${stage}:words-vs-v1: blocked (automatic): ${file}: `,
      ),
      pruned.stdout,
    );
  assert.equal(dry.stdout, pruned.stdout);
  for (const stage of ['compare', 'report'])
    assert.ok(
      plan.lines.includes(`${stage}:words-vs-v1: skip (automatic): up to date`),
      plan.stdout,
    );
});

// A root whose evaluation dropped its system again after a score of both.
async function dropSystem(folder: string) {
  const evaluation = join(folder, 'src/evaluations/tiny-eval.ts');
  const declared = await readFile(evaluation, 'utf8');
  await writeFile(
    evaluation,
    declared.replace('{ words }', '{ words, again: words }'),
  );
  const scored = await capricious('score', 'tiny-eval', '--root', folder);
  assert.equal(scored.exitCode, 0, scored.stderr);
  await writeFile(evaluation, declared);
}

void test('prune after an evaluation drops a system deletes its scores and keeps its run file and speed record', async () => {
  // Arrange
  await using folder = await root();
  await dropSystem(folder.path);

  // Act
  const dry = await capricious('prune', '--dry-run', '--root', folder.path);
  const pruned = await capricious('prune', '--root', folder.path);

  // Assert
  assert.equal(dry.exitCode, 0, dry.stderr);
  assert.deepEqual(dry.lines, [
    'score:tiny-eval@test: delete "output/scores/tiny-eval/test/again.txt"',
    'score:tiny-eval@test: delete "output/scores/tiny-eval/test/unjudged/again.txt"',
    'run:tiny@test/again: retain "output/runs/tiny/test/again.json"',
    'run:tiny@test/again: retain "output/runs/tiny/test/again.txt"',
    '',
  ]);
  assert.equal(pruned.exitCode, 0, pruned.stderr);
  assert.equal(pruned.stdout, dry.stdout);
  const left = await readOutputs(folder.path);
  assert.deepEqual(Object.keys(left.files).toSorted(), [
    'output/.journal/.gitignore',
    'output/runs/tiny/test/again.json',
    'output/runs/tiny/test/again.txt',
    'output/runs/tiny/test/words.json',
    'output/runs/tiny/test/words.txt',
    'output/scores/tiny-eval/test/unjudged/words.txt',
    'output/scores/tiny-eval/test/words.txt',
  ]);
});

void test('prune on a clone that lacks the run file of a dropped system keeps the entry of its run in the lock', async () => {
  // Arrange
  await using folder = await root();
  await dropSystem(folder.path);
  const first = await capricious('prune', '--root', folder.path);
  assert.equal(first.exitCode, 0, first.stderr);
  for (const file of ['again.txt', 'again.json'])
    await rm(join(folder.path, 'output/runs/tiny/test', file));

  // Act
  const pruned = await capricious('prune', '--root', folder.path);

  // Assert
  assert.equal(pruned.exitCode, 0, pruned.stderr);
  assert.equal(pruned.stdout, 'nothing to prune\n');
  assert.ok('run:tiny@test/again' in (await lockedStages(folder.path)));
});

void test('prune after an evaluation removes its judge deletes the agreement, and no byte of the judgments, the judge checks, the runs, the record of a batch or a journal', async () => {
  // Arrange
  await using folder = await root();
  const batches = [[2], [2], [2]];
  await declareBatches(folder.path, { ...oneRoute, batches });
  const judged = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(judged.exitCode, 0, judged.stderr);
  const checked = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );
  assert.equal(checked.exitCode, 0, checked.stderr);
  await declareBatches(folder.path, {
    ...oneRoute,
    models: ['claude-sonnet-5'],
    batches,
    killedAfter: 2,
  });
  const killed = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  await writeFile(
    join(folder.path, 'src/evaluations/tiny-eval.ts'),
    `import { NormalizedDcg, ReciprocalRank } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import words from '../systems/words.ts';

export default {
  collection: tiny,
  systems: { words },
  depth: 3,
  measures: [new NormalizedDcg({ k: 10 }), new ReciprocalRank()],
};
`,
  );
  await rm(join(folder.path, 'src/judges/judge.ts'));
  const before = await readOutputs(folder.path);

  // Act
  const pruned = await capricious('prune', '--root', folder.path);

  // Assert
  assert.equal(pruned.exitCode, 0, pruned.stderr);
  const retained = (stage: string, outputs: string) =>
    Object.keys(before.files)
      .filter((path) => path.startsWith(`${outputs}/`))
      .toSorted()
      .map((path) => `${stage}: retain "${path}"`);
  assert.deepEqual(pruned.lines, [
    'agreement:tiny@test/judge: delete "output/agreements/tiny/test/judge.json"',
    'agreement:tiny@test/judge: forget',
    ...retained('judge-check:tiny@test/judge', 'output/judge-checks'),
    ...retained('judge:tiny@test/judge', judging.judgments),
    '',
  ]);
  const after = await readOutputs(folder.path);
  const { 'output/agreements/tiny/test/judge.json': agreement, ...paid } =
    before.files;
  assert.notEqual(agreement, undefined);
  assert.deepEqual(after.files, paid);
  for (const path of [judging.journal, judging.record])
    assert.ok(path in after.files, path);
  for (const paidFolder of [judging.judgments, 'output/judge-checks'])
    assert.ok(
      Object.keys(after.files).some((path) =>
        path.startsWith(`${paidFolder}/`),
      ),
      paidFolder,
    );
});

void test('prune after a decision confirmed its held-out split deletes no file', async () => {
  // Arrange
  await using folder = await root();
  await declareDecision(folder.path, confirmSource('reverse', 'words'));
  await declareBatches(folder.path, { ...oneRoute, batches: [[0], [0]] });
  const judged = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(judged.exitCode, 0, judged.stderr);
  const confirmed = await capricious('confirm', 'pick', '--root', folder.path);
  assert.equal(confirmed.exitCode, 0, confirmed.stderr);
  const record = await new DecisionRecords(folder.path).only('pick');
  const before = await readOutputs(folder.path);

  // Act
  const pruned = await capricious('prune', '--root', folder.path);

  // Assert
  assert.equal(pruned.exitCode, 0, pruned.stderr);
  assert.ok(
    pruned.lines.includes(`confirm:pick@test: retain "${record}"`),
    pruned.stdout,
  );
  assert.ok(record in before.files);
  assert.deepEqual(await readOutputs(folder.path), before);
});

void test('prune leaves the page of a removed comparison that was edited after its stage ran, and says modified', async () => {
  // Arrange
  await using folder = await root();
  const { file } = await reportWordsVsV1(folder.path);
  const page = join(folder.path, 'output/reports/words-vs-v1.html');
  await appendFile(page, '<!-- a note -->');
  const edited = await readFile(page, 'utf8');
  await rm(file);

  // Act
  const pruned = await capricious('prune', '--root', folder.path);
  const again = await capricious('prune', '--root', folder.path);

  // Assert
  const modified =
    'report:words-vs-v1: leave "output/reports/words-vs-v1.html": modified';
  assert.equal(pruned.exitCode, 0, pruned.stderr);
  assert.ok(pruned.lines.includes(modified), pruned.stdout);
  assert.equal(await readFile(page, 'utf8'), edited);
  assert.equal(again.stdout, `${modified}\n`);
});

void test('prune of a root with a file that does not load exits 1 and deletes nothing', async () => {
  // Arrange
  await using folder = await root();
  const { file } = await reportWordsVsV1(folder.path);
  await rm(file);
  await declareComparison(folder.path, 'broken', 'export default {};\n');
  const before = await readOutputs(folder.path);

  // Act
  const pruned = await capricious('prune', '--root', folder.path);

  // Assert
  assert.equal(pruned.exitCode, 1, pruned.stdout);
  assert.equal(pruned.stdout, '');
  assert.equal(
    pruned.stderr.split('\n').at(0),
    'capricious: 1 of 1 comparisons do not load',
  );
  assert.deepEqual(await readOutputs(folder.path), before);
});

void test('prune leaves the page of a comparison whose report alone is blocked, and prints its blocked line only', async () => {
  // Arrange
  await using folder = await root();
  const { file } = await reportWordsVsV1(folder.path);
  const speed = 'output/runs/tiny/test/words.json';
  await git(folder.path, 'rm', '--cached', '--quiet', speed);
  await git(folder.path, 'commit', '--quiet', '--message', 'no speed record');
  await git(folder.path, 'tag', '--force', 'v1');
  const before = await readOutputs(folder.path);

  // Act
  const pruned = await capricious('prune', '--root', folder.path);

  // Assert
  assert.equal(pruned.exitCode, 0, pruned.stderr);
  assert.ok('output/reports/words-vs-v1.html' in before.files);
  assert.deepEqual(await readOutputs(folder.path), before);
  const [blocked, ...others] = pruned.lines;
  assert.ok(
    blocked?.startsWith('report:words-vs-v1: blocked (automatic): '),
    `${file}: ${pruned.stdout}`,
  );
  assert.deepEqual(others, ['']);
});

void test('prune after a new outDir keeps the entry of a run that has one of its former files left, and names that file as --dry-run does', async () => {
  // Arrange
  await using folder = await root();
  const first = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(first.exitCode, 0, first.stderr);
  await writeFile(
    join(folder.path, 'capricious.config.ts'),
    "export default { outDir: 'out2' };\n",
  );
  const second = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(second.exitCode, 0, second.stderr);
  await rm(join(folder.path, 'output/runs/tiny/test/words.json'));
  const before = await readOutputs(folder.path);

  // Act
  const dry = await capricious('prune', '--dry-run', '--root', folder.path);
  const pruned = await capricious('prune', '--root', folder.path);

  // Assert
  assert.equal(pruned.exitCode, 0, pruned.stderr);
  assert.equal(
    pruned.stdout,
    'run:tiny@test/words: retain "output/runs/tiny/test/words.txt"\n',
  );
  assert.equal(dry.stdout, pruned.stdout);
  assert.deepEqual(await readOutputs(folder.path), before);
});

// Every automatic stage of a split runs, then the decision pick holds the
// split out: the scores of now and of a past run, the agreement of the judge,
// and the verdicts and the page of a comparison, whose file is then removed.
async function holdOutScoredSplit(folder: string) {
  const pick = await declareDecision(folder, confirmSource('reverse', 'words'));
  const declared = await readFile(pick, 'utf8');
  await rm(pick);
  await declareBatches(folder, { ...oneRoute, batches: [[2], [2]] });
  await commitRun(folder);
  await git(folder, 'tag', 'v1');
  const run = await git(
    folder,
    'rev-parse',
    'v1:output/runs/tiny/test/words.txt',
  );
  const file = await declareComparison(
    folder,
    'words-vs-v1',
    comparison(`{ system: 'words', at: 'v1' }`, `['words']`).replace(
      '  evaluation,',
      "  evaluation,\n  split: 'test',",
    ),
  );
  for (const args of [
    ['score', 'tiny-eval'],
    ['report', 'words-vs-v1'],
    ['judge-check', 'tiny-eval'],
  ]) {
    const made = await capricious(...args, '--root', folder);
    assert.equal(made.exitCode, 0, made.stderr);
  }
  await rm(file);
  await writeFile(pick, declared);
  const past = `words@${run.slice(0, 12)}`;
  const scores = 'output/scores/tiny-eval/test';
  return {
    past,
    // By stage, as prune orders them.
    held: [
      ['agreement:tiny@test/judge', 'output/agreements/tiny/test/judge.json'],
      ['score:tiny-eval@test', `${scores}/reverse.txt`],
      ['score:tiny-eval@test', `${scores}/unjudged/reverse.txt`],
      ['score:tiny-eval@test', `${scores}/unjudged/words.txt`],
      ['score:tiny-eval@test', `${scores}/words.txt`],
      [`score:tiny-eval@test:${past}`, `${scores}/unjudged/${past}.txt`],
      [`score:tiny-eval@test:${past}`, `${scores}/${past}.txt`],
    ] as const,
  };
}

void test('prune retains the scores and the agreement of a split that a decision holds out now and deletes the past scores of its selection split, so its confirm records that the split was scored before', async () => {
  // Arrange
  await using folder = await root();
  const { held } = await holdOutScoredSplit(folder.path);
  const onDev = await declareComparison(
    folder.path,
    'words-vs-v1-on-dev',
    comparison(`{ system: 'words', at: 'v1' }`, `['words']`).replace(
      '  evaluation,',
      "  evaluation,\n  split: 'dev',",
    ),
  );
  const reported = await capricious(
    'report',
    'words-vs-v1-on-dev',
    '--root',
    folder.path,
  );
  assert.equal(reported.exitCode, 0, reported.stderr);
  await rm(onDev);
  const devRun = await git(
    folder.path,
    'rev-parse',
    'v1:output/runs/tiny/dev/words.txt',
  );
  const devPast = `words@${devRun.slice(0, 12)}`;
  const before = await readOutputs(folder.path);

  // Act
  const dry = await capricious('prune', '--dry-run', '--root', folder.path);
  const pruned = await capricious('prune', '--root', folder.path);
  const after = await readOutputs(folder.path);
  const confirmed = await capricious('confirm', 'pick', '--root', folder.path);

  // Assert
  assert.equal(pruned.exitCode, 0, pruned.stderr);
  assert.deepEqual(
    pruned.lines.filter((line) => /^(?:agreement|score):/.test(line)),
    [
      `score:tiny-eval@dev:${devPast}: delete "output/scores/tiny-eval/dev/unjudged/${devPast}.txt"`,
      `score:tiny-eval@dev:${devPast}: delete "output/scores/tiny-eval/dev/${devPast}.txt"`,
      `score:tiny-eval@dev:${devPast}: forget`,
      ...held.map(([stage, path]) => `${stage}: retain "${path}"`),
    ],
  );
  assert.equal(dry.stdout, pruned.stdout);
  const gone = [
    'output/verdicts/words-vs-v1.json',
    'output/reports/words-vs-v1.html',
    'output/verdicts/words-vs-v1-on-dev.json',
    'output/reports/words-vs-v1-on-dev.html',
    `output/scores/tiny-eval/dev/${devPast}.txt`,
    `output/scores/tiny-eval/dev/unjudged/${devPast}.txt`,
  ];
  for (const path of [...held.map(([, path]) => path), ...gone])
    assert.ok(path in before.files, path);
  assert.deepEqual(
    after.files,
    Object.fromEntries(
      Object.entries(before.files).filter(([path]) => !gone.includes(path)),
    ),
  );
  assert.equal(confirmed.exitCode, 0, confirmed.stderr);
  const record: unknown = JSON.parse(
    await readFile(
      join(folder.path, await new DecisionRecords(folder.path).only('pick')),
      'utf8',
    ),
  );
  assert.deepEqual(
    z
      .object({
        confirmation: z.object({ foreknowledge: z.array(z.string()) }),
      })
      .parse(record).confirmation.foreknowledge,
    ['dev', 'test'],
  );
});

void test('prune after the confirm of a split that was scored before deletes its scores and its agreement', async () => {
  // Arrange
  await using folder = await root();
  const { held } = await holdOutScoredSplit(folder.path);
  const confirmed = await capricious('confirm', 'pick', '--root', folder.path);
  assert.equal(confirmed.exitCode, 0, confirmed.stderr);

  // Act
  const pruned = await capricious('prune', '--root', folder.path);

  // Assert
  assert.equal(pruned.exitCode, 0, pruned.stderr);
  const { files: left } = await readOutputs(folder.path);
  for (const [stage, path] of held) {
    assert.ok(
      pruned.lines.includes(`${stage}: delete "${path}"`),
      pruned.stdout,
    );
    assert.ok(!(path in left), path);
  }
  assert.ok((await new DecisionRecords(folder.path).only('pick')) in left);
});

void test.each<{ readonly name: string; readonly args: readonly string[] }>(
  [
    { name: 'prune', args: ['prune'] },
    { name: 'prune --dry-run', args: ['prune', '--dry-run'] },
  ],
  ({ name, args }) =>
    test(`${name} whose files another prune deletes between its plan and its next step prints nothing to prune and exits 0`, async () => {
      // Arrange
      await using folder = await root();
      const { file } = await reportWordsVsV1(folder.path);
      await rm(file);
      const { NODE_OPTIONS: options = '' } = process.env;
      const other = join(folder.path, 'other-prune.mjs');
      // Runs another prune, to its end, once this one has its first plan.
      await writeFile(
        other,
        `import { execFileSync } from 'node:child_process';
import { Pipeline } from '@zukhruf/incremental';

const { planPrune } = Pipeline.prototype;
let planned = false;
Pipeline.prototype.planPrune = async function (...selection) {
  const plan = await planPrune.apply(this, selection);
  if (!planned) {
    planned = true;
    execFileSync(process.execPath, ${JSON.stringify([cli, 'prune', '--root', folder.path])}, {
      env: { ...process.env, NODE_OPTIONS: ${JSON.stringify(options)} },
    });
  }
  return plan;
};
`,
      );

      // Act
      const pruned = await new Command(
        process.execPath,
        [cli, ...args, '--root', folder.path],
        {
          env: { ...process.env, NODE_OPTIONS: `${options} --import=${other}` },
          clock: globalThis,
        },
      ).run();

      // Assert
      assert.equal(pruned.exitCode, 0, pruned.stderr);
      assert.equal(pruned.stderr, '');
      assert.equal(pruned.stdout, 'nothing to prune\n');
      const { files: left } = await readOutputs(folder.path);
      assert.ok(!('output/reports/words-vs-v1.html' in left));
    }),
);
