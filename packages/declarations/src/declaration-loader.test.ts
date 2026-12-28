import assert from 'node:assert/strict';
import { join } from 'node:path';

import { TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';

import type { DeclarationKind } from './declaration-kinds.ts';
import { DeclarationError } from './errors.ts';
import {
  DeclarationLoader,
  type LoadedCheck,
  type LoadedComparison,
  type LoadedDecision,
  type LoadedEvaluation,
} from './loaders.ts';

const evaluation = `import collection from '../collections/tiny.ts';

export default {
  collection,
  systems: { first() {}, second() {} },
  depth: 10,
  measures: [{ name: 'nDCG@10', score() {}, higherIsBetter: true }],
};
`;

const comparison = `import evaluation from '../evaluations/tiny-eval.ts';

export default {
  evaluation,
  design: { kind: 'many-to-one', baseline: 'first', changes: ['second'], primary: 'nDCG@10', secondaries: [] },
  test: { resamples: 100, seed: 1 },
  split: 'dev',
};
`;

const decision = `import evaluation from '../evaluations/tiny-eval.ts';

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
`;

const check = `import collection from '../collections/tiny.ts';
import judge from '../judges/judge.ts';

export default {
  judge,
  parts: [{ collection, split: 'dev', pass: { falsePositives: { atMost: 1, of: 2 } } }],
};
`;

const judge = `{
  prompt: { prompt: '', grades: [0, 1], output: {}, prompts() {}, judged() {} },
  sending: {
    routes: [{ api: { provider: 'none', doStartBatch() {} }, model: 'none', request() {} }],
    stalled() {},
    refused() {},
  },
  sampling: { kind: 'fixed' },
}`;

// One declaration of each kind, every one sound but for the given files.
function root(files: Readonly<Record<string, string>>) {
  return new TemporaryFiles().directory('declarations-', {
    files: {
      'package.json': '{ "type": "module" }',
      'collections/tiny.ts': `export default {
  load() {},
  peopleGraded() { return [this]; },
  splits: ['dev', 'test'],
  grades: { name: 'HumanGrades', scale: { relevance: 'binary', relevanceLevel: 1 }, judgeProblems() { return []; } },
};
`,
      'judges/judge.ts': `export default ${judge};\n`,
      'evaluations/tiny-eval.ts': evaluation,
      'comparisons/first-vs-second.ts': comparison,
      'decisions/pick.ts': decision,
      'checks/trusted.ts': check,
      ...files,
    },
  });
}

void test.each(
  [
    { kind: 'evaluation', name: 'tiny-eval', folder: 'evaluations' },
    { kind: 'comparison', name: 'first-vs-second', folder: 'comparisons' },
    { kind: 'decision', name: 'pick', folder: 'decisions' },
    { kind: 'check', name: 'trusted', folder: 'checks' },
  ] as const,
  ({ kind, name, folder }) =>
    test(`list('${kind}') gives the names of ${folder}, and load('${kind}', name) the declaration of its file`, async () => {
      // Arrange
      await using srcDir = await root({});
      const declarations = new DeclarationLoader({ srcDir: srcDir.path });

      // Act
      const names = await declarations.list(kind);
      const loaded = await declarations.load(kind, name);

      // Assert
      assert.deepEqual(names, [name]);
      assert.equal(loaded.name, name);
      assert.equal(loaded.file, join(srcDir.path, folder, `${name}.ts`));
      assert.ok(kind in loaded);
    }),
);

void test('a comparison and a decision of one evaluation hold the object that load gives for the evaluation', async () => {
  // Arrange
  await using srcDir = await root({});
  const declarations = new DeclarationLoader({ srcDir: srcDir.path });

  // Act
  const compared = await declarations.load('comparison', 'first-vs-second');
  const decided = await declarations.load('decision', 'pick');
  const loaded = await declarations.load('evaluation', 'tiny-eval');

  // Assert
  assert.equal(compared.evaluation, loaded);
  assert.equal(decided.evaluation, loaded);
});

void test.each(
  [
    { other: 'comparison', folder: 'comparisons', file: comparison },
    { other: 'decision', folder: 'decisions', file: decision },
    { other: 'check', folder: 'checks', file: check },
  ],
  ({ other, folder, file }) =>
    test(`load refuses an evaluation with the name of a ${other}, and names the file of the ${other}`, async () => {
      // Arrange
      await using srcDir = await root({ [`${folder}/tiny-eval.ts`]: file });
      const declarations = new DeclarationLoader({ srcDir: srcDir.path });

      // Act
      const loaded = declarations.load('evaluation', 'tiny-eval');

      // Assert
      await assert.rejects(loaded, (error) => {
        assert.ok(error instanceof DeclarationError);
        assert.equal(error.file, join(srcDir.path, 'evaluations/tiny-eval.ts'));
        assert.deepEqual(error.problems, [
          `the file's name: is the name of a ${other} too, ${join(srcDir.path, folder, 'tiny-eval.ts')}`,
        ]);
        return true;
      });
    }),
);

void test('load of an evaluation gives the problems of its shape, of its name and of its judge, in that order, in one error', async () => {
  // Arrange
  await using srcDir = await root({
    'evaluations/tiny-eval.ts': evaluation.replace(
      'depth: 10',
      `depth: 0, pool: { depth: 10 }, judge: ${judge}`,
    ),
    'checks/tiny-eval.ts': check,
  });
  const declarations = new DeclarationLoader({ srcDir: srcDir.path });

  // Act
  const loaded = declarations.load('evaluation', 'tiny-eval');

  // Assert
  await assert.rejects(loaded, (error) => {
    assert.ok(error instanceof DeclarationError);
    assert.deepEqual(error.problems, [
      'depth: Too small: expected number to be >=1',
      `the file's name: is the name of a check too, ${join(srcDir.path, 'checks/tiny-eval.ts')}`,
      'judge: is not the default export of a file in judges/',
    ]);
    return true;
  });
});

void test.each(
  [
    { kind: 'comparison', name: 'first-vs-second' },
    { kind: 'decision', name: 'pick' },
  ] as const,
  ({ kind, name }) =>
    test(`load of a ${kind} whose evaluation does not load gives the problems of the evaluation, with its error as the cause`, async () => {
      // Arrange
      await using srcDir = await root({
        'evaluations/tiny-eval.ts': evaluation.replace('depth: 10', 'depth: 0'),
      });
      const declarations = new DeclarationLoader({ srcDir: srcDir.path });

      // Act
      const [ofEvaluation, ofKind] = await Promise.allSettled([
        declarations.load('evaluation', 'tiny-eval'),
        declarations.load(kind, name),
      ]);

      // Assert
      assert.equal(ofEvaluation.status, 'rejected');
      assert.equal(ofKind.status, 'rejected');
      const error: unknown = ofKind.reason;
      assert.ok(error instanceof DeclarationError);
      assert.deepEqual(error.problems, [
        'evaluation (tiny-eval): depth: Too small: expected number to be >=1',
      ]);
      assert.equal(error.cause, ofEvaluation.reason);
    }),
);

void test('the type of what load gives is that of its kind', () => {
  // Arrange
  type Loads = (declarations: DeclarationLoader) => Promise<unknown>[];

  // Act
  // Only the type checker reads these: no file is loaded.
  const loads: Loads = (declarations) => [
    declarations.load('evaluation', 'a') satisfies Promise<LoadedEvaluation>,
    declarations.load('comparison', 'a') satisfies Promise<LoadedComparison>,
    declarations.load('decision', 'a') satisfies Promise<LoadedDecision>,
    declarations.load('check', 'a') satisfies Promise<LoadedCheck>,
    // @ts-expect-error a loaded check is no loaded evaluation
    declarations.load('check', 'a') satisfies Promise<LoadedEvaluation>,
  ];
  const kinds = [
    'evaluation',
    // @ts-expect-error a system is a piece of an evaluation, not a kind to load
    'system',
  ] satisfies DeclarationKind[];

  // Assert
  // The type checker asserts the rest: each @ts-expect-error is an error.
  assert.equal(loads.length, 1);
  assert.equal(kinds.length, 2);
});
