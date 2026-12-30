import assert from 'node:assert/strict';
import { test } from 'node:test';

import { report } from '@zukhruf/errors';

import * as errors from './errors.ts';

type Errors = typeof errors;

const EMPTY = {
  slice: 'proven',
  queries: { matching: 0, of: 2 },
  documents: { matching: 1, of: 3 },
};

function isErrors(module: unknown): module is Errors {
  return (
    typeof module === 'object' && module !== null && 'EmptySliceError' in module
  );
}

// A second module record of the file: the class of another copy of the
// package, as a host holds that loads it from src and from dist.
async function otherCopy(): Promise<Errors> {
  const copy: unknown = await import(
    `${import.meta.url.replace('.test.ts', '.ts')}?copy`
  );
  if (!isErrors(copy)) throw new TypeError('the copy lacks EmptySliceError');
  return copy;
}

void test('an EmptySliceError of another copy of the package is an EmptySliceError of this copy, and the reverse', async () => {
  // Arrange
  const copy = await otherCopy();

  // Act
  const fromCopy = new copy.EmptySliceError(EMPTY);
  const fromThis = new errors.EmptySliceError(EMPTY);

  // Assert
  assert.notEqual(copy.EmptySliceError, errors.EmptySliceError);
  assert.ok(fromCopy instanceof errors.EmptySliceError);
  assert.ok(fromThis instanceof copy.EmptySliceError);
});

void test('an EmptySliceError is not a RefusedCollectionError, and a RefusedCollectionError is not an EmptySliceError', () => {
  // Act
  const empty: unknown = new errors.EmptySliceError(EMPTY);
  const refused: unknown = new errors.UnjudgedQueryError('q1');

  // Assert
  assert.equal(empty instanceof errors.RefusedCollectionError, false);
  assert.equal(refused instanceof errors.EmptySliceError, false);
});

void test('report gives the message of an EmptySliceError, as a person can fix it', () => {
  // Arrange
  const error = new errors.EmptySliceError(EMPTY);

  // Act
  const reported = report(error);

  // Assert
  assert.deepEqual(reported, {
    kind: 'operational',
    message:
      'no query of the slice "proven" has a relevant pair in it, so no measure has a value: 0 of 2 queries match, and 1 of 3 documents',
  });
});
