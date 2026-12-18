import assert from 'node:assert/strict';

import { test } from '@zukhruf/parameterized-test';

import * as errors from './errors.ts';

type Errors = typeof errors;

// A second module record of errors.ts: the classes of another copy of the
// package, as the bin from src beside a declaration whose
// @capricious/cli/collection resolves to dist holds (#8552).
async function otherCopy(): Promise<Errors> {
  const copy: Errors = await import(
    `${import.meta.url.replace('.test.ts', '.ts')}?copy`
  );
  return copy;
}

const operand = { label: 'old', at: 'abc123', path: 'runs/bm25.trec' };
const command = { command: 'judge', evaluation: 'scifact' };

const cases = [
  {
    name: 'DeclarationError',
    build: (m: Errors) => new m.DeclarationError('a.ts', ['no default export']),
  },
  {
    name: 'UnknownEvaluationError',
    build: (m: Errors) => new m.UnknownEvaluationError('src', 'x', ['y']),
  },
  {
    name: 'UnknownComparisonError',
    build: (m: Errors) => new m.UnknownComparisonError('src', 'x', ['y']),
  },
  {
    name: 'UnknownDecisionError',
    build: (m: Errors) => new m.UnknownDecisionError('src', 'x', ['y']),
  },
  {
    name: 'UnknownNameError',
    build: (m: Errors) => new m.UnknownNameError('src', 'x', ['y']),
  },
  {
    name: 'UnknownSplitError',
    build: (m: Errors) => new m.UnknownSplitError('dev', ['test']),
  },
  {
    name: 'TestCollectionError',
    build: (m: Errors) => new m.TestCollectionError('data', ['no corpus']),
  },
  {
    name: 'UngradedTopicsError',
    build: (m: Errors) => new m.UngradedTopicsError('judged', 'scifact'),
  },
  {
    name: 'NoJudgeCheckError',
    build: (m: Errors) => new m.NoJudgeCheckError('check', 'scifact'),
  },
  {
    name: 'NoJudgeError',
    build: (m: Errors) => new m.NoJudgeError('scifact'),
  },
  {
    name: 'RunFileError',
    build: (m: Errors) =>
      new m.RunFileError('run.trec', { cause: new SyntaxError('line 1') }),
  },
  {
    name: 'RecordFileError',
    build: (m: Errors) =>
      new m.RecordFileError('record.json', 'unreadable', {
        cause: new Error('format'),
      }),
  },
  {
    name: 'UnresolvedOperandError',
    build: (m: Errors) => new m.UnresolvedOperandError('c.ts', [operand]),
  },
  {
    name: 'MissingSpeedRecordError',
    build: (m: Errors) =>
      new m.MissingSpeedRecordError(['run.trec'], 'scifact'),
  },
  {
    name: 'OverBudgetError',
    build: (m: Errors) =>
      new m.OverBudgetError('e.ts', 1, {
        pairs: 10,
        inputTokens: 100,
        maxOutputTokens: 10,
        low: 2,
        high: 3,
      }),
  },
  {
    name: 'UnknownStageError',
    build: (m: Errors) => new m.UnknownStageError('score:x'),
  },
  {
    name: 'NothingToDiffError',
    build: (m: Errors) => new m.NothingToDiffError('c.ts'),
  },
  {
    name: 'ChangeNotSetError',
    build: (m: Errors) =>
      new m.ChangeNotSetError('d', 'dev', {
        kind: 'unscored',
        evaluation: 'scifact',
      }),
  },
  {
    name: 'SpentSplitError',
    build: (m: Errors) =>
      new m.SpentSplitError('scifact', 'test', {
        decision: 'd',
        collection: 'scifact',
        split: 'test',
        where: 'at abc123',
      }),
  },
  {
    name: 'PaidStageError',
    build: (m: Errors) => new m.PaidStageError('judge:scifact', command),
  },
  {
    name: 'PendingRequestsError',
    build: (m: Errors) =>
      new m.PendingRequestsError('judge:scifact', 2, command),
  },
  {
    name: 'StaleStagesError',
    build: (m: Errors) => new m.StaleStagesError(['score:scifact'], 'apps/x'),
  },
] as const satisfies readonly {
  name: keyof Errors;
  build: (m: Errors) => Error;
}[];

void test.each(cases, ({ name, build }) =>
  test(`an error ${name} of another copy of the package is a ${name} of this copy, and the reverse`, async () => {
    // Arrange
    const copy = await otherCopy();

    // Act
    const fromCopy = build(copy);
    const fromThis = build(errors);

    // Assert
    assert.notEqual(copy[name], errors[name]);
    assert.ok(fromCopy instanceof errors[name]);
    assert.ok(fromThis instanceof copy[name]);
    assert.equal(fromCopy.name, name);
  }),
);

void test.each(cases, ({ name, build }) =>
  test(`an error ${name} of another copy is an instance of no other error class of the package`, async () => {
    // Arrange
    const copy = await otherCopy();

    // Act
    const fromCopy = build(copy);

    // Assert
    const others = cases
      .map((other) => other.name)
      .filter((other) => other !== name)
      .filter((other) => fromCopy instanceof errors[other]);
    assert.deepEqual(others, []);
  }),
);

void test.each(cases, ({ name, build }) =>
  test(`a plain Error named ${name}, with the message and fields of one, is not a ${name}`, () => {
    // Arrange
    const real = build(errors);
    const plain = Object.assign(
      new Error(real.message),
      Object.fromEntries(Object.entries(real)),
      { name },
    );

    // Act
    const recognized = plain instanceof errors[name];

    // Assert
    assert.equal(recognized, false);
  }),
);
