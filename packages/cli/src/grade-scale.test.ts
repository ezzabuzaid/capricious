import assert from 'node:assert/strict';

import { JsonQrelsLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';

import type { GradeScale } from '@capricious/assessor';

import { CollectionLoader } from './collection-loader.ts';
import { TestCollectionError } from './errors.ts';

function collectionFiles(
  qrels: Readonly<Record<string, Readonly<Record<string, number>>>>,
): Record<string, string> {
  return {
    'corpus.jsonl': `${JSON.stringify({ _id: 'd1', title: '', text: 'one' })}\n${JSON.stringify({ _id: 'd2', title: '', text: 'two' })}\n`,
    'queries.jsonl': `${JSON.stringify({ _id: 'q1', text: 'first query' })}\n`,
    'qrels.json': JSON.stringify(qrels),
  };
}

void test.each(
  [
    {
      name: 'a human 2 in a binary collection',
      scale: { relevance: 'binary', relevanceLevel: 2 },
      grade: 2,
      problem:
        'the grade of "d1" for query "q1" is 0 or 1 in a binary collection, not 2',
    },
    {
      name: 'a human 4 in a graded collection',
      scale: { relevance: 'graded' },
      grade: 4,
      problem:
        'the grade of "d1" for query "q1" is from 0 to 3 in a graded collection, not 4',
    },
    {
      name: 'a human -1 in a graded collection',
      scale: { relevance: 'graded' },
      grade: -1,
      problem:
        'the grade of "d1" for query "q1" is from 0 to 3 in a graded collection, not -1',
    },
  ] satisfies readonly {
    name: string;
    scale: GradeScale;
    grade: number;
    problem: string;
  }[],
  ({ name, scale, grade, problem }) =>
    test(`load refuses ${name}, and names the query, the document, the grade and the scale`, async () => {
      // Arrange
      await using folder = await new TemporaryFiles().directory('collection-', {
        files: collectionFiles({ q1: { d1: grade, d2: 0 } }),
      });

      // Act
      const opened = new CollectionLoader(
        new DirFileSystem(folder.path),
        new JsonQrelsLayout(),
        scale,
        { ignoreIdenticalIds: false },
      ).load();

      // Assert
      await assert.rejects(opened, (error) => {
        assert.ok(error instanceof TestCollectionError);
        assert.deepEqual(error.problems, [problem]);
        return true;
      });
    }),
);

void test.each(
  [
    {
      name: 'a binary collection of 0 and 1',
      scale: { relevance: 'binary', relevanceLevel: 1 },
      grades: { d1: 1, d2: 0 },
    },
    {
      name: 'a graded collection of 0 and 3',
      scale: { relevance: 'graded' },
      grades: { d1: 3, d2: 0 },
    },
  ] satisfies readonly {
    name: string;
    scale: GradeScale;
    grades: Readonly<Record<string, number>>;
  }[],
  ({ name, scale, grades }) =>
    test(`load gives ${name} with no problem`, async () => {
      // Arrange
      await using folder = await new TemporaryFiles().directory('collection-', {
        files: collectionFiles({ q1: grades }),
      });

      // Act
      const { collection } = await new CollectionLoader(
        new DirFileSystem(folder.path),
        new JsonQrelsLayout(),
        scale,
        { ignoreIdenticalIds: false },
      ).load();

      // Assert
      assert.deepEqual(
        collection.qrels.case('q1').expected,
        new Map(Object.entries(grades)),
      );
    }),
);
