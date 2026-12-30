import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { test } from '@testrig/parameterized';
import { ErrorScope } from '@zukhruf/errors';
import { NormalizedDcg, RefusedDataError } from '@zukhruf/evals/ranking';
import {
  DirFileSystem,
  FileNotFoundError,
  type FileSystem,
  TemporaryFiles,
} from '@zukhruf/fs';

import {
  EmptyCollectionError,
  JsonQrelsLayout,
  MemoryCorpus,
  RefusedQrelsError,
  RefusedRowError,
  RepeatedRowError,
  UnmatchedQrelsError,
} from '@capricious/collections';

import { CollectionLoader } from './collection-loader.ts';
import type { Comparison, System } from './declarations.ts';
import { TestCollectionError, UnknownSplitError } from './errors.ts';
import { HumanGrades } from './grades.ts';

function jsonl(rows: readonly unknown[]): string {
  return `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;
}

// d1 and q2 carry extra fields, which must still load.
const valid = {
  'corpus.jsonl': jsonl([
    { _id: 'd1', title: 'First', text: 'one', metadata: { source: 'pubmed' } },
    { _id: 'd2', title: '', text: 'two' },
  ]),
  'queries.jsonl': jsonl([
    { _id: 'q1', text: 'first query' },
    { _id: 'q2', text: 'second query', metadata: {} },
  ]),
  'qrels.json': JSON.stringify({ q1: { d1: 2, d2: 0 }, q2: { d2: 1 } }),
};

const hostErrors = new ErrorScope('@example/host');

class RowWithoutTextError extends Error {
  override readonly name = 'RowWithoutTextError';
  static {
    hostErrors.brandOperational(this, 'RowWithoutTextError');
  }

  constructor(row: number) {
    super(`Row ${row} has no text`);
  }
}

// A layout of a host whose read fails with the error.
class FailingLayout extends JsonQrelsLayout {
  readonly #error: Error;

  constructor(error: Error) {
    super();
    this.#error = error;
  }

  override read(): Promise<never> {
    return Promise.reject(this.#error);
  }
}

void test.each(
  [
    {
      name: 'a folder without corpus.jsonl',
      missing: 'corpus.jsonl',
      problems: ['corpus.jsonl is missing'],
      cause: FileNotFoundError,
    },
    {
      name: 'a folder without queries.jsonl',
      missing: 'queries.jsonl',
      problems: ['queries.jsonl is missing'],
      cause: FileNotFoundError,
    },
    {
      name: 'a folder without qrels.json',
      missing: 'qrels.json',
      problems: ['qrels.json is missing'],
      cause: FileNotFoundError,
    },
    {
      name: 'judged documents that corpus.jsonl lacks',
      files: {
        'qrels.json': JSON.stringify({ q1: { d1: 1, d9: 1 }, q2: { d8: 0 } }),
      },
      problems: [
        'the qrels of the test collection judge the document "d9" for the query "q1", which its corpus lacks',
      ],
      cause: UnmatchedQrelsError,
    },
    {
      name: 'a row that is no JSON',
      files: { 'corpus.jsonl': '{"_id":"d1"\n' },
      problems: ['corpus.jsonl: line 1: not JSON: "{\\"_id\\":\\"d1\\""'],
      cause: RefusedDataError,
    },
    {
      name: 'a text of the wrong kind',
      files: { 'corpus.jsonl': jsonl([{ _id: 'd1', title: '', text: 7 }]) },
      problems: ['corpus.jsonl: line 1: text is a string, not 7'],
      cause: RefusedRowError,
    },
    {
      name: 'a qrels.json that is cut short',
      files: { 'qrels.json': '{"q1":{"d1":2' },
      problems: [
        "qrels.json: not JSON: Expected ',' or '}' after property value in JSON at position 13 (line 1 column 14)",
      ],
      cause: RefusedQrelsError,
    },
    {
      name: 'a grade that is not a whole number',
      files: { 'qrels.json': '{"q1":{"d1":1.5}}' },
      problems: [
        'qrels.json: the grade of "d1" for the query "q1" is a whole number from -9007199254740991 to 9007199254740991, not 1.5',
      ],
      cause: RefusedQrelsError,
    },
    {
      name: 'a corpus of no document',
      files: { 'corpus.jsonl': '' },
      problems: [
        'the corpus of a test collection holds one document or more, not none',
      ],
      cause: EmptyCollectionError,
    },
  ] satisfies readonly {
    name: string;
    files?: Readonly<Record<string, string>>;
    missing?: keyof typeof valid;
    problems: readonly string[];
    cause:
      | typeof EmptyCollectionError
      | typeof FileNotFoundError
      | typeof RefusedDataError
      | typeof RefusedQrelsError
      | typeof RefusedRowError
      | typeof UnmatchedQrelsError;
  }[],
  ({ name, files, missing, problems, cause }) =>
    test(`load refuses ${name}, and names it`, async () => {
      // Arrange
      await using folder = await new TemporaryFiles().directory('collection-', {
        files: Object.fromEntries(
          Object.entries({ ...valid, ...files }).filter(
            ([path]) => path !== missing,
          ),
        ),
      });

      // Act
      const opened = new CollectionLoader(
        new DirFileSystem(folder.path),
        () => new JsonQrelsLayout(),
        new HumanGrades({ relevance: 'graded' }),
        { ignoreIdenticalIds: false, splits: ['test'] },
      ).load('test');

      // Assert
      await assert.rejects(opened, (error) => {
        assert.ok(error instanceof TestCollectionError);
        assert.deepEqual(error.problems, problems);
        assert.ok(error.cause instanceof cause);
        return true;
      });
    }),
);

test('load gives the refusal of a file that @capricious/collections reads as the problem, with that refusal as its cause', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('collection-', {
    files: {
      ...valid,
      'corpus.jsonl': jsonl([
        { _id: 'd1', title: 'First', text: 'one' },
        { _id: 'd1', title: 'Again', text: 'two' },
      ]),
    },
  });

  // Act
  const opened = new CollectionLoader(
    new DirFileSystem(folder.path),
    () => new JsonQrelsLayout(),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['test'] },
  ).load('test');

  // Assert
  await assert.rejects(opened, (error) => {
    assert.ok(error instanceof TestCollectionError);
    assert.ok(error.cause instanceof RepeatedRowError);
    assert.deepEqual(error.problems, [error.cause.message]);
    return true;
  });
});

test('load gives the operational error of a host layout, of a class of the host, as the problem, with that error as its cause', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('collection-', {
    files: valid,
  });
  const refusal = new RowWithoutTextError(3);

  // Act
  const opened = new CollectionLoader(
    new DirFileSystem(folder.path),
    () => new FailingLayout(refusal),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['test'] },
  ).load('test');

  // Assert
  await assert.rejects(opened, (error) => {
    assert.ok(error instanceof TestCollectionError);
    assert.deepEqual(error.problems, ['Row 3 has no text']);
    assert.equal(error.cause, refusal);
    return true;
  });
});

void test.each<{ readonly error: Error }>(
  [
    { error: new Error('an error with no brand') },
    { error: new TypeError('a bug of the layout') },
    { error: new RangeError('a bug of the layout') },
    { error: new SyntaxError('a bug of the layout') },
  ],
  ({ error }) =>
    test(`load rejects with the ${error.name} of a mistake in a host layout as it is, not as a problem of the collection`, async () => {
      // Arrange
      await using folder = await new TemporaryFiles().directory('collection-', {
        files: valid,
      });

      // Act
      const opened = new CollectionLoader(
        new DirFileSystem(folder.path),
        () => new FailingLayout(error),
        new HumanGrades({ relevance: 'graded' }),
        { ignoreIdenticalIds: false, splits: ['test'] },
      ).load('test');

      // Assert
      await assert.rejects(opened, (thrown) => {
        assert.equal(thrown, error);
        return true;
      });
    }),
);

test('load rejects with the RangeError of a mistake in a host corpus as it is, thrown while the collection is built', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('collection-', {
    files: valid,
  });
  const mistake = new RangeError('a bug of the corpus');
  class FailingCorpus extends MemoryCorpus {
    override has(): never {
      throw mistake;
    }
  }
  class FailingCorpusLayout extends JsonQrelsLayout {
    override async read(fileSystem: FileSystem) {
      return {
        ...(await super.read(fileSystem)),
        corpus: new FailingCorpus(
          new Map([['d1', { title: undefined, text: 'one' }]]),
        ),
      };
    }
  }

  // Act
  const opened = new CollectionLoader(
    new DirFileSystem(folder.path),
    () => new FailingCorpusLayout(),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['test'] },
  ).load('test');

  // Assert
  await assert.rejects(opened, (error) => {
    assert.equal(error, mistake);
    return true;
  });
});

test('load gives each document, query and grade of the folder as written', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('collection-', {
    files: valid,
  });

  // Act
  const { collection } = await new CollectionLoader(
    new DirFileSystem(folder.path),
    () => new JsonQrelsLayout(),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['test'] },
  ).load('test');

  // Assert
  assert.deepEqual(
    {
      corpus: new Map(await Array.fromAsync(collection.corpus)),
      queries: collection.queries,
      qrels: [...collection.qrels.queries].map((query) => [
        query,
        collection.qrels.case(query).expected,
      ]),
    },
    {
      corpus: new Map([
        ['d1', { title: 'First', text: 'one' }],
        ['d2', { title: '', text: 'two' }],
      ]),
      queries: new Map([
        ['q1', 'first query'],
        ['q2', 'second query'],
      ]),
      qrels: [
        [
          'q1',
          new Map([
            ['d1', 2],
            ['d2', 0],
          ]),
        ],
        ['q2', new Map([['d2', 1]])],
      ],
    },
  );
});

test('the message of the error names the folder and lists each problem', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('collection-', {
    files: {
      ...valid,
      'qrels.json': JSON.stringify({ q1: { d9: 1 }, q2: { d1: -1 } }),
    },
  });

  // Act
  const opened = new CollectionLoader(
    new DirFileSystem(folder.path),
    () => new JsonQrelsLayout(),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['test'] },
  ).load('test');

  // Assert
  await assert.rejects(opened, {
    name: 'TestCollectionError',
    message: `The test collection in ${folder.path} has 2 problems:\n- the qrels of the test collection judge the document "d9" for the query "q1", which its corpus lacks\n- the grade of "d1" for query "q2" is 0 or more in a graded collection, not -1`,
  });
});

test('two loads of the same folder give the same snapshot', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('collection-', {
    files: valid,
  });
  const loader = new CollectionLoader(
    new DirFileSystem(folder.path),
    () => new JsonQrelsLayout(),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['test'] },
  );

  // Act
  const first = await loader.load('test');
  const second = await loader.load('test');

  // Assert
  assert.equal(first.snapshot, second.snapshot);
});

test('one changed byte of corpus.jsonl changes the snapshot', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('collection-', {
    files: valid,
  });
  const loader = new CollectionLoader(
    new DirFileSystem(folder.path),
    () => new JsonQrelsLayout(),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['test'] },
  );
  const original = await loader.load('test');
  await writeFile(
    join(folder.path, 'corpus.jsonl'),
    valid['corpus.jsonl'].replace('one', 'onf'),
  );

  // Act
  const edited = await loader.load('test');

  // Assert
  assert.notEqual(edited.snapshot, original.snapshot);
});

test('a copy of the folder at another path gives the same snapshot', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('collection-', {
    files: valid,
  });
  await using copy = await new TemporaryFiles().directory('copy-', {
    files: valid,
  });

  // Act
  const original = await new CollectionLoader(
    new DirFileSystem(folder.path),
    () => new JsonQrelsLayout(),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['test'] },
  ).load('test');
  const copied = await new CollectionLoader(
    new DirFileSystem(copy.path),
    () => new JsonQrelsLayout(),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['test'] },
  ).load('test');

  // Assert
  assert.equal(copied.snapshot, original.snapshot);
});

test('the snapshot of a folder that is not there rejects with the FileNotFoundError that names the folder', async () => {
  // Arrange
  await using parent = await new TemporaryFiles().directory('collection-');
  const root = join(parent.path, 'data');
  const loader = new CollectionLoader(
    new DirFileSystem(root),
    () => new JsonQrelsLayout(),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['test'] },
  );

  // Act
  const snapshot = loader.snapshot();

  // Assert
  await assert.rejects(snapshot, (error) => {
    assert.ok(error instanceof FileNotFoundError);
    assert.equal(error.root, root);
    assert.equal(error.path, '.');
    return true;
  });
});

test('load of a split that the collection does not declare is refused with the splits it has, and does not type-check', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('collection-', {
    files: valid,
  });
  const loader = new CollectionLoader(
    new DirFileSystem(folder.path),
    () => new JsonQrelsLayout(),
    new HumanGrades({ relevance: 'graded' }),
    { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
  );

  // Act
  // @ts-expect-error the collection has no split "train"
  const loaded = loader.load('train');

  // Assert
  await assert.rejects(loaded, {
    name: UnknownSplitError.name,
    message: 'the collection has no split "train"; it has: dev, test',
  });
});

test("the type of a comparison names one of its collection's splits: it needs one of two splits, and may name the only one", () => {
  // Arrange
  const fileSystem = new DirFileSystem('collection');
  const evaluation = <const Splits extends readonly [string, ...string[]]>(
    splits: Splits,
  ) => ({
    collection: new CollectionLoader(
      fileSystem,
      () => new JsonQrelsLayout(),
      new HumanGrades({ relevance: 'graded' }),
      { ignoreIdenticalIds: false, splits },
    ),
    systems: { words, reverse: words },
    measures: [new NormalizedDcg({ k: 10 })],
  });
  const one = evaluation(['test']);
  const two = evaluation(['dev', 'test']);
  const design = {
    kind: 'all-pairs',
    systems: ['words', 'reverse'],
    measures: ['nDCG@10'],
  } as const;
  const test = { resamples: 1, seed: 1 };

  // Act
  const comparisons = [
    { evaluation: one, design, test } satisfies Comparison<typeof one>,
    { evaluation: two, design, test, split: 'dev' } satisfies Comparison<
      typeof two
    >,
    // @ts-expect-error a collection of two splits needs a split
    { evaluation: two, design, test } satisfies Comparison<typeof two>,
    {
      evaluation: two,
      design,
      test,
      // @ts-expect-error the collection has no split "train"
      split: 'train',
    } satisfies Comparison<typeof two>,
  ];

  // Assert
  assert.deepEqual(
    comparisons.map((comparison) =>
      'split' in comparison ? comparison.split : undefined,
    ),
    [undefined, 'dev', undefined, 'train'],
  );
});

const words: System<never> = () => {
  throw new Error('no system runs in a type test');
};
