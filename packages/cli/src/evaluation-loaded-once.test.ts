import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { test } from '@zukhruf/parameterized-test';

import { capricious } from './testing/capricious.ts';
import { temporaryRoot } from './testing/temporary-root.ts';

function finds(document: string): string {
  return `export default async function finds() {
  return {
    retrieve: async () => ({
      passages: [{ passage: { id: '${document}', source: '${document}', content: '' } }],
      failures: new Map(),
    }),
  };
}
`;
}

function comparison(baseline: string, change: string): string {
  return `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  design: { kind: 'many-to-one', baseline: '${baseline}', changes: ['${change}'], primary: 'nDCG@10', secondaries: [] },
  test: { resamples: 100, seed: 1 },
  split: 'dev',
};
`;
}

// An evaluation with no judge, whose depth is the given member.
function evaluation(depth: string): string {
  return `import { appendFileSync } from 'node:fs';
import { NormalizedDcg } from '@zukhruf/evals/ranking';
import tiny from '../collections/tiny.ts';
import first from '../systems/first.ts';
import second from '../systems/second.ts';

export default {
  collection: tiny,
  systems: { first, second },
  ${depth},
  measures: [new NormalizedDcg({ k: 10 })],
};
`;
}

// Node evaluates a file once in a process however often it is imported, so the
// file's own code cannot tell its loads apart. Each load reads the depth.
const tellsEachLoad = evaluation(`get depth() {
    appendFileSync(new URL('../../loads.txt', import.meta.url), 'loaded\\n');
    return 2;
  }`);

// Two comparisons and a decision of one evaluation.
async function root(files: Readonly<Record<string, string>>) {
  return temporaryRoot({
    'package.json': '{"type":"module","private":true}\n',
    'data/corpus.jsonl': [
      '{"_id":"d1","title":"","text":"apple pie"}',
      '{"_id":"d2","title":"","text":"banana bread"}',
      '',
    ].join('\n'),
    'data/queries.jsonl': [
      '{"_id":"q1","text":"apple"}',
      '{"_id":"q2","text":"banana"}',
      '',
    ].join('\n'),
    'data/qrels/dev.tsv': 'query-id\tcorpus-id\tscore\nq1\td1\t1\nq1\td2\t0\n',
    'data/qrels/test.tsv': 'query-id\tcorpus-id\tscore\nq2\td1\t0\nq2\td2\t1\n',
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
    'src/systems/first.ts': finds('d1'),
    'src/systems/second.ts': finds('d2'),
    'src/evaluations/tiny-eval.ts': evaluation('depth: 2'),
    'src/comparisons/first-vs-second.ts': comparison('first', 'second'),
    'src/comparisons/second-vs-first.ts': comparison('second', 'first'),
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
  test: { resamples: 100, seed: 1 },
};
`,
    ...files,
  });
}

void test.each(
  [
    { args: ['list'] },
    { args: ['plan', '--check'] },
    { args: ['dag'] },
    { args: ['dag', 'first-vs-second'] },
  ],
  ({ args }) =>
    test(`${args.join(' ')} loads an evaluation once for the two comparisons and the decision that name it`, async () => {
      // Arrange
      await using folder = await root({
        'src/evaluations/tiny-eval.ts': tellsEachLoad,
      });

      // Act
      const result = await capricious(...args, '--root', folder.path);

      // Assert
      assert.match(result.stdout, /first-vs-second/, result.stderr);
      assert.equal(
        await readFile(join(folder.path, 'loads.txt'), 'utf8'),
        'loaded\n',
      );
    }),
);

void test.each(
  [
    { name: 'tiny-eval', stage: 'score:tiny-eval@dev' },
    { name: 'first-vs-second', stage: 'report:first-vs-second' },
    { name: 'pick', stage: 'confirm:pick@test' },
  ],
  ({ name, stage }) =>
    test(`dag ${name} of an evaluation with no judge draws ${stage} and the run that it reads`, async () => {
      // Arrange
      await using folder = await root({});

      // Act
      const result = await capricious('dag', name, '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      const split = stage.endsWith('@test') ? 'test' : 'dev';
      for (const drawn of [stage, `run:tiny@${split}/first`])
        assert.ok(result.stdout.includes(`"${drawn}"`), result.stdout);
    }),
);

void test.each(
  [
    { args: ['list'] },
    { args: ['plan', '--check'] },
    { args: ['dag'] },
    { args: ['dag', 'first-vs-second'] },
    { args: ['plan', 'first-vs-second'] },
  ],
  ({ args }) =>
    test(`${args.join(' ')} of a root whose evaluation has a wrong shape prints its problem once, then the name of each declaration that fails only through it`, async () => {
      // Arrange
      await using folder = await root({
        'src/evaluations/tiny-eval.ts': evaluation('depth: 0'),
      });

      // Act
      const result = await capricious(...args, '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(
        result.stderr,
        [
          'capricious: 1 of 1 evaluations and 2 of 2 comparisons and 1 of 1 decisions do not load',
          `${join(folder.path, 'src/evaluations/tiny-eval.ts')} has 1 problem:`,
          '- depth: Too small: expected number to be >=1',
          'not loaded because of evaluation tiny-eval: first-vs-second, second-vs-first, pick',
          '',
        ].join('\n'),
      );
    }),
);

// A file that imports a throwing one throws the same error, and no error says
// which import threw first, so none is told to fail through the evaluation.
void test('list of a root whose evaluation throws prints the problem of each file that imports it', async () => {
  // Arrange
  await using folder = await root({
    'src/evaluations/tiny-eval.ts': `${evaluation('depth: 2')}throw new Error('boom');\n`,
  });

  // Act
  const result = await capricious('list', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(
    result.stderr,
    [
      'capricious: 1 of 1 evaluations and 2 of 2 comparisons and 1 of 1 decisions do not load',
      ...[
        'src/evaluations/tiny-eval.ts',
        'src/comparisons/first-vs-second.ts',
        'src/comparisons/second-vs-first.ts',
        'src/decisions/pick.ts',
      ].flatMap((file) => [
        `${join(folder.path, file)} has 1 problem:`,
        '- does not load: Error: boom',
      ]),
      '',
    ].join('\n'),
  );
});

void test.each(
  [
    { args: ['list'] },
    { args: ['list', '--json'] },
    { args: ['plan', '--check'] },
    { args: ['plan', '--json'] },
  ],
  ({ args }) =>
    test(`${args.join(' ')} of a root whose collection file throws the ExitError of a process prints every line of its stderr`, async () => {
      // Arrange
      await using folder = await root({
        'src/collections/tiny.ts': `import { ExitError } from '@zukhruf/process';

throw new ExitError('hf download', { exitCode: 1, stderr: 'Hint: install the skill\\nError: offline mode is enabled\\n' });

export default {};
`,
      });

      // Act
      const result = await capricious(...args, '--root', folder.path);

      // Assert
      assert.equal(result.exitCode, 1, result.stdout);
      assert.equal(
        result.stderr,
        [
          'capricious: 1 of 1 evaluations and 2 of 2 comparisons and 1 of 1 decisions do not load',
          ...[
            'src/evaluations/tiny-eval.ts',
            'src/comparisons/first-vs-second.ts',
            'src/comparisons/second-vs-first.ts',
            'src/decisions/pick.ts',
          ].flatMap((file) => [
            `${join(folder.path, file)} has 1 problem:`,
            '- does not load: hf download ended (exit code 1): Hint: install the skill',
            'Error: offline mode is enabled',
          ]),
          '',
        ].join('\n'),
      );
    }),
);

void test('list names each comparison of a sound evaluation whose file imports a helper that throws, beside a broken evaluation that imports it too', async () => {
  // Arrange
  const importsHelper = "import '../helper.ts';\n";
  await using folder = await root({
    'src/helper.ts': "throw new Error('boom');\n",
    'src/evaluations/broken.ts': `${importsHelper}${evaluation('depth: 2')}`,
    'src/evaluations/other-eval.ts': evaluation('depth: 2'),
    'src/comparisons/first-vs-second.ts': `${importsHelper}${comparison('first', 'second')}`,
    'src/comparisons/second-vs-first.ts': `${importsHelper}${comparison('second', 'first').replace('tiny-eval', 'other-eval')}`,
  });

  // Act
  const result = await capricious('list', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(result.stdout, /^other-eval .*\ntiny-eval .*\npick .*\n$/);
  assert.equal(
    result.stderr,
    [
      'capricious: 1 of 3 evaluations and 2 of 2 comparisons do not load',
      ...[
        'src/evaluations/broken.ts',
        'src/comparisons/first-vs-second.ts',
        'src/comparisons/second-vs-first.ts',
      ].flatMap((file) => [
        `${join(folder.path, file)} has 1 problem:`,
        '- does not load: Error: boom',
      ]),
      '',
    ].join('\n'),
  );
});

void test('list prints the own problem of a comparison and of a decision beside that of their evaluation, which it names', async () => {
  // Arrange
  await using folder = await root({
    'src/evaluations/tiny-eval.ts': evaluation('depth: 0'),
    'src/comparisons/pick.ts': comparison('first', 'second'),
  });

  // Act
  const result = await capricious('list', '--root', folder.path);

  // Assert
  assert.equal(result.exitCode, 1, result.stdout);
  const problem = 'depth: Too small: expected number to be >=1';
  const pickComparison = join(folder.path, 'src/comparisons/pick.ts');
  const pickDecision = join(folder.path, 'src/decisions/pick.ts');
  assert.equal(
    result.stderr,
    [
      'capricious: 1 of 1 evaluations and 3 of 3 comparisons and 1 of 1 decisions do not load',
      `${join(folder.path, 'src/evaluations/tiny-eval.ts')} has 1 problem:`,
      `- ${problem}`,
      'not loaded because of evaluation tiny-eval: first-vs-second, second-vs-first',
      `${pickComparison} has 2 problems:`,
      `- the file's name: is the name of a decision too, ${pickDecision}`,
      `- evaluation (tiny-eval): ${problem}`,
      `${pickDecision} has 2 problems:`,
      `- the file's name: is the name of a comparison too, ${pickComparison}`,
      `- evaluation (tiny-eval): ${problem}`,
      '',
    ].join('\n'),
  );
});
