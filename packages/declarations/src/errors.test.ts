import assert from 'node:assert/strict';

import { report } from '@zukhruf/errors';
import { test } from '@zukhruf/parameterized-test';

import * as errors from './errors.ts';

type Errors = typeof errors;

// A second module record of errors.ts: the classes of another copy of the
// package, as the bin from src beside a declaration whose
// @capricious/cli/collection resolves to dist holds (#8552).
async function otherCopy(): Promise<Errors> {
  const file = `${import.meta.url.replace('.test.ts', '.ts')}?copy`;
  const copy: unknown = await import(file);
  if (!isErrors(copy)) {
    throw new Error(`${file} lacks an export of errors.ts`);
  }
  return copy;
}

function isErrors(module: unknown): module is Errors {
  return (
    typeof module === 'object' &&
    module !== null &&
    Object.keys(errors).every((name) => name in module)
  );
}

const cases = [
  {
    name: 'DeclarationError',
    build: (m: Errors) => new m.DeclarationError('a.ts', ['no default export']),
  },
  {
    name: 'UnknownNameError',
    build: (m: Errors) => new m.UnknownNameError('src', ['check'], 'x', ['y']),
  },
  {
    name: 'UnknownSplitError',
    build: (m: Errors) => new m.UnknownSplitError('dev', ['test']),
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
    name: 'TestCollectionError',
    build: (m: Errors) => new m.TestCollectionError('data', ['no corpus']),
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
      problems: ['no default export'],
      message: 'a.ts has 1 problem:\n- no default export',
    },
    {
      problems: ['no default export', 'no name'],
      message: 'a.ts has 2 problems:\n- no default export\n- no name',
    },
  ],
  ({ problems, message }) =>
    test(`the noun of a DeclarationError agrees with its count, ${problems.length}`, () => {
      // Act
      const error = new errors.DeclarationError('a.ts', problems);

      // Assert
      assert.equal(error.message, message);
    }),
);

void test.each(
  [
    {
      problems: ['no corpus'],
      message: 'The test collection in data has 1 problem:\n- no corpus',
    },
    {
      problems: ['no corpus', 'no queries'],
      message:
        'The test collection in data has 2 problems:\n- no corpus\n- no queries',
    },
  ],
  ({ problems, message }) =>
    test(`the noun of a TestCollectionError agrees with its count, ${problems.length}`, () => {
      // Act
      const error = new errors.TestCollectionError('data', problems);

      // Assert
      assert.equal(error.message, message);
    }),
);

void test.each(
  [
    {
      kinds: ['evaluation', 'check'],
      known: ['a', 'b'],
      message: 'src has no evaluation and no check "x"; it has: a, b',
    },
    {
      kinds: ['evaluation', 'comparison', 'decision', 'check'],
      known: [],
      message:
        'src has no evaluation, no comparison, no decision and no check "x"; it has: none',
    },
  ] as const,
  ({ kinds, known, message }) =>
    test(`an UnknownNameError of a lookup in ${kinds.length} kinds names each kind`, () => {
      // Act
      const error = new errors.UnknownNameError('src', kinds, 'x', known);

      // Assert
      assert.equal(error.message, message);
      assert.deepEqual(error.kinds, kinds);
      assert.equal(error.declaration, 'x');
      assert.deepEqual(error.known, known);
    }),
);
