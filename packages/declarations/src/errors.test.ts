import assert from 'node:assert/strict';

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
    name: 'UnknownCheckError',
    build: (m: Errors) => new m.UnknownCheckError('src', 'x', ['y']),
  },
  {
    name: 'UnknownSplitError',
    build: (m: Errors) => new m.UnknownSplitError('dev', ['test']),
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
