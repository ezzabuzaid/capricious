import assert from 'node:assert/strict';
import { test } from 'node:test';

import { report } from '@zukhruf/errors';
import { RefusedDataError } from '@zukhruf/evals/ranking';

import * as errors from './empty-slice-error.ts';

type Errors = typeof errors;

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
  const fromCopy = new copy.EmptySliceError('0 of 2 queries match');
  const fromThis = new errors.EmptySliceError('0 of 2 queries match');

  // Assert
  assert.notEqual(copy.EmptySliceError, errors.EmptySliceError);
  assert.ok(fromCopy instanceof errors.EmptySliceError);
  assert.ok(fromThis instanceof copy.EmptySliceError);
});

void test('an EmptySliceError is not a RefusedDataError, and a RefusedDataError is not an EmptySliceError', () => {
  // Act
  const empty: unknown = new errors.EmptySliceError('0 of 2 queries match');
  const refused: unknown = new RefusedDataError('no row has the value');

  // Assert
  assert.equal(empty instanceof RefusedDataError, false);
  assert.equal(refused instanceof errors.EmptySliceError, false);
});

void test('report gives the message of an EmptySliceError, as a person can fix it', () => {
  // Arrange
  const error = new errors.EmptySliceError('0 of 2 queries match');

  // Act
  const reported = report(error);

  // Assert
  assert.deepEqual(reported, {
    kind: 'operational',
    message: '0 of 2 queries match',
  });
});
