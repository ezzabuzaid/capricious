import assert from 'node:assert/strict';

import { test } from '@testrig/parameterized';
import { Qrels, RefusedDataError } from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';

import {
  BeirLayout,
  type Corpus,
  type Document,
  EmptyIdError,
  JsonQrelsLayout,
  MemoryCorpus,
  MtebLayout,
  Pool,
  TestCollection,
  Topics,
  TopicsWithQrels,
} from './index.ts';

type Ids = { readonly query: string; readonly document: string };

// The parts of a collection that a host builds from one query and one document.
class Parts {
  readonly ids: Ids;

  constructor(query: string, document: string) {
    this.ids = { query, document };
  }

  judged(): Map<string, Map<string, number>> {
    return new Map([[this.ids.query, new Map([[this.ids.document, 1]])]]);
  }

  qrels(): Qrels {
    return new Qrels(this.judged());
  }

  corpus(): Corpus {
    return new MemoryCorpus(
      new Map([[this.ids.document, { title: undefined, text: 'x' }]]),
    );
  }

  // A corpus of a host's own class, which no constructor of the package checks.
  hostCorpus(): Corpus {
    const { document } = this.ids;
    const held: Document = { title: undefined, text: 'x' };
    return {
      size: 1,
      has: (id) => id === document,
      get: (id) => Promise.resolve(id === document ? held : undefined),
      async *[Symbol.asyncIterator]() {
        yield [document, await Promise.resolve(held)];
      },
    };
  }

  topics(corpus = this.corpus()): Topics {
    return new Topics({
      corpus,
      queries: new Map([[this.ids.query, 'one']]),
      ignoreIdenticalIds: false,
    });
  }

  collection(): TestCollection {
    return new TestCollection({
      corpus: this.corpus(),
      queries: new Map([[this.ids.query, 'one']]),
      qrels: this.qrels(),
      ignoreIdenticalIds: false,
    });
  }
}

const GOOD = new Parts('q1', 'd1');
const EMPTY_QUERY = new Parts('', 'd1');
const EMPTY_DOCUMENT = new Parts('q1', '');
const SPACES = new Parts(' ', ' ');
const ZEROS = new Parts('0', '0');

const KEPT = [
  { id: 'an id that is one space', parts: SPACES },
  { id: "the id '0'", parts: ZEROS },
];

const EMPTY_IN_CORPUS =
  'a document id of the corpus is a non-empty string, not ""';
const EMPTY_IN_QUERIES =
  'a query id of a test collection is a non-empty string, not ""';

void test.each(
  [
    {
      name: 'new MemoryCorpus, a document id',
      build: () => EMPTY_DOCUMENT.corpus(),
      message: EMPTY_IN_CORPUS,
    },
    {
      name: 'new Topics, a query id',
      build: () => EMPTY_QUERY.topics(),
      message: EMPTY_IN_QUERIES,
    },
    {
      name: "new Topics, a document id of a host's own Corpus",
      build: () => EMPTY_DOCUMENT.topics(EMPTY_DOCUMENT.hostCorpus()),
      message:
        'a document id of the corpus of a test collection is a non-empty string, not ""',
    },
    {
      name: 'new TopicsWithQrels, a query id that its qrels do not judge',
      build: () =>
        new TopicsWithQrels({
          corpus: GOOD.corpus(),
          queries: new Map([
            ['q1', 'one'],
            ['', 'none'],
          ]),
          qrels: GOOD.qrels(),
          ignoreIdenticalIds: false,
        }),
      message: EMPTY_IN_QUERIES,
    },
    {
      name: 'new Pool, a query id',
      build: () => new Pool(EMPTY_QUERY.judged()),
      message: 'a query id of the pool is a non-empty string, not ""',
    },
    {
      name: 'new Pool, a document id',
      build: () => new Pool(EMPTY_DOCUMENT.judged()),
      message:
        'a document id of the query "q1" of the pool is a non-empty string, not ""',
    },
    {
      name: 'new MemoryCorpus, a second document id',
      build: () =>
        new MemoryCorpus(
          new Map([
            ['d1', { title: undefined, text: 'x' }],
            ['', { title: undefined, text: 'x' }],
          ]),
        ),
      message: EMPTY_IN_CORPUS,
    },
  ],
  ({ name, build, message }) =>
    test(`${name} that is the empty string is refused with an EmptyIdError`, () => {
      assert.throws(build, (error: unknown) => {
        assert.ok(error instanceof EmptyIdError);
        assert.equal(error.message, message);
        return true;
      });
    }),
);

// The documents of each query, with an empty id that is not the first entry.
const LATER: readonly {
  readonly place: string;
  readonly ids: Readonly<Record<string, readonly string[]>>;
  readonly which: string;
}[] = [
  {
    place: 'the second query id',
    ids: { q1: ['d1'], '': ['d1'] },
    which: 'query id',
  },
  {
    place: 'the second document id of a query',
    ids: { q1: ['d1', ''] },
    which: 'document id of the query "q1"',
  },
  {
    place: 'a document id of the second query',
    ids: { q1: ['d1'], q2: [''] },
    which: 'document id of the query "q2"',
  },
];

void test.each(LATER, ({ place, ids, which }) =>
  test(`new Pool refuses the empty string as ${place}`, () => {
    const judged = new Map(
      Object.entries(ids).map(([query, documents]) => [
        query,
        new Map(documents.map((document) => [document, 1])),
      ]),
    );

    assert.throws(
      () => new Pool(judged),
      (error: unknown) => {
        assert.ok(error instanceof EmptyIdError);
        assert.equal(
          error.message,
          `a ${which} of the pool is a non-empty string, not ""`,
        );
        return true;
      },
    );
  }),
);

// The one query and its one document in the qrels, for a comparison of ids.
const idsIn = (qrels: Qrels): Ids[] =>
  [...qrels.queries].flatMap((query) =>
    [...qrels.case(query).expected.keys()].map((document) => ({
      query,
      document,
    })),
  );

test('a Topics keeps its queries when the host then sets an empty id in the map that it was built from', () => {
  // Arrange
  const queries = new Map([['q1', 'one']]);
  const topics = new Topics({
    corpus: GOOD.corpus(),
    queries,
    ignoreIdenticalIds: false,
  });

  // Act
  queries.set('', 'none');

  // Assert
  assert.deepEqual([...topics.queries.keys()], ['q1']);
});

// The types that the writers take.
void test.each(
  [
    {
      name: 'the write of a layout, a TestCollection,',
      build: (parts: Parts) => parts.collection(),
      refusals: {
        query: {
          by: RefusedDataError,
          message: 'a query id of the qrels is a non-empty string, not ""',
        },
        document: { by: EmptyIdError, message: EMPTY_IN_CORPUS },
      },
    },
    {
      name: 'the write of a layout, a Topics,',
      build: (parts: Parts) => parts.topics(),
      refusals: {
        query: { by: EmptyIdError, message: EMPTY_IN_QUERIES },
        document: { by: EmptyIdError, message: EMPTY_IN_CORPUS },
      },
    },
  ].flatMap(({ name, build, refusals }) => [
    {
      name,
      id: 'query id',
      build: () => build(EMPTY_QUERY),
      ...refusals.query,
    },
    {
      name,
      id: 'document id',
      build: () => build(EMPTY_DOCUMENT),
      ...refusals.document,
    },
  ]),
  ({ name, id, build, by, message }) =>
    test(`the input of ${name} is refused with an empty ${id}`, () => {
      assert.throws(build, (error: unknown) => {
        assert.ok(error instanceof by);
        assert.equal(error.message, message);
        return true;
      });
    }),
);

const layouts = [
  { name: 'beirLayout.write', layout: new BeirLayout({ split: 'test' }) },
  { name: 'jsonQrelsLayout.write', layout: new JsonQrelsLayout() },
  { name: 'mtebLayout.write', layout: new MtebLayout({ split: 'test' }) },
];

// Each row builds the input of its writer, writes it and gives the ids that its
// reader reads back.
const writers = [
  ...layouts.map(({ name, layout }) => ({
    name: `${name} of a TestCollection`,
    writeAndRead: async (parts: Parts) => {
      await using folder = await new TemporaryFiles().directory('empty-id-');
      await layout.write(parts.collection(), folder.path);
      const { qrels } = await layout.read(new DirFileSystem(folder.path));
      return idsIn(qrels);
    },
  })),
  ...layouts.map(({ name, layout }) => ({
    name: `${name} of Topics`,
    writeAndRead: async (parts: Parts) => {
      await using folder = await new TemporaryFiles().directory('empty-id-');
      await layout.write(parts.topics(), folder.path);
      const { corpus, queries } = await layout.readTopics(
        new DirFileSystem(folder.path),
      );
      const documents = await Array.fromAsync(corpus);
      return [...queries.keys()].flatMap((query) =>
        documents.map(([document]) => ({ query, document })),
      );
    },
  })),
];

void test.each(
  writers.flatMap((writer) => KEPT.map((kept) => ({ ...writer, ...kept }))),
  ({ name, writeAndRead, id, parts }) =>
    test(`${name} writes ${id}, and its reader reads it back`, async () => {
      assert.deepEqual(await writeAndRead(parts), [parts.ids]);
    }),
);

void test.each(KEPT, ({ id, parts }) =>
  test(`new Pool takes ${id}`, () => {
    const pool = new Pool(parts.judged());

    assert.deepEqual([...pool.qrels.keys()], [parts.ids.query]);
  }),
);
