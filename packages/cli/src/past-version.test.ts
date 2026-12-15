import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  glob,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { devNull } from 'node:os';
import { join, relative } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';

import { ModelPrices } from '@zukhruf/batch';
import { JsonQrelsLayout, TrecRes } from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';
import { Command, ExitError } from '@zukhruf/process';
import { z } from 'zod';

import { JudgmentsFile, UmbrelaJudge } from '@capricious/assessor';

import { CollectionLoader } from './collection-loader.ts';
import { TopicsLoader } from './topics-loader.ts';

const cli = fileURLToPath(new URL('./cli.ts', import.meta.url));
const nodeModules = fileURLToPath(
  new URL('../../../node_modules', import.meta.url),
);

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
import { JsonQrelsLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';
import { CollectionLoader } from '@capricious/cli/collection';

export default new CollectionLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  () => new JsonQrelsLayout(),
  { relevance: 'graded' },
  { ignoreIdenticalIds: false, splits: ['test'] },
);
`,
  'src/judges/judge.ts': `import { UmbrelaJudge } from '@capricious/assessor';

export default { prompt: new UmbrelaJudge(), provider: { provider: 'none', doStartBatch() {} }, model: 'none' };
`,
  'src/systems/words.ts': `export default async function words(collection) {
  return {
    retrieve: async (query) => ({
      passages: [...collection.corpus]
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
  measures: { 'nDCG@10': new NormalizedDcg({ k: 10 }), MRR: new ReciprocalRank() },
};
`,
};

// A many-to-one comparison of tiny-eval, its operands as TypeScript source.
function comparison(baseline: string, changes: string): string {
  return `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  design: { kind: 'many-to-one', baseline: ${baseline}, changes: ${changes}, primary: 'nDCG@10', secondaries: ['MRR'] },
  test: { resamples: 100, seed: 1 },
};
`;
}

// A git repository with no commit yet.
async function root() {
  const folder = await new TemporaryFiles().directory('past-version-', {
    files,
  });
  // The declarations import the workspace's packages, which Node finds
  // through node_modules beside them.
  await symlink(nodeModules, join(folder.path, 'node_modules'), 'junction');
  await git(folder.path, 'init', '--quiet');
  return folder;
}

// Neither the user's nor the system's git config: no hook and no signing.
async function git(folder: string, ...args: string[]): Promise<void> {
  const run = await new Command('git', args, {
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: devNull,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
    clock: globalThis,
    cwd: folder,
  }).run();
  if (run.exitCode !== 0) throw new ExitError(`git ${args[0]}`, run);
}

// The CLI as the bin runs it, in its own process, so its exit code is its own.
async function capricious(...args: string[]) {
  const child = spawn(process.execPath, [cli, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, 'close'),
  ]);
  return { code: child.exitCode, stdout, stderr, lines: stdout.split('\n') };
}

// Runs words and commits its run file, changed first by edit.
async function commitRun(folder: string, edit = (run: string) => run) {
  const ran = await capricious('run', 'tiny-eval', '--root', folder);
  assert.equal(ran.code, 0, ran.stderr);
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
  await commitRun(folder.path);
  const file = await declareComparison(
    folder.path,
    'words-vs-first',
    comparison(`{ system: 'words', at: 'HEAD~1' }`, `['words']`),
  );

  const result = await capricious(
    'compare',
    'words-vs-first',
    '--root',
    folder.path,
  );

  assert.equal(result.code, 1, result.stdout);
  assert.equal(
    result.stderr,
    `words: unjudged@3 0.6667 > 0: the top holds pairs no one graded; run capricious judge tiny-eval\ncapricious: The stage "compare:words-vs-first" failed: ${file}: the revision HEAD~1 has no output/runs/tiny/test/words.txt\n`,
  );
});

// tiny-eval with a second system, new-system, and a comparison of it with its
// own run file at HEAD, committed before any run of it.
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
  measures: { 'nDCG@10': new NormalizedDcg({ k: 10 }), MRR: new ReciprocalRank() },
};
`,
  );
  const file = await declareComparison(
    folder,
    'new-system-vs-head',
    comparison(`{ system: 'new-system', at: 'HEAD' }`, `['new-system']`),
  );
  await git(folder, 'add', 'src');
  await git(folder, 'commit', '--quiet', '--message', 'new-system');
  return file;
}

void test('a run of an evaluation succeeds while a comparison names a revision that lacks its run file', async () => {
  await using folder = await root();
  await declareNewSystem(folder.path);

  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  assert.equal(result.code, 0, result.stderr);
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

void test('a comparison whose revision lacks the run file fails in one line that names the comparison file, the revision and the path', async () => {
  await using folder = await root();
  const file = await declareNewSystem(folder.path);

  const result = await capricious(
    'compare',
    'new-system-vs-head',
    '--root',
    folder.path,
  );

  assert.equal(result.code, 1, result.stdout);
  assert.equal(
    result.stderr,
    `words: unjudged@3 0.6667 > 0: the top holds pairs no one graded; run capricious judge tiny-eval\nnew-system: unjudged@3 0.6667 > 0: the top holds pairs no one graded; run capricious judge tiny-eval\ncapricious: The stage "compare:new-system-vs-head" failed: ${file}: the revision HEAD has no output/runs/tiny/test/new-system.txt\n`,
  );
});

void test('plan shows the stages of a comparison whose revision lacks the run file as blocked, and every other stage as it plans it', async () => {
  await using folder = await root();
  const file = await declareNewSystem(folder.path);

  const result = await capricious('plan', '--root', folder.path);

  assert.equal(result.code, 0, result.stderr);
  // Each line is "<stage>: <action> (<trigger>): <why>".
  const steps = result.lines
    .filter(Boolean)
    .map((line) => /^(.+?: \w+ \(\w+\))/.exec(line)?.[1]);
  assert.deepEqual(steps, [
    'run:tiny@test/words: run (automatic)',
    'run:tiny@test/new-system: run (automatic)',
    'judge:tiny@test/judge: hold (manual)',
    'judge-check:tiny@test/judge: hold (manual)',
    'agreement:tiny@test/judge: blocked (automatic)',
    'score:tiny-eval@test: run (automatic)',
    'compare:new-system-vs-head: blocked (automatic)',
    'report:new-system-vs-head: blocked (automatic)',
  ]);
  const reason = `${file}: the revision HEAD has no output/runs/tiny/test/new-system.txt`;
  assert.deepEqual(
    result.lines.filter((line) => line.includes(': blocked (')),
    [
      `agreement:tiny@test/judge: blocked (automatic): no judge-check yet, ${relative(process.cwd(), join(folder.path, 'output/judge-checks/tiny/test/judge'))} does not exist: run capricious judge-check tiny-eval`,
      `compare:new-system-vs-head: blocked (automatic): ${reason}`,
      `report:new-system-vs-head: blocked (automatic): ${reason}`,
    ],
  );
});

void test('a comparison whose revision gains the run file compares it', async () => {
  await using folder = await root();
  await declareNewSystem(folder.path);
  const compare = () =>
    capricious('compare', 'new-system-vs-head', '--root', folder.path);
  const blocked = await compare();
  assert.equal(blocked.code, 1, blocked.stdout);

  await commitRun(folder.path);
  const result = await compare();

  assert.equal(result.code, 0, result.stderr);
  assert.ok(
    result.lines.includes(
      'new-system against new-system@HEAD: unchanged (3 of 3 queries tied on every measure)',
    ),
    result.stdout,
  );
});

type Version = {
  readonly name: string;
  readonly committed: (run: string) => string;
  readonly line: RegExp;
};

void test.each<Version>(
  [
    {
      name: 'the same run file prints unchanged',
      committed: (run) => run,
      line: /^words against words@HEAD: unchanged \(3 of 3 queries tied on every measure\)$/,
    },
    {
      name: 'a run file that ranks one query apart prints the gate',
      committed: d1LastForQ1,
      line: /^words against words@HEAD: gate closed, family of 1$/,
    },
  ],
  ({ name, committed, line }) =>
    test(`a system compared with its version at HEAD: ${name}`, async () => {
      await using folder = await root();
      await commitRun(folder.path, committed);
      await declareComparison(
        folder.path,
        'words-vs-head',
        comparison(`{ system: 'words', at: 'HEAD' }`, `['words']`),
      );

      const result = await capricious(
        'compare',
        'words-vs-head',
        '--root',
        folder.path,
      );

      assert.equal(result.code, 0, result.stderr);
      assert.ok(
        result.lines.some((each) => line.test(each)),
        result.stdout,
      );
    }),
);

void test('a past run is scored with the judgments added after its commit', async () => {
  await using folder = await root();
  await commitRun(folder.path);
  // A judge grades a hole of q1, the third document that words ranks.
  const { collection } = await new CollectionLoader(
    new DirFileSystem(join(folder.path, 'data')),
    () => new JsonQrelsLayout(),
    { relevance: 'graded' },
    { ignoreIdenticalIds: false, splits: ['test'] },
  ).load('test');
  const judge = new UmbrelaJudge();
  // The model of the root's judge, which declares no settings.
  const model = { model: 'none', settings: {} };
  await new JudgmentsFile(
    join(folder.path, 'output/judgments/tiny/test/judge/later.json'),
  ).write({
    id: 'later',
    judge: { ...model, prompt: judge.prompt },
    qrels: new Map([
      [
        'q1',
        new Map(
          judge
            .prompts(collection, [{ query: 'q1', document: 'd3' }], model)
            .map(({ document, request }) => [
              document,
              { grade: 3 as const, request },
            ]),
        ),
      ],
    ]),
    failed: [],
    usage: { calls: 1, inputTokens: 0, outputTokens: 0, cost: 0 },
  });
  await declareComparison(
    folder.path,
    'words-vs-head',
    comparison(`{ system: 'words', at: 'HEAD' }`, `['words']`),
  );

  const result = await capricious(
    'compare',
    'words-vs-head',
    '--root',
    folder.path,
  );

  assert.equal(result.code, 0, result.stderr);
  const [past, ...others] = await Array.fromAsync(
    glob('output/scores/tiny-eval/test/words@*.txt', { cwd: folder.path }),
  );
  assert.ok(past !== undefined && others.length === 0, `${past} ${others}`);
  const nDcgOfQ1 = async (path: string) =>
    new TrecRes()
      .parse(await readFile(join(folder.path, path), 'utf8'))
      .scores.get('nDCG@10')
      ?.get('q1');
  const today = await nDcgOfQ1('output/scores/tiny-eval/test/words.txt');
  // d1, the one document of q1 that people graded, is first: 1 on their
  // grades alone.
  assert.ok(today !== undefined && today < 1, `${today}`);
  assert.equal(await nDcgOfQ1(past), today);
});

void test('a comparison with HEAD stays up to date when HEAD moves with the same run file, and is stale when HEAD holds another run file', async () => {
  await using folder = await root();
  await commitRun(folder.path);
  await declareComparison(
    folder.path,
    'words-vs-head',
    comparison(`{ system: 'words', at: 'HEAD' }`, `['words']`),
  );
  const compare = () =>
    capricious('compare', 'words-vs-head', '--root', folder.path);
  const first = await compare();
  assert.equal(first.code, 0, first.stderr);

  await git(folder.path, 'commit', '--quiet', '--allow-empty', '-m', 'next');
  const moved = await compare();
  await commitRun(folder.path, d1LastForQ1);
  const changed = await compare();

  assert.equal(moved.code, 0, moved.stderr);
  assert.ok(
    moved.lines.some((line) =>
      line.startsWith('compare:words-vs-head: up to date'),
    ),
    moved.stdout,
  );
  assert.equal(changed.code, 0, changed.stderr);
  assert.ok(
    changed.lines.includes('compare:words-vs-head: done'),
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
  await declareComparison(
    folder.path,
    'words-vs-head',
    comparison(`{ system: 'words', at: 'HEAD' }`, `['words']`),
  );

  const result = await capricious(
    'compare',
    'words-vs-head',
    '--root',
    folder.path,
  );

  assert.equal(result.code, 1, result.stdout);
  assert.match(
    result.stderr,
    new RegExp(
      `^${RegExp.escape('words: unjudged@3 0.6667 > 0: the top holds pairs no one graded; run capricious judge tiny-eval')}\\ncapricious: The stage "score:tiny-eval@test:words@[0-9a-f]{12}" failed: HEAD:output/runs/tiny/test/words\\.txt: ${RegExp.escape('Line 1 of the TREC run has 6 fields or more, query iteration document rank score name, not 2: "<<<<<<< HEAD"')}\\n$`,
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
      baseline: `{ system: 'other', at: 'HEAD' }`,
      changes: `['words']`,
      problem: 'design.baseline: other is not a system of the evaluation',
    },
    {
      name: 'a change that is the baseline by label',
      baseline: `{ system: 'words', at: 'HEAD' }`,
      changes: `[{ system: 'words', at: 'HEAD' }]`,
      problem:
        'design.changes: holds the baseline words@HEAD: a change is compared with the baseline',
    },
    {
      name: 'a label named twice',
      baseline: `'words'`,
      changes: `[{ system: 'words', at: 'HEAD' }, { system: 'words', at: 'HEAD' }]`,
      problem: 'design.changes: names words@HEAD twice',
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

      assert.equal(result.code, 1, result.stdout);
      assert.ok(
        result.stderr.split('\n').includes(`- ${problem}`),
        result.stderr,
      );
    }),
);

// tiny-eval's judge, its prompt the source given, with Anthropic's batch API
// id and a fake batch API that writes each batch it starts into provider.log
// at the root, sends nothing, and answers the request of id i with the score
// scores[i % scores.length] for 10 input tokens and 1 output token.
// @zukhruf/batch prices the results from genai-prices' bundled data, and the
// file fails any fetch in the bin's process, so no test reaches the network.
async function declareJudge(
  folder: string,
  model: string,
  { prompt, scores }: { readonly prompt: string; readonly scores: number[] },
): Promise<string> {
  const file = join(folder, 'src/judges/judge.ts');
  await writeFile(
    file,
    `import { appendFileSync } from 'node:fs';
import { RubricJudge, UmbrelaJudge } from '@capricious/assessor';

globalThis.fetch = async (url) => {
  throw new TypeError(\`this test reaches no network: \${url}\`);
};

const started = [];
const scores = ${JSON.stringify(scores)};

export default {
  prompt: ${prompt},
  provider: {
    specificationVersion: 'v4',
    provider: 'anthropic.batch',
    supportedUrls: {},
    async doStartBatch({ requests }) {
      appendFileSync(new URL('../../provider.log', import.meta.url), 'batch\\n');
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
            content: [{ type: 'text', text: JSON.stringify({ score: scores[Number(id) % scores.length] }) }],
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
  },
  model: ${JSON.stringify(model)},
};
`,
  );
  return file;
}

// UMBRELA's judge, which the fake answers 2 for each pair.
const umbrela = { prompt: 'new UmbrelaJudge()', scores: [2] };

void test('judge refuses a model that genai-prices has no price for in one line that names the model and its provider, and asks the provider for no batch', async () => {
  await using folder = await root();
  await declareJudge(folder.path, 'fake-judge', umbrela);

  const result = await capricious('judge', 'tiny-eval', '--root', folder.path);

  assert.equal(result.code, 1, result.stdout);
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

void test('judge after one passage of the collection changed grades only the pairs of that passage, and keeps every other grade', async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);
  const first = await capricious('judge', 'tiny-eval', '--root', folder.path);
  assert.equal(first.code, 0, first.stderr);
  const corpus = join(folder.path, 'data/corpus.jsonl');
  await writeFile(
    corpus,
    (await readFile(corpus, 'utf8')).replace('cherry tart', 'cherry pie'),
  );

  // Act
  const second = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(second.code, 0, second.stderr);
  // People graded one document of each query; d3 is a hole of q1 and of q2.
  assert.ok(
    second.lines.includes('9 pairs: 7 judged, 2 to grade'),
    second.stdout,
  );
  assert.match(
    second.stderr,
    /: 2 judged pairs are holes again, as their query, their passage, or the judge's model, settings, prompt or grades changed since they were graded, the first query q1 and document d3; capricious judge tiny-eval grades them\n/,
  );
  const filled = await capricious('qrels', 'tiny-eval', '--root', folder.path);
  assert.equal(filled.code, 0, filled.stderr);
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
  assert.equal(first.code, 0, first.stderr);
  await declareJudge(folder.path, 'claude-sonnet-5', umbrela);

  // Act
  const second = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(second.code, 0, second.stderr);
  // People graded one document of each query, and no judge grade holds.
  assert.ok(
    second.lines.includes('9 pairs: 3 judged, 6 to grade'),
    second.stdout,
  );
  assert.match(
    second.stderr,
    /: 6 judged pairs are holes again, as their query, their passage, or the judge's model, settings, prompt or grades changed since they were graded, the first query q1 and document d\d; capricious judge tiny-eval grades them\n/,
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
  assert.equal(result.code, 0, result.stderr);
  assert.ok(
    result.lines.includes('agreement:tiny@test/judge: done'),
    result.stdout,
  );
  // People graded d1 2, d2 2 and d3 1, and the fake judge answers 2 for each:
  // against a judge of one grade, kappa and alpha are 0.
  assert.ok(
    result.lines.includes(
      '3 pairs: quadratic kappa 0.0000, ordinal alpha 0.0000; kappa at relevance level 1 none, 2 0.0000, 3 none',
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

void test('judge-check of a pool that holds no pair that people graded checks nothing, and writes an agreement of kind no-pairs', async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', umbrela);
  // words ranks the document of the query's word first, and the pool takes
  // only that one; people graded another document of each query.
  await writeFile(
    join(folder.path, 'data/qrels.json'),
    '{"q1":{"d2":2},"q2":{"d3":2},"q3":{"d1":1}}\n',
  );
  await writeFile(
    join(folder.path, 'src/evaluations/tiny-eval.ts'),
    files['src/evaluations/tiny-eval.ts']!.replace(
      'pool: { depth: 3 }',
      'pool: { depth: 1 }',
    ),
  );

  // Act
  const result = await capricious(
    'judge-check',
    'tiny-eval',
    '--root',
    folder.path,
  );

  // Assert
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.lines.includes('0 pairs to grade'), result.stdout);
  assert.ok(
    result.lines.includes('agreement:tiny@test/judge: done'),
    result.stdout,
  );
  assert.deepEqual(
    JSON.parse(
      await readFile(
        join(folder.path, 'output/agreements/tiny/test/judge.json'),
        'utf8',
      ),
    ),
    { kind: 'no-pairs' },
  );
  await assert.rejects(readFile(join(folder.path, 'provider.log')), {
    code: 'ENOENT',
  });
});

// A host's own rubric on 0 to 2.
const rubric = {
  prompt:
    "new RubricJudge({ template: 'Query: {query} Passage: {passage} Answer 0, 1 or 2.', grades: [0, 1, 2] })",
  scores: [0, 1, 2, 3],
};

void test("judge with a RubricJudge on 0 to 2 counts each of its grades, fails a reply of 3, and its judgments fill the graded collection's holes as given", async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', rubric);

  // Act
  const judged = await capricious('judge', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(judged.code, 0, judged.stderr);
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
  const judgments = await new JudgmentsFile(path!).read();
  assert.deepEqual(
    [...judgments.qrels.values()]
      .flatMap((documents) => [...documents.values()])
      .map(({ grade }) => grade)
      .toSorted(),
    [0, 0, 1, 1, 2],
  );
  assert.equal(judgments.failed.length, 1);
  const filled = await capricious('qrels', 'tiny-eval', '--root', folder.path);
  assert.equal(filled.code, 0, filled.stderr);
  // The three grades of people, and the five of the judge: the failed pair
  // stays a hole.
  const qrels = z
    .record(z.string(), z.record(z.string(), z.int()))
    .parse(JSON.parse(filled.stdout));
  assert.deepEqual(
    Object.values(qrels)
      .flatMap((documents) => Object.values(documents))
      .toSorted(),
    [0, 0, 1, 1, 1, 2, 2, 2],
  );
});

void test("an evaluation whose binary collection's relevance level is a grade its judge cannot give is refused in one line that names the level and the judge's grades", async () => {
  // Arrange
  await using folder = await root();
  await declareJudge(folder.path, 'claude-haiku-5-5', rubric);
  await writeFile(
    join(folder.path, 'src/collections/tiny.ts'),
    files['src/collections/tiny.ts']!.replace(
      "{ relevance: 'graded' }",
      "{ relevance: 'binary', relevanceLevel: 3 }",
    ),
  );

  // Act
  const result = await capricious('qrels', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.code, 1, result.stdout);
  assert.match(
    result.stderr,
    /\n- collection\.scale\.relevanceLevel: is 3, not a grade of the judge above its least: 1, 2\n/,
  );
});

void test('a judgments file of the format before each grade kept its request is refused in one line that names the file and its first bare grade', async () => {
  // Arrange
  await using folder = await root();
  const old = join(folder.path, 'output/judgments/tiny/test/judge/old.json');
  await mkdir(join(folder.path, 'output/judgments/tiny/test/judge'), {
    recursive: true,
  });
  await writeFile(
    old,
    JSON.stringify({
      id: 'old',
      snapshot: 'a snapshot',
      judge: { model: 'none', settings: {}, prompt: 'none' },
      qrels: { q1: { d3: 3 } },
      failed: [],
      usage: { calls: 1, inputTokens: 0, outputTokens: 0, cost: 0 },
    }),
  );

  // Act
  const result = await capricious('qrels', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.code, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: ${relative(process.cwd(), old)} is not a judgments file: qrels.q1.d3: the bare grade 3 of a file written before each grade kept the SHA-256 of its request; migrate the file, or move it out of its folder and judge its pairs again\n`,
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

void test('run writes the run file in the system order and beside it the speed record: the build, the workers, the concurrency, the wall time and one time of retrieve per query, in ms, and the model calls of the build and of each query, none for a system that records none', async () => {
  await using folder = await root();

  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  assert.equal(result.code, 0, result.stderr);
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
      build: z.strictObject({
        replayed: z.literal(false),
        latencyMs: z.number(),
        calls: z.array(z.unknown()),
      }),
      workers: z.number(),
      concurrency: z.number(),
      wallMs: z.number(),
      latencyMs: z.record(z.string(), z.number()),
      calls: z.record(z.string(), z.array(z.unknown())),
    })
    .parse(JSON.parse(text));
  // The keys of the record in the order it writes them.
  assert.deepEqual(
    [...text.matchAll(/^ {2}"(\w+)":/gm)].map(([, key]) => key),
    ['build', 'workers', 'concurrency', 'wallMs', 'latencyMs', 'calls'],
  );
  const { build, workers, concurrency, wallMs, latencyMs, calls } = record;
  assert.deepEqual(build.calls, []);
  assert.deepEqual(calls, { q1: [], q2: [], q3: [] });
  assert.ok(build.latencyMs >= 0, `${build.latencyMs}`);
  assert.equal(workers, 1);
  assert.equal(concurrency, 1);
  assert.ok(wallMs > 0, `${wallMs}`);
  assert.deepEqual(Object.keys(latencyMs).toSorted(), ['q1', 'q2', 'q3']);
  for (const ms of Object.values(latencyMs))
    assert.ok(ms >= 0 && ms <= wallMs, `${ms} of ${wallMs}`);
});

void test('a new speed record stales the report and not the scores', async () => {
  await using folder = await root();
  await commitRun(folder.path);
  await declareComparison(
    folder.path,
    'words-vs-head',
    comparison(`{ system: 'words', at: 'HEAD' }`, `['words']`),
  );
  const report = () =>
    capricious('report', 'words-vs-head', '--root', folder.path);
  const first = await report();
  assert.equal(first.code, 0, first.stderr);
  const path = join(folder.path, 'output/runs/tiny/test/words.json');
  const before = await readFile(path, 'utf8');

  // An edit of the record changes run's output, so the engine runs it again
  // and writes a record of new times beside the same run file.
  await writeFile(path, before.replace(/"wallMs": [\d.]+/, '"wallMs": 1'));
  const second = await report();

  assert.equal(second.code, 0, second.stderr);
  assert.notEqual(await readFile(path, 'utf8'), before);
  assert.ok(
    second.lines.some((line) =>
      line.startsWith('score:tiny-eval@test: up to date'),
    ),
    second.stdout,
  );
  assert.ok(second.lines.includes('report:words-vs-head: done'), second.stdout);
});

void test('the report shows the build, the latency, the cost and the throughput of each run beside its verdicts', async () => {
  await using folder = await root();
  await commitRun(folder.path);
  await declareComparison(
    folder.path,
    'words-vs-head',
    comparison(`{ system: 'words', at: 'HEAD' }`, `['words']`),
  );

  const result = await capricious(
    'report',
    'words-vs-head',
    '--root',
    folder.path,
  );

  assert.equal(result.code, 0, result.stderr);
  const html = await readFile(
    join(folder.path, 'output/reports/words-vs-head.html'),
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

void test('a revision with the run file and no speed record blocks the report with an error that names the revision, the path and the command, and compares', async () => {
  await using folder = await root();
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.code, 0, ran.stderr);
  await git(folder.path, 'add', 'output/runs/tiny/test/words.txt');
  await git(folder.path, 'commit', '--quiet', '--message', 'run file only');
  await declareComparison(
    folder.path,
    'words-vs-head',
    comparison(`{ system: 'words', at: 'HEAD' }`, `['words']`),
  );

  const result = await capricious(
    'report',
    'words-vs-head',
    '--root',
    folder.path,
  );

  assert.equal(result.code, 1, result.stdout);
  assert.ok(
    result.lines.includes('compare:words-vs-head: done'),
    result.stdout,
  );
  assert.ok(
    result.stderr.endsWith(
      'capricious: The stage "report:words-vs-head" failed: the revision HEAD has no output/runs/tiny/test/words.json: report reads the speed record of each run, which capricious run tiny-eval writes beside its run file; a past revision needs it committed with its run file\n',
    ),
    result.stderr,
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
    values: [...collection.corpus.values()].map(({ text }) => text),
  });
  return {
    retrieve: async (query) => {
      await setTimeout(query === 'apple' ? 20 : 1);
      await generateText({ model: language, prompt: query });
      await embed({ model: embedding('mock', 'mock-' + query, 7), value: query });
      return {
        passages: [...collection.corpus]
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

      assert.equal(result.code, 0, result.stderr);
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
          [
            ['q1', 'apple'],
            ['q2', 'banana'],
            ['q3', 'cherry'],
          ].map(([query, text]) => [
            query,
            [
              { requestModel: 'gpt-4o-mini', usage: answer },
              {
                requestModel: `mock-${text}`,
                usage: { input: 7, output: 0, cachedInput: 0 },
              },
            ],
          ]),
        ),
      );
    }),
);

void test("the report's cost shows the model calls of each run's queries and the price of those whose model has one", async () => {
  await using folder = await root();
  await writeFile(join(folder.path, 'src/systems/words.ts'), aiWords);
  await commitRun(folder.path);
  await declareComparison(
    folder.path,
    'words-vs-head',
    comparison(`{ system: 'words', at: 'HEAD' }`, `['words']`),
  );

  const result = await capricious(
    'report',
    'words-vs-head',
    '--root',
    folder.path,
  );

  assert.equal(result.code, 0, result.stderr);
  const html = await readFile(
    join(folder.path, 'output/reports/words-vs-head.html'),
    'utf8',
  );
  const cost = /<section[^>]* id="cost"[^>]*>([\s\S]*?)<\/section>/.exec(html);
  assert.ok(cost?.[1], html);
  for (const cell of ['model calls', 'input tokens', '(3 of 6 calls)'])
    assert.ok(cost[1].includes(cell), `${cell} in ${cost[1]}`);
});

void test('a past speed record of the format before it held model calls reads as a run of no model call', async () => {
  await using folder = await root();
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.code, 0, ran.stderr);
  const path = join(folder.path, 'output/runs/tiny/test/words.json');
  const { build, calls, ...older } = z
    .looseObject({
      build: z.looseObject({ calls: z.array(z.unknown()) }),
      calls: z.unknown(),
    })
    .parse(JSON.parse(await readFile(path, 'utf8')));
  const { calls: buildCalls, ...olderBuild } = build;
  assert.deepEqual(buildCalls, []);
  assert.ok(calls);
  await writeFile(path, JSON.stringify({ ...older, build: olderBuild }));
  await git(folder.path, 'add', 'output/runs');
  await git(folder.path, 'commit', '--quiet', '--message', 'older record');
  await declareComparison(
    folder.path,
    'words-vs-head',
    comparison(`{ system: 'words', at: 'HEAD' }`, `['words']`),
  );

  const result = await capricious(
    'report',
    'words-vs-head',
    '--root',
    folder.path,
  );

  assert.equal(result.code, 0, result.stderr);
  assert.ok(
    (
      await readFile(
        join(folder.path, 'output/reports/words-vs-head.html'),
        'utf8',
      )
    ).includes('made no model call'),
  );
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
    retrieve: async (query, { signal }) => {
      await ask(query, signal);
      return {
        passages: [...collection.corpus]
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

      assert.equal(result.code, 0, result.stderr);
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
  assert.equal(one?.code, 1, one?.stdout);
  assert.ok(
    one?.stderr.includes('words failed on 1 queries:\n- q2: words: no bananas'),
    one?.stderr,
  );
  assert.equal(two?.code, one?.code);
  assert.equal(two?.stderr, one?.stderr);
  assert.deepEqual([one?.disposed, two?.disposed], [1, 2]);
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

  assert.equal(result.code, 1, result.stdout);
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
  const ready = Promise.withResolvers<void>();
  let stdout = '';
  child.stdout.on('data', (chunk) => {
    stdout += String(chunk);
    if (stdout.includes('indexed in')) ready.resolve();
  });
  await ready.promise;

  child.kill('SIGINT');
  await closed;

  assert.equal(child.exitCode, 130, await stderr);
  assert.equal((await disposals(folder.path)).length, 3);
  await assert.rejects(
    readFile(join(folder.path, 'output/runs/tiny/test/words.txt')),
    { code: 'ENOENT' },
  );
});

// tiny as a collection that no one graded yet: a TopicsLoader of the same
// corpus and queries, and no qrels file.
async function topicsRoot() {
  const folder = await root();
  await writeFile(
    join(folder.path, 'src/collections/tiny.ts'),
    `import { fileURLToPath } from 'node:url';
import { JsonQrelsLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';
import { TopicsLoader } from '@capricious/cli/collection';

export default new TopicsLoader(
  new DirFileSystem(fileURLToPath(new URL('../../data', import.meta.url))),
  () => new JsonQrelsLayout(),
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
  assert.equal(planned.code, 0, planned.stderr);
  assert.deepEqual(
    planned.lines
      .filter(Boolean)
      .map((line) => /^(.+?: \w+ \(\w+\))/.exec(line)?.[1]),
    [
      'run:tiny@test/words: run (automatic)',
      'judge:tiny@test/judge: hold (manual)',
      'judge-check:tiny@test/judge: hold (manual)',
      'score:tiny-eval@test: run (automatic)',
    ],
  );
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(
    await readFile(
      join(folder.path, 'output/runs/tiny/test/words.txt'),
      'utf8',
    ),
    wordsRun,
  );
});

void test("plan's estimate of the judge of a collection of topics pools every pair of the runs as a hole, and its judge check has no pair", async () => {
  // Arrange
  await using folder = await topicsRoot();
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.code, 0, ran.stderr);

  // Act
  const result = await capricious('plan', '--root', folder.path);

  // Assert
  assert.equal(result.code, 0, result.stderr);
  // words ranks each of the 3 documents for each of the 3 queries.
  const judge = result.lines.find((line) => line.startsWith('judge:'));
  assert.ok(judge, result.stdout);
  assert.match(judge, /; 9 pairs, /);
  const check = result.lines.find((line) => line.startsWith('judge-check:'));
  assert.ok(check, result.stdout);
  assert.match(check, /; 0 pairs, /);
});

void test('after a judgments file that grades two pairs of q1 in a collection of topics, the judge pools the other seven as holes, and score scores q1 alone on the grades as given', async () => {
  // Arrange
  await using folder = await topicsRoot();
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.code, 0, ran.stderr);
  const { topics } = await new TopicsLoader(
    new DirFileSystem(join(folder.path, 'data')),
    () => new JsonQrelsLayout(),
    { ignoreIdenticalIds: false, splits: ['test'] },
  ).load('test');
  const judge = new UmbrelaJudge();
  // The model of the root's judge, which declares no settings.
  const model = { model: 'none', settings: {} };
  // A judge, by hand, grades q1's d1 3 and its d2 0.
  await new JudgmentsFile(
    join(folder.path, 'output/judgments/tiny/test/judge/by-hand.json'),
  ).write({
    id: 'by-hand',
    judge: { ...model, prompt: judge.prompt },
    qrels: new Map([
      [
        'q1',
        new Map(
          judge
            .prompts(
              topics,
              [
                { query: 'q1', document: 'd1' },
                { query: 'q1', document: 'd2' },
              ],
              model,
            )
            .map(({ document, request }) => [
              document,
              { grade: document === 'd1' ? 3 : 0, request },
            ]),
        ),
      ],
    ]),
    failed: [],
    usage: { calls: 2, inputTokens: 0, outputTokens: 0, cost: 0 },
  });

  // Act
  const planned = await capricious('plan', '--root', folder.path);
  const scored = await capricious('score', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(planned.code, 0, planned.stderr);
  const judgeLine = planned.lines.find((line) => line.startsWith('judge:'));
  assert.ok(judgeLine, planned.stdout);
  assert.match(judgeLine, /; 7 pairs, /);
  assert.equal(scored.code, 0, scored.stderr);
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
  assert.equal(filled.code, 0, filled.stderr);
  assert.deepEqual(JSON.parse(filled.stdout), { q1: { d1: 3, d2: 0 } });
});

void test('score of a collection of topics that no judge graded yet is refused in one line that names the judgments folder and the judge command', async () => {
  // Arrange
  await using folder = await topicsRoot();
  const ran = await capricious('run', 'tiny-eval', '--root', folder.path);
  assert.equal(ran.code, 0, ran.stderr);

  // Act
  const result = await capricious('score', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.code, 1, result.stdout);
  assert.equal(
    result.stderr,
    `capricious: The stage "score:tiny-eval@test" failed: ${relative(process.cwd(), join(folder.path, 'output/judgments/tiny/test/judge'))} holds no grade, and the collection of tiny-eval has no human grade: a score needs one graded query or more; capricious judge tiny-eval grades the pool\n`,
  );
});

void test('a CollectionLoader of a folder with no qrels file is refused, and the refusal names the file', async () => {
  // Arrange
  await using folder = await root();
  await rm(join(folder.path, 'data/qrels.json'));

  // Act
  const result = await capricious('run', 'tiny-eval', '--root', folder.path);

  // Assert
  assert.equal(result.code, 1, result.stdout);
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
      assert.equal(result.code, 0, result.stderr);
      const seen = (await readFile(join(folder.path, 'seen.log'), 'utf8'))
        .split('\n')
        .filter(Boolean);
      assert.equal(seen.length, workers);
      for (const keys of seen)
        assert.equal(keys, 'corpus,ignoreIdenticalIds,queries');
    }),
);
