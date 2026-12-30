import assert from 'node:assert/strict';

import { test } from '@testrig/parameterized';
import {
  NormalizedDcg,
  Qrels,
  RankedPrecision,
  ReciprocalRank,
  Run,
  Unjudged,
} from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';

import {
  type ColumnValues,
  type ColumnsData,
  EmptySliceError,
  JsonQrelsLayout,
  MemoryCorpus,
  OtherColumnsError,
  PairSlice,
  RefusedCollectionError,
  RetrievalEvaluator,
  SliceValueError,
  TestCollection,
} from './index.ts';
import { lines } from './testing/lines.ts';

type Rows = Readonly<Record<string, ColumnValues>>;
type Grades = Readonly<Record<string, Readonly<Record<string, number>>>>;

const graded = (
  documents: readonly string[],
  grades: Grades,
  ignoreIdenticalIds = false,
) =>
  new TestCollection({
    corpus: new MemoryCorpus(
      new Map(documents.map((id) => [id, { title: undefined, text: id }])),
    ),
    queries: new Map(Object.keys(grades).map((id) => [id, id])),
    qrels: new Qrels(
      new Map(
        Object.entries(grades).map(([query, documents]) => [
          query,
          new Map(Object.entries(documents)),
        ]),
      ),
    ),
    ignoreIdenticalIds,
  });

const columns = (queries: Rows, documents: Rows): ColumnsData => ({
  queries: new Map(Object.entries(queries)),
  documents: new Map(Object.entries(documents)),
});

// Each list from its first rank.
const ranked = (name: string, lists: Readonly<Record<string, string[]>>) =>
  new Run(
    new Map(
      Object.entries(lists).map(([query, ids]) => [
        query,
        ids.map((id, at) => ({ id, score: ids.length - at })),
      ]),
    ),
    { name },
  );

const proven = () =>
  new PairSlice({
    name: 'proven',
    query: { proven: true },
    document: { proven: true },
  });

const YES = { proven: true };
const NO = { proven: false };
const NOT_KNOWN = { proven: null };

// No grade: `new` and `extra`. The grade -1 of `hole` is in the pool and no
// judgment.
const DOCUMENTS = {
  good: YES,
  bad: YES,
  hole: YES,
  new: YES,
  loose: NO,
  extra: NO,
  blank: NOT_KNOWN,
};
const QUERIES = { q1: YES, q2: YES, q3: NO, q4: NOT_KNOWN };
const GRADES = {
  q1: { good: 1, bad: 0, hole: -1, loose: 1, blank: 1 },
  q2: { bad: 0, loose: 1 },
  q3: { good: 1 },
  q4: { good: 1 },
};
const mixed = () => graded(Object.keys(DOCUMENTS), GRADES);
const mixedColumns = () => columns(QUERIES, DOCUMENTS);

test('a slice scores as if each document outside it were not in the collection, and keeps one with no grade as not relevant', () => {
  // In the slice the list of q1 is new, bad, good. The relevant document would
  // be second if `new` left with the others, and sixth if none left.
  const run = ranked('bm25', {
    q1: ['loose', 'extra', 'blank', 'new', 'bad', 'good'],
    q2: ['loose', 'bad'],
    q3: ['good'],
    q4: ['good'],
  });
  const measures = [
    new ReciprocalRank(),
    new NormalizedDcg({ k: 10 }),
    new RankedPrecision({ k: 3 }),
    new Unjudged({ k: 2 }),
  ];
  const collection = mixed();

  const [evaluation] = proven()
    .of(collection, mixedColumns())
    .evaluate([run], measures);

  assert.deepEqual(evaluation, {
    run: 'bm25',
    scores: new Map([
      ['RR', new Map([['q1', 1 / 3]])],
      // The gain 1 at rank 3, whose discount is log2(4), of an ideal 1.
      ['nDCG@10', new Map([['q1', 1 / 2]])],
      ['P@3', new Map([['q1', 1 / 3]])],
      ['Unjudged@2', new Map([['q1', 1 / 2]])],
    ]),
    meanScores: new Map([
      ['RR', 1 / 3],
      ['nDCG@10', 1 / 2],
      ['P@3', 1 / 3],
      ['Unjudged@2', 1 / 2],
    ]),
  });
  assert.deepEqual(
    new RetrievalEvaluator(collection, measures).evaluate(run).scores.get('RR'),
    new Map([
      ['q1', 1],
      ['q2', 1],
      ['q3', 1],
      ['q4', 1],
    ]),
  );
});

test('the counts say how much of the collection the slice holds', () => {
  const { counts } = proven().of(mixed(), mixedColumns());

  assert.deepEqual(counts, {
    queries: { scored: 1, of: 4, withoutRelevant: 1, unknown: 1 },
    // good and bad of q1, of the 4 judged pairs of q1, the 2 of q2, and one
    // each of q3 and q4.
    pairs: { judged: 2, of: 8, relevant: 1 },
    documents: { matching: 4, of: 7, unknown: 1 },
  });
});

const UNMATCHED = [
  { which: 'has another value', row: NO, unknown: 0 },
  { which: 'has a null', row: NOT_KNOWN, unknown: 1 },
];

void test.each(UNMATCHED, ({ which, row, unknown }) =>
  test(`a query whose row ${which} leaves the mean`, () => {
    const collection = graded(['a', 'b'], { q1: { a: 1 }, q2: { a: 1 } });
    const rows = columns({ q1: YES, q2: row }, { a: YES, b: YES });

    const sliced = proven().of(collection, rows);
    const [evaluation] = sliced.evaluate(
      [ranked('bm25', { q1: ['b', 'a'], q2: ['a'] })],
      [new ReciprocalRank()],
    );

    assert.deepEqual(evaluation?.scores.get('RR'), new Map([['q1', 1 / 2]]));
    assert.equal(evaluation.meanScores.get('RR'), 1 / 2);
    assert.deepEqual(sliced.counts.queries, {
      scored: 1,
      of: 2,
      withoutRelevant: 0,
      unknown,
    });
  }),
);

void test.each(UNMATCHED, ({ which, row, unknown }) =>
  test(`a document whose row ${which} leaves the run and the qrels`, () => {
    const collection = graded(['a', 'b'], { q1: { a: 1, b: 1 } });
    const rows = columns({ q1: YES }, { a: YES, b: row });

    const sliced = proven().of(collection, rows);
    const [evaluation] = sliced.evaluate(
      [ranked('bm25', { q1: ['b', 'a'] })],
      [new ReciprocalRank(), new NormalizedDcg({ k: 10 })],
    );

    // With b in the run RR is 1/2, and with b in the qrels nDCG@10 is below 1.
    assert.deepEqual(
      evaluation?.meanScores,
      new Map([
        ['RR', 1],
        ['nDCG@10', 1],
      ]),
    );
    assert.deepEqual(sliced.counts.pairs, { judged: 1, of: 2, relevant: 1 });
    assert.deepEqual(sliced.counts.documents, {
      matching: 1,
      of: 2,
      unknown,
    });
  }),
);

test('a query that keeps no relevant pair leaves the mean and is counted', () => {
  const collection = graded(['a', 'b'], {
    q1: { a: 1 },
    q2: { a: 0, b: 1 },
    q3: { b: 1 },
  });
  const rows = columns({ q1: YES, q2: YES, q3: YES }, { a: YES, b: NO });

  const sliced = proven().of(collection, rows);
  const [evaluation] = sliced.evaluate(
    [ranked('bm25', { q1: ['a'], q2: ['a'], q3: ['a'] })],
    [new ReciprocalRank()],
  );

  assert.deepEqual(evaluation?.scores.get('RR'), new Map([['q1', 1]]));
  assert.equal(evaluation.meanScores.get('RR'), 1);
  assert.deepEqual(sliced.counts, {
    queries: { scored: 1, of: 3, withoutRelevant: 2, unknown: 0 },
    pairs: { judged: 1, of: 4, relevant: 1 },
    documents: { matching: 1, of: 2, unknown: 0 },
  });
});

test('a query of the slice whose whole list is outside it scores 0', () => {
  const collection = graded(['a', 'b'], { q1: { a: 1 }, q2: { a: 1 } });
  const rows = columns({ q1: YES, q2: YES }, { a: YES, b: NO });

  const [evaluation] = proven()
    .of(collection, rows)
    .evaluate(
      [ranked('bm25', { q1: ['a'], q2: ['b'] })],
      [new ReciprocalRank()],
    );

  assert.deepEqual(
    evaluation?.scores.get('RR'),
    new Map([
      ['q1', 1],
      ['q2', 0],
    ]),
  );
});

test('a document that the corpus lacks leaves the run, as its row is not there to match', () => {
  const collection = graded(['a'], { q1: { a: 1 } });

  const [evaluation] = proven()
    .of(collection, columns({ q1: YES }, { a: YES }))
    .evaluate([ranked('bm25', { q1: ['gone', 'a'] })], [new ReciprocalRank()]);

  assert.equal(evaluation?.meanScores.get('RR'), 1);
});

void test.each(
  [
    { ignoreIdenticalIds: true, what: 'drops', reciprocalRank: 1 },
    { ignoreIdenticalIds: false, what: 'keeps', reciprocalRank: 1 / 2 },
  ],
  ({ ignoreIdenticalIds, what, reciprocalRank }) =>
    test(`a slice of a collection with ignoreIdenticalIds ${ignoreIdenticalIds ? 'on' : 'off'} ${what} each query's own document`, () => {
      const collection = graded(
        ['q1', 'a'],
        { q1: { a: 1 } },
        ignoreIdenticalIds,
      );

      const [evaluation] = proven()
        .of(collection, columns({ q1: YES }, { q1: YES, a: YES }))
        .evaluate(
          [ranked('bm25', { q1: ['q1', 'a'] })],
          [new ReciprocalRank()],
        );

      assert.equal(evaluation?.meanScores.get('RR'), reciprocalRank);
    }),
);

test('evaluate gives each run its own evaluation, in the order of the runs', () => {
  const collection = graded(['a', 'b'], { q1: { a: 1 } });

  const evaluations = proven()
    .of(collection, columns({ q1: YES }, { a: YES, b: YES }))
    .evaluate(
      [
        ranked('second', { q1: ['b', 'a'] }),
        ranked('first', { q1: ['a', 'b'] }),
      ],
      [new ReciprocalRank()],
    );

  assert.deepEqual(
    evaluations.map(({ run, meanScores }) => [run, meanScores.get('RR')]),
    [
      ['second', 1 / 2],
      ['first', 1],
    ],
  );
});

test('two slices of one collection each hold their own part', () => {
  const collection = graded(['a', 'b'], {
    q1: { a: 1, b: 0 },
    q2: { a: 0, b: 1 },
  });
  const rows = columns(
    {
      q1: { proven: true, kind: 'bug' },
      q2: { proven: true, kind: 'task' },
    },
    { a: YES, b: YES },
  );
  const bugs = new PairSlice({
    name: 'bugs',
    query: { kind: 'bug' },
    document: { proven: true },
  });

  const counts = [proven(), bugs].map(
    (slice) => slice.of(collection, rows).counts,
  );

  assert.deepEqual(
    counts.map(({ queries, pairs }) => [queries.scored, pairs.judged]),
    [
      [2, 4],
      [1, 2],
    ],
  );
});

test('a row matches with each named value, and a null beside another value is no unknown row', () => {
  const collection = graded(['a'], {
    both: { a: 1 },
    one: { a: 1 },
    nullAndMatch: { a: 1 },
    nullAndOther: { a: 1 },
  });
  const rows = columns(
    {
      both: { proven: true, kind: 'bug' },
      one: { proven: true, kind: 'task' },
      nullAndMatch: { proven: null, kind: 'bug' },
      nullAndOther: { proven: null, kind: 'task' },
    },
    { a: YES },
  );
  const slice = new PairSlice({
    name: 'proven-bugs',
    query: { proven: true, kind: 'bug' },
    document: { proven: true },
  });

  const { queries } = slice.of(collection, rows).counts;

  assert.deepEqual(queries, {
    scored: 1,
    of: 4,
    withoutRelevant: 0,
    unknown: 1,
  });
});

test('a relevant pair of the slice can have a grade above 1', () => {
  const collection = graded(['a', 'b'], { q1: { a: 2, b: 0 } });

  const { counts } = proven().of(
    collection,
    columns({ q1: YES }, { a: YES, b: YES }),
  );

  assert.equal(counts.queries.scored, 1);
  assert.equal(counts.pairs.relevant, 1);
});

// Grades 0, 1 and 2, and measures that take a grade of 2 as relevant: q1 keeps
// a pair of the grade 1 alone, and so does it in a collection without b.
test('a measure of a higher relevance level scores a query of the slice as RetrievalEvaluator scores it on a collection that holds the slice alone', () => {
  const measures = [
    new ReciprocalRank({ relevanceLevel: 2 }),
    new RankedPrecision({ k: 2, relevanceLevel: 2 }),
    new NormalizedDcg({ k: 10 }),
  ];
  const run = ranked('bm25', { q1: ['b', 'c', 'a'], q2: ['b', 'a', 'c'] });
  const collection = graded(['a', 'b', 'c'], {
    q1: { a: 1, b: 2, c: 0 },
    q2: { a: 2, c: 1 },
  });
  const alone = graded(['a', 'c'], { q1: { a: 1, c: 0 }, q2: { a: 2, c: 1 } });

  const slice = proven().of(
    collection,
    columns({ q1: YES, q2: YES }, { a: YES, b: NO, c: YES }),
  );

  const [evaluation] = slice.evaluate([run], measures);
  assert.deepEqual(
    evaluation,
    new RetrievalEvaluator(alone, measures).evaluate(
      ranked('bm25', { q1: ['c', 'a'], q2: ['a', 'c'] }),
    ),
  );
  assert.deepEqual(
    evaluation.scores.get('RR(rel=2)'),
    new Map([
      ['q1', 0],
      ['q2', 1],
    ]),
  );
  assert.deepEqual(slice.counts.queries, {
    scored: 2,
    of: 2,
    withoutRelevant: 0,
    unknown: 0,
  });
});

test('columns can hold a query that the collection lacks, as the queries of a split that no one judged yet, and no count holds it', () => {
  const { queries } = proven().of(
    graded(['a'], { q1: { a: 1 } }),
    columns({ q1: YES, notJudged: YES, nullRow: NOT_KNOWN }, { a: YES }),
  ).counts;

  assert.deepEqual(queries, {
    scored: 1,
    of: 1,
    withoutRelevant: 0,
    unknown: 0,
  });
});

const emptySlices = [
  {
    empty: 'whose matching queries have no relevant pair',
    queries: { q1: NO, q2: YES },
    documents: { a: NO, b: YES, new: YES },
    counts: '1 of 2 queries match, and 2 of 3 documents',
  },
  {
    empty: 'whose value only a query of another split has',
    queries: { q1: NO, q2: NO, ofAnotherSplit: YES },
    documents: { a: YES, b: YES, new: YES },
    counts: '0 of 2 queries match, and 3 of 3 documents',
  },
];

void test.each(emptySlices, ({ empty, queries, documents, counts }) =>
  test(`of refuses a slice ${empty} with an EmptySliceError, whose message counts what matches`, () => {
    // Arrange
    const collection = graded(['a', 'b', 'new'], {
      q1: { a: 1 },
      q2: { a: 1, b: 0 },
    });

    // Act
    const slice = () => proven().of(collection, columns(queries, documents));

    // Assert
    assert.throws(slice, (error: unknown) => {
      assert.ok(error instanceof EmptySliceError);
      assert.ok(!(error instanceof RefusedCollectionError));
      assert.equal(
        error.message,
        `no query of the slice "proven" has a relevant pair in it, so no measure has a value: ${counts}`,
      );
      return true;
    });
  }),
);

const refusedParts = [
  ...(['query', 'document'] as const).map((side) => ({
    refusal: `a value that no ${side} row has`,
    refusedAs: SliceValueError,
    queries:
      side === 'query' ? { q1: NO, q2: NOT_KNOWN } : { q1: YES, q2: YES },
    documents:
      side === 'document'
        ? { a: NO, b: NO, new: NOT_KNOWN }
        : { a: YES, b: YES, new: YES },
    message: `the slice "proven" names the boolean true for the column "proven" of the ${side}, and 0 of ${side === 'query' ? 2 : 3} rows have it`,
  })),
  {
    refusal: 'columns that lack a judged query',
    refusedAs: OtherColumnsError,
    queries: { q1: YES },
    documents: { a: YES, b: YES },
    message:
      'the columns for the slice "proven" have no row of the query "q2", which the qrels of the collection judge',
  },
  {
    refusal: 'columns that lack a judged document',
    refusedAs: OtherColumnsError,
    queries: { q1: YES, q2: YES },
    documents: { b: YES },
    message:
      'the columns for the slice "proven" have no row of the document "a", which the qrels of the collection judge',
  },
  {
    refusal: 'columns that lack a document that no one judged',
    refusedAs: OtherColumnsError,
    queries: { q1: YES, q2: YES },
    documents: { a: YES, b: YES },
    message:
      'the columns for the slice "proven" have rows of 2 documents, and the corpus of the collection holds 3: read them from the files of the collection',
  },
  {
    refusal: 'columns with a document that the corpus lacks',
    refusedAs: OtherColumnsError,
    queries: { q1: YES, q2: YES },
    documents: { a: YES, b: YES, new: YES, x: YES },
    message:
      'the columns for the slice "proven" have a row of the document "x", which the corpus of the collection lacks',
  },
  ...(['query', 'document'] as const).map((side) => ({
    refusal: `a ${side} whose value is of another type than that of the slice`,
    refusedAs: SliceValueError,
    queries: { q1: YES, q2: side === 'query' ? { proven: 'true' } : YES },
    documents: {
      a: YES,
      b: side === 'document' ? { proven: 'true' } : YES,
      new: YES,
    },
    message: `the slice "proven" names the boolean true for the column "proven" of the ${side}, and the row "${side === 'query' ? 'q2' : 'b'}" holds the string "true"`,
  })),
];

void test.each(
  refusedParts,
  ({ refusal, refusedAs, queries, documents, message }) =>
    test(`of refuses ${refusal} with the error ${refusedAs.name}, which is no EmptySliceError`, () => {
      const collection = graded(['a', 'b', 'new'], {
        q1: { a: 1 },
        q2: { a: 1, b: 0 },
      });

      assert.throws(
        () => proven().of(collection, columns(queries, documents)),
        (error: unknown) => {
          assert.ok(error instanceof refusedAs);
          assert.ok(!(error instanceof EmptySliceError));
          assert.equal(error.message, message);
          return true;
        },
      );
    }),
);

test('of refuses columns that were read for another slice', () => {
  const collection = graded(['a'], { q1: { a: 1 } });

  assert.throws(
    () => proven().of(collection, columns({ q1: { kind: 'bug' } }, { a: YES })),
    {
      name: 'RangeError',
      message:
        'The rows have no column "proven": read them with the columns() of the slice',
    },
  );
});

const refusedDeclarations = [
  ...['', '.', '..', 'a/b', 'a\\b', 'a\0b'].map((name) => ({
    refusal: `the name ${JSON.stringify(name)}`,
    change: { name },
    message: `The name of a slice is the name of a folder, not ${JSON.stringify(name)}`,
  })),
  ...(['query', 'document'] as const).flatMap((side) => [
    {
      refusal: `no column of the ${side}`,
      change: { [side]: {} },
      message: `The slice "proven" names no column of the ${side}: a pair slice names one or more for the query and for the document`,
    },
    ...['_id', 'id'].map((id) => ({
      refusal: `the column ${id} of the ${side}`,
      change: { [side]: { proven: true, [id]: 'x' } },
      message: `The slice "proven" names the column "${id}" of the ${side}, which a layout reads as the id of a row`,
    })),
  ]),
];

void test.each(refusedDeclarations, ({ refusal, change, message }) =>
  test(`a PairSlice with ${refusal} is a RangeError`, () => {
    assert.throws(
      () =>
        new PairSlice({ name: 'proven', query: YES, document: YES, ...change }),
      { name: 'RangeError', message },
    );
  }),
);

test('two declarations of one slice have one JSON, whatever the order of their columns', () => {
  const one = new PairSlice({
    name: 'proven-bugs',
    query: { proven: true, kind: 'bug' },
    document: { proven: true },
  });
  const other = new PairSlice({
    document: { proven: true },
    query: { kind: 'bug', proven: true },
    name: 'proven-bugs',
  });

  assert.equal(
    JSON.stringify(one),
    '{"name":"proven-bugs","query":{"kind":"bug","proven":true},"document":{"proven":true}}',
  );
  assert.equal(JSON.stringify(other), JSON.stringify(one));
});

// The document of each pair, and what of the pair the rows decide.
const pairsOfSlice = [
  { query: 'q1', document: 'good', membership: 'inside' },
  { query: 'q1', document: 'loose', membership: 'outside' },
  { query: 'q3', document: 'good', membership: 'outside' },
  { query: 'q1', document: 'blank', membership: 'unknown' },
  { query: 'q4', document: 'good', membership: 'unknown' },
  { query: 'q4', document: 'blank', membership: 'unknown' },
  { query: 'q4', document: 'loose', membership: 'outside' },
  { query: 'q3', document: 'blank', membership: 'outside' },
] as const;

void test.each(pairsOfSlice, ({ query, document, membership }) =>
  test(`the pair of ${query} and ${document} is ${membership === 'unknown' ? 'not known to be in the slice' : `${membership} the slice`}`, () => {
    // Act
    const found = proven().membership({ query, document }, mixedColumns());

    // Assert
    assert.equal(found, membership);
  }),
);

test('a pair of a query that no relevant document of the slice answers is inside it, though no score counts the query', () => {
  // Arrange
  const slice = proven();
  const { counts } = slice.of(mixed(), mixedColumns());

  // Act
  const found = slice.membership(
    { query: 'q2', document: 'bad' },
    mixedColumns(),
  );

  // Assert
  assert.equal(counts.queries.withoutRelevant, 1);
  assert.equal(found, 'inside');
});

test('a pair whose document the columns lack is refused by name', () => {
  assert.throws(
    () =>
      proven().membership({ query: 'q1', document: 'gone' }, mixedColumns()),
    (error) =>
      error instanceof OtherColumnsError &&
      error.message.includes('no row of the document "gone"'),
  );
});

const valuesOfNoRow = [
  {
    side: 'query',
    rows: columns({ q1: NO, q2: NOT_KNOWN }, { a: YES }),
    message:
      'the slice "proven" names the boolean true for the column "proven" of the query, and 0 of 2 rows have it',
  },
  {
    side: 'document',
    rows: columns({ q1: YES }, { a: NO, b: NOT_KNOWN, new: NO }),
    message:
      'the slice "proven" names the boolean true for the column "proven" of the document, and 0 of 3 rows have it',
  },
];

void test.each(valuesOfNoRow, ({ side, rows, message }) =>
  test(`membership refuses a value that no ${side} row has, for a pair with another value and for one with a null`, () => {
    for (const query of rows.queries.keys())
      for (const document of rows.documents.keys())
        assert.throws(
          () => proven().membership({ query, document }, rows),
          (error: unknown) => {
            assert.ok(error instanceof SliceValueError);
            assert.equal(error.message, message);
            return true;
          },
        );
  }),
);

test('a pair is outside the slice when only rows of other pairs have its values', () => {
  // Arrange
  const rows = columns({ q1: NO, ofAnotherSplit: YES }, { a: NO, new: YES });

  // Act
  const found = proven().membership({ query: 'q1', document: 'a' }, rows);

  // Assert
  assert.equal(found, 'outside');
});

test('a slice reads its columns through the layout that reads the collection', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('slice-', {
    files: {
      'corpus.jsonl': lines(
        { _id: 'a', text: 'a', proven: true },
        { _id: 'b', text: 'b', proven: false },
      ),
      'queries.jsonl': lines(
        { _id: 'q1', text: 'one', sure: 'yes' },
        { _id: 'q2', text: 'two' },
      ),
      'qrels.json': '{"q1": {"a": 1, "b": 1}, "q2": {"a": 1}}',
    },
  });
  const files = new DirFileSystem(folder.path);
  const layout = new JsonQrelsLayout();
  const slice = new PairSlice({
    name: 'sure',
    query: { sure: 'yes' },
    document: { proven: true },
  });

  // Act
  const { counts } = slice.of(
    new TestCollection({
      ...(await layout.read(files)),
      ignoreIdenticalIds: false,
    }),
    await layout.readColumns(files, slice.columns()),
  );

  // Assert
  assert.deepEqual(counts, {
    queries: { scored: 1, of: 2, withoutRelevant: 0, unknown: 1 },
    pairs: { judged: 1, of: 3, relevant: 1 },
    documents: { matching: 1, of: 2, unknown: 0 },
  });
});
