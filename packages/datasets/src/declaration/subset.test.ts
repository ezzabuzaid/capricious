import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import { SQLiteDestination, View } from '@eltjs/elt-sqlite';
import { TemporaryFiles } from '@zukhruf/fs';

import {
  Corpus,
  DeclaredNameError,
  InvalidDeclaration,
  RepeatedNameError,
  Split,
  Subset,
  WrongPartError,
} from '../index.ts';

function viewsIn(path: string) {
  const into = new SQLiteDestination({ path });
  return {
    corpus: new Corpus({
      view: new View({
        into,
        name: 'gold_corpus',
        description: 'The documents a query is searched against.',
        columns: { _id: 'The document id.', text: 'The document text.' },
        sql: "SELECT 'd1' AS _id, 'a document' AS text",
      }),
    }),
    queries: new View({
      into,
      name: 'gold_queries',
      description: 'The queries of the subset.',
      columns: { _id: 'The query id.', text: 'The query text.' },
      sql: "SELECT 'q1' AS _id, 'a query' AS text",
    }),
    qrels: new View({
      into,
      name: 'gold_qrels',
      description: 'The graded pairs of query and document.',
      columns: {
        'query-id': 'The query id.',
        'corpus-id': 'The document id.',
        score: 'The grade.',
      },
      sql: 'SELECT \'q1\' AS "query-id", \'d1\' AS "corpus-id", 1 AS score',
    }),
  };
}

test('a subset keeps its name, its corpus and its queries and qrels views', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  const subset = new Subset({
    name: 'similar_2',
    ...views,
    splits: [new Split({ name: 'dev', role: 'dev' })],
  });

  assert.equal(subset.name, 'similar_2');
  assert.equal(subset.corpus, views.corpus);
  assert.equal(subset.queries, views.queries);
  assert.equal(subset.qrels, views.qrels);
});

test('a subset name with a dash is kept, as Hugging Face config names allow it', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  const subset = new Subset({
    name: 'near-duplicate',
    ...views,
    splits: [new Split({ name: 'dev', role: 'dev' })],
  });

  assert.equal(subset.name, 'near-duplicate');
});

test('a subset with a blank name is refused with InvalidDeclaration', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  assert.throws(
    () =>
      new Subset({
        name: ' ',
        ...views,
        splits: [new Split({ name: 'dev', role: 'dev' })],
      }),
    InvalidDeclaration,
  );
});

test('a subset named with a slash, which Hugging Face datasets refuses in a config name (builder.py:128, naming.py:31), is refused with InvalidDeclaration', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  assert.throws(
    () =>
      new Subset({
        name: 'search/v2',
        ...views,
        splits: [new Split({ name: 'dev', role: 'dev' })],
      }),
    InvalidDeclaration,
  );
});

test('a subset named with a colon, which Hugging Face datasets refuses in a config name (builder.py:128, naming.py:31), is refused with InvalidDeclaration', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  assert.throws(
    () =>
      new Subset({
        name: 'search:v2',
        ...views,
        splits: [new Split({ name: 'dev', role: 'dev' })],
      }),
    InvalidDeclaration,
  );
});

test('a subset named with a space, outside the letters, digits, dash and underscore a config name, a glob and a path segment all take, is refused with InvalidDeclaration', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  assert.throws(
    () =>
      new Subset({
        name: 'search v2',
        ...views,
        splits: [new Split({ name: 'dev', role: 'dev' })],
      }),
    InvalidDeclaration,
  );
});

test('a subset named with a dot, outside the letters, digits, dash and underscore a config name, a glob and a path segment all take, is refused with InvalidDeclaration', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  assert.throws(
    () =>
      new Subset({
        name: 'search.v2',
        ...views,
        splits: [new Split({ name: 'dev', role: 'dev' })],
      }),
    InvalidDeclaration,
  );
});

test('a subset keeps its splits in their order', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));
  const held = new Split({ name: 'test', role: 'test' });
  const dev = new Split({ name: 'dev', role: 'dev' });

  const subset = new Subset({ name: 'search', ...views, splits: [held, dev] });

  assert.deepEqual(subset.splits, [held, dev]);
});

test('a subset keeps its splits when the caller later changes its array', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));
  const dev = new Split({ name: 'dev', role: 'dev' });
  const splits = [dev];
  const subset = new Subset({ name: 'search', ...views, splits });

  splits.push(new Split({ name: 'test', role: 'test' }));

  assert.deepEqual(subset.splits, [dev]);
});

test('a subset with an empty splits list is refused with InvalidDeclaration', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  assert.throws(
    () => new Subset({ name: 'search', ...views, splits: [] }),
    InvalidDeclaration,
  );
});

test('a subset with two splits of one name is refused with InvalidDeclaration', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  assert.throws(
    () =>
      new Subset({
        name: 'search',
        ...views,
        splits: [
          new Split({ name: 'fresh', role: 'dev' }),
          new Split({ name: 'fresh', role: 'test' }),
        ],
      }),
    InvalidDeclaration,
  );
});

test('a subset without qrels is accepted and has none', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const { corpus, queries } = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  const subset = new Subset({
    name: 'search',
    corpus,
    queries,
    splits: [new Split({ name: 'dev', role: 'dev' })],
  });

  assert.equal(subset.qrels, undefined);
});

test('a View in the place of the corpus is refused with one line that names the subset and says what to write', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  assert.throws(
    () =>
      Reflect.construct(Subset, [
        {
          name: 'search',
          ...views,
          corpus: views.corpus.view,
          splits: [new Split({ name: 'dev', role: 'dev' })],
        },
      ]),
    {
      name: WrongPartError.name,
      message:
        'Subset search has a corpus that is not a Corpus: write new Corpus({ view }).',
    },
  );
});

test('a plain object with the fields of a Corpus is refused as a View is', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));
  const { view, features } = views.corpus;
  const corpus = { view, features };
  // The typecheck proves that the types refuse it too.
  true satisfies typeof corpus extends Corpus ? false : true;

  assert.throws(
    () =>
      Reflect.construct(Subset, [
        {
          name: 'search',
          ...views,
          corpus,
          splits: [new Split({ name: 'dev', role: 'dev' })],
        },
      ]),
    {
      name: WrongPartError.name,
      message:
        'Subset search has a corpus that is not a Corpus: write new Corpus({ view }).',
    },
  );
});

test('a feature name that starts with a digit is refused with InvalidDeclaration', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  assert.throws(
    () =>
      new Subset({
        name: 'search',
        ...views,
        features: { '2nd': 'string' },
        splits: [new Split({ name: 'dev', role: 'dev' })],
      }),
    InvalidDeclaration,
  );
});

test('a feature name with a dash is refused with InvalidDeclaration', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  assert.throws(
    () =>
      new Subset({
        name: 'search',
        ...views,
        features: { 'session-id': 'string' },
        splits: [new Split({ name: 'dev', role: 'dev' })],
      }),
    InvalidDeclaration,
  );
});

test('a feature named __proto__, which the object of a row cannot hold, is refused with InvalidDeclaration', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  assert.throws(
    () =>
      new Subset({
        name: 'search',
        ...views,
        features: { ['__proto__']: 'string' },
        splits: [new Split({ name: 'dev', role: 'dev' })],
      }),
    {
      name: DeclaredNameError.name,
      message:
        'Subset search has the feature __proto__, a name that the object of a row cannot hold.',
    },
  );
});

test('a feature that differs only in case from a column that a build reads is refused with InvalidDeclaration', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  assert.throws(
    () =>
      new Subset({
        name: 'search',
        ...views,
        features: { Text: 'string' },
        splits: [new Split({ name: 'dev', role: 'dev' })],
      }),
    InvalidDeclaration,
  );
});

test('a feature named id, which the reader of a published dataset drops, is refused with InvalidDeclaration', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  assert.throws(
    () =>
      new Subset({
        name: 'search',
        ...views,
        features: { id: 'string' },
        splits: [new Split({ name: 'dev', role: 'dev' })],
      }),
    InvalidDeclaration,
  );
});

test('two features that differ only in case are refused with InvalidDeclaration', async () => {
  await using scratch = await new TemporaryFiles().directory('subset-');
  const views = viewsIn(join(scratch.path, 'warehouse.sqlite'));

  assert.throws(
    () =>
      new Subset({
        name: 'search',
        ...views,
        features: { project: 'string', Project: 'string' },
        splits: [new Split({ name: 'dev', role: 'dev' })],
      }),
    RepeatedNameError,
  );
});
