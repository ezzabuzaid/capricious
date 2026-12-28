import assert from 'node:assert/strict';

import { report } from '@zukhruf/errors';
import { CorruptJournalError } from '@zukhruf/journal';
import { test } from '@zukhruf/parameterized-test';

import * as errors from './errors.ts';

type Errors = typeof errors;

function isErrors(module: unknown): module is Errors {
  return (
    typeof module === 'object' &&
    module !== null &&
    Object.keys(errors).every((name) => name in module)
  );
}

// A second module record of errors.ts: the classes of another copy of the
// package, as a host holds that loads it from src and from dist (#8552).
async function otherCopy(): Promise<Errors> {
  const copy: unknown = await import(
    `${import.meta.url.replace('.test.ts', '.ts')}?copy`
  );
  if (!isErrors(copy))
    throw new TypeError('the copy of errors.ts lacks an export of errors.ts');
  return copy;
}

const operand = { label: 'old', at: 'abc123', path: 'runs/bm25.trec' };
const command = { command: 'judge', name: 'scifact' };

const cases = [
  {
    name: 'UnknownNameError',
    build: (m: Errors) => new m.UnknownNameError('src', ['check'], 'x', ['y']),
  },
  {
    name: 'UngradedTopicsError',
    build: (m: Errors) => new m.UngradedTopicsError('judged', 'scifact'),
  },
  {
    name: 'BlockedStageError',
    build: (m: Errors) =>
      new m.BlockedStageError([
        {
          stage: 'compare:old-vs-new',
          trigger: 'automatic',
          reason: new m.UnresolvedOperandError('c.ts', [operand]),
        },
      ]),
  },
  {
    name: 'NoJudgeError',
    build: (m: Errors) => new m.NoJudgeError('scifact'),
  },
  {
    name: 'NoHumanGradesError',
    build: (m: Errors) => new m.NoHumanGradesError('scifact'),
  },
  {
    name: 'NoVerdictError',
    build: (m: Errors) => new m.NoVerdictError('scifact', 1, 2),
  },
  {
    name: 'FileContentError',
    build: (m: Errors) =>
      new m.FileContentError('run.trec', { cause: new SyntaxError('line 1') }),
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
    name: 'OtherRepositoryError',
    build: (m: Errors) =>
      new m.OtherRepositoryError('/root/.git', '/records.git'),
  },
  {
    name: 'MissingRepositoryError',
    build: (m: Errors) => new m.MissingRepositoryError('.git', '/root/src'),
  },
  {
    name: 'PaidStageError',
    build: (m: Errors) =>
      new m.PaidStageError('judge:scifact', {
        sends: 'a paid batch',
        ...command,
      }),
  },
  {
    name: 'PendingRequestsError',
    build: (m: Errors) =>
      new m.PendingRequestsError(
        'judge:scifact',
        { kind: 'to-send', requests: 2 },
        command,
      ),
  },
  {
    name: 'IncompleteJudgingError',
    build: (m: Errors) => new m.IncompleteJudgingError({ sent: 5, failed: 2 }),
  },
  {
    name: 'CorruptJudgingError',
    build: (m: Errors) =>
      new m.CorruptJudgingError(
        new CorruptJournalError('judge.jsonl', 2, {
          cause: new SyntaxError('no JSON'),
        }),
      ),
  },
  {
    name: 'TwoBatchRecordsError',
    build: (m: Errors) => new m.TwoBatchRecordsError(['old.json', 'new.json']),
  },
  {
    name: 'BatchRecordNotMovedError',
    build: (m: Errors) =>
      new m.BatchRecordNotMovedError('old.json', 'new.json', {
        cause: new Error('EACCES: permission denied'),
      }),
  },
  {
    name: 'UncollectedBatchError',
    build: (m: Errors) =>
      new m.UncollectedBatchError('judge.batch.json', {
        judge: 'judge.ts',
        ...command,
      }),
  },
  {
    name: 'StartOutcomeUnknownError',
    build: (m: Errors) =>
      new m.StartOutcomeUnknownError('HTTP 500', {
        cause: new Error('HTTP 500'),
      }),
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

void test.each(cases, ({ name, build }) =>
  test(`report gives the message of an error ${name} of this copy and of another copy, as a person can fix it`, async () => {
    // Arrange
    const fromThis = build(errors);
    const fromCopy = build(await otherCopy());

    // Act
    const reports = [report(fromThis), report(fromCopy)];

    // Assert
    assert.deepEqual(reports, [
      { kind: 'operational', message: fromThis.message },
      { kind: 'operational', message: fromCopy.message },
    ]);
  }),
);

void test.each(
  [
    {
      requests: 1,
      kind: 'to-send',
      message:
        'judge:scifact would send 1 request, which repro never does; run capricious judge scifact',
    },
    {
      requests: 2,
      kind: 'to-send',
      message:
        'judge:scifact would send 2 requests, which repro never does; run capricious judge scifact',
    },
    {
      requests: 1,
      kind: 'in-batch',
      message:
        'judge:scifact has 1 pair with no grade and a batch recorded for it; run capricious judge scifact, which reads that batch',
    },
    {
      requests: 1,
      kind: 'before-confirm',
      message:
        'judge:scifact has 1 pair with no grade and a batch recorded for it, and a confirmation is final, so nothing was decided; run capricious judge scifact first, which reads that batch',
    },
  ] as const,
  ({ requests, kind, message }) =>
    test(`the noun of a PendingRequestsError agrees with its count, ${requests} ${kind}`, () => {
      // Act
      const error = new errors.PendingRequestsError(
        'judge:scifact',
        { kind, requests },
        command,
      );

      // Assert
      assert.equal(error.message, message);
    }),
);

void test.each(
  [
    { pairs: 1, counted: '1 pair' },
    { pairs: 2, counted: '2 pairs' },
  ],
  ({ pairs, counted }) =>
    test(`the message of an OverBudgetError reads right at a count of ${counted}`, () => {
      // Act
      const error = new errors.OverBudgetError('e.ts', 1, {
        pairs,
        inputTokens: 100,
        maxOutputTokens: 10,
        low: 2,
        high: 3,
      });

      // Assert
      assert.equal(
        error.message,
        `the cost of ${counted}, 100 input tokens and at most 10 output tokens, is $2.0000 to $3.0000, above the budget of $1.0000 that e.ts declares; nothing was sent`,
      );
    }),
);

void test('the message of a SpentSplitError says to replace the split in confirm.splits', () => {
  // Act
  const error = new errors.SpentSplitError('scifact', 'test', {
    decision: 'd',
    collection: 'scifact',
    split: 'test',
    where: 'at abc123',
  });

  // Assert
  assert.equal(
    error.message,
    "split 'test' of scifact is spent: decision d confirmed scifact@test at abc123; replace it in confirm.splits with a new held-out split",
  );
});
