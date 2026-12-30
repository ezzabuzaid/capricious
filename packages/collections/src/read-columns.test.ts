import assert from 'node:assert/strict';

import { test } from '@testrig/parameterized';
import { RefusedDataError } from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { parquetWriteBuffer } from 'hyparquet-writer';

import {
  BeirLayout,
  JsonQrelsLayout,
  MissingColumnError,
  MtebLayout,
} from './index.ts';
import { lines } from './testing/lines.ts';

type Row = Readonly<Record<string, unknown>>;

// No config of the qrels: the columns are read as the topics are.
const card = (extension: string) => `---
configs:
- config_name: corpus
  data_files: corpus.${extension}
- config_name: queries
  data_files: queries.${extension}
---
`;

const jsonLines = (corpus: readonly Row[], queries: readonly Row[]) => ({
  'corpus.jsonl': lines(...corpus),
  'queries.jsonl': lines(...queries),
});

const TYPES = {
  _id: 'STRING',
  text: 'STRING',
  kind: 'STRING',
  proven: 'BOOLEAN',
  size: 'INT32',
} as const;

const parquet = (
  rows: readonly Row[],
  names: readonly (keyof typeof TYPES)[],
) =>
  new Uint8Array(
    parquetWriteBuffer({
      columnData: names.map((name) => ({
        name,
        data: rows.map((row) => row[name] ?? null),
        type: TYPES[name],
      })),
      rowGroupSize: 2,
    }),
  );

const layouts = [
  {
    name: 'beirLayout',
    layout: new BeirLayout({ split: 'test' }),
    extension: 'jsonl',
    row: 'line',
    files: jsonLines,
  },
  {
    name: 'jsonQrelsLayout',
    layout: new JsonQrelsLayout(),
    extension: 'jsonl',
    row: 'line',
    files: jsonLines,
  },
  {
    name: 'mtebLayout over JSON Lines',
    layout: new MtebLayout({ split: 'test' }),
    extension: 'jsonl',
    row: 'line',
    files: (corpus: readonly Row[], queries: readonly Row[]) => ({
      ...jsonLines(corpus, queries),
      'README.md': card('jsonl'),
    }),
  },
  {
    name: 'mtebLayout over parquet',
    layout: new MtebLayout({ split: 'test' }),
    extension: 'parquet',
    row: 'row',
    files: (corpus: readonly Row[], queries: readonly Row[]) => ({
      'corpus.parquet': parquet(corpus, [
        '_id',
        'text',
        'kind',
        'proven',
        'size',
      ]),
      'queries.parquet': parquet(queries, ['_id', 'text', 'proven']),
      'README.md': card('parquet'),
    }),
  },
] as const;

const CORPUS = [
  { _id: 'd1', text: 'one', kind: 'bug', proven: true, size: 1 },
  { _id: 'd2', text: 'two', kind: 'task', proven: false, size: 2 },
  { _id: 'd3', text: 'three', kind: null, proven: null, size: 3 },
];
const QUERIES = [
  { _id: 'q1', text: 'one', proven: false },
  { _id: 'q2', text: 'two', proven: true },
];

void test.each(layouts, ({ name, layout, files }) =>
  test(`${name}.readColumns gives the named columns of each row by its id, and nothing else`, async () => {
    // Arrange
    await using folder = await new TemporaryFiles().directory('columns-', {
      files: files(CORPUS, QUERIES),
    });

    // Act
    const columns = await layout.readColumns(new DirFileSystem(folder.path), {
      queries: ['proven'],
      documents: ['proven', 'kind'],
    });

    // Assert
    assert.deepEqual(columns, {
      queries: new Map([
        ['q1', { proven: false }],
        ['q2', { proven: true }],
      ]),
      documents: new Map([
        ['d1', { proven: true, kind: 'bug' }],
        ['d2', { proven: false, kind: 'task' }],
        ['d3', { proven: null, kind: null }],
      ]),
    });
  }),
);

// Each names size too, whose first value is refused, so a refusal of the
// column shows that no value was read before it.
const lacking = layouts.flatMap((layout) => [
  {
    ...layout,
    side: 'corpus',
    names: { queries: ['proven'], documents: ['size', 'filed'] },
    message: `corpus.${layout.extension}: the file has no column "filed"; its columns are _id, text, kind, proven, size`,
  },
  {
    ...layout,
    side: 'queries',
    names: { queries: ['filed'], documents: ['size'] },
    message: `queries.${layout.extension}: the file has no column "filed"; its columns are _id, text, proven`,
  },
]);

void test.each(lacking, ({ name, layout, files, side, names, message }) =>
  test(`${name}.readColumns refuses a column that the ${side} file lacks, before it reads a value`, async () => {
    // Arrange
    await using folder = await new TemporaryFiles().directory('columns-', {
      files: files(CORPUS, QUERIES),
    });

    // Act
    const read = layout.readColumns(new DirFileSystem(folder.path), names);

    // Assert
    await assert.rejects(read, (error: unknown) => {
      assert.ok(error instanceof MissingColumnError);
      assert.equal(error.message, message);
      return true;
    });
  }),
);

void test.each(layouts, ({ name, layout, extension, row, files }) =>
  test(`${name}.readColumns refuses a value that is no string, boolean or null, and names its row`, async () => {
    // Arrange
    await using folder = await new TemporaryFiles().directory('columns-', {
      files: files(CORPUS, QUERIES),
    });

    // Act
    const read = layout.readColumns(new DirFileSystem(folder.path), {
      queries: ['proven'],
      documents: ['size'],
    });

    // Assert
    await assert.rejects(read, (error: unknown) => {
      assert.ok(error instanceof RefusedDataError);
      assert.equal(
        error.message,
        `corpus.${extension}: ${row} 1: size is a string, a boolean or null, not 1`,
      );
      return true;
    });
  }),
);

const ids = layouts.flatMap((layout) => [
  {
    ...layout,
    id: 'id',
    side: 'queries',
    names: { queries: ['id'], documents: ['proven'] },
  },
  {
    ...layout,
    id: '_id',
    side: 'documents',
    names: { queries: ['proven'], documents: ['_id'] },
  },
]);

void test.each(ids, ({ name, layout, files, id, side, names }) =>
  test(`${name}.readColumns refuses ${id}, the id of a row, as a column of the ${side} with a RangeError`, async () => {
    // Arrange
    await using folder = await new TemporaryFiles().directory('columns-', {
      files: files(CORPUS, QUERIES),
    });

    // Act
    const read = layout.readColumns(new DirFileSystem(folder.path), names);

    // Assert
    await assert.rejects(read, {
      name: 'RangeError',
      message: `readColumns names the column "${id}" of the ${side}, which a layout reads as the id of a row`,
    });
  }),
);

test('a row of a JSON Lines file that lacks a field of another row has a null there', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('columns-', {
    files: jsonLines(
      [
        { _id: 'd1', text: 'one' },
        { _id: 'd2', text: 'two', proven: true },
      ],
      [{ _id: 'q1', text: 'one', proven: true }],
    ),
  });

  // Act
  const { documents } = await new JsonQrelsLayout().readColumns(
    new DirFileSystem(folder.path),
    { queries: ['proven'], documents: ['proven'] },
  );

  // Assert
  assert.deepEqual(
    documents,
    new Map([
      ['d1', { proven: null }],
      ['d2', { proven: true }],
    ]),
  );
});

test('a parquet column whose every value is null is there, and each row has a null in it', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('columns-', {
    files: {
      'corpus.parquet': parquet([{ _id: 'd1' }], ['_id', 'proven']),
      'queries.parquet': parquet(
        [{ _id: 'q1', proven: true }],
        ['_id', 'proven'],
      ),
      'README.md': card('parquet'),
    },
  });

  // Act
  const { documents } = await new MtebLayout({ split: 'test' }).readColumns(
    new DirFileSystem(folder.path),
    { queries: ['proven'], documents: ['proven'] },
  );

  // Assert
  assert.deepEqual(documents, new Map([['d1', { proven: null }]]));
});

test('mtebLayout.readColumns refuses a split of which a later file lacks the column, and names that file', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('columns-', {
    files: {
      'corpus/0.parquet': parquet(
        [{ _id: 'd1', proven: true }],
        ['_id', 'proven'],
      ),
      'corpus/1.parquet': parquet(
        [{ _id: 'd2', kind: 'bug' }],
        ['_id', 'kind'],
      ),
      'queries.parquet': parquet(
        [{ _id: 'q1', proven: true }],
        ['_id', 'proven'],
      ),
      'README.md': card('parquet').replace(
        'corpus.parquet',
        'corpus/*.parquet',
      ),
    },
  });

  // Act
  const read = new MtebLayout({ split: 'test' }).readColumns(
    new DirFileSystem(folder.path),
    { queries: ['proven'], documents: ['proven'] },
  );

  // Assert
  await assert.rejects(read, (error: unknown) => {
    assert.ok(error instanceof MissingColumnError);
    assert.equal(
      error.message,
      'corpus/1.parquet: the file has no column "proven"; its columns are _id, kind',
    );
    return true;
  });
});

const SHARDED = card('jsonl').replace('corpus.jsonl', 'corpus/*.jsonl');

test('mtebLayout.readColumns reads a shard of JSON Lines with no row as no rows, as readTopics does', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('columns-', {
    files: {
      'corpus/0.jsonl': '',
      'corpus/1.jsonl': lines({ _id: 'd1', text: 'one', proven: true }),
      'queries.jsonl': lines({ _id: 'q1', text: 'one', proven: true }),
      'README.md': SHARDED,
    },
  });
  const files = new DirFileSystem(folder.path);
  const layout = new MtebLayout({ split: 'test' });

  // Act
  const { documents } = await layout.readColumns(files, {
    queries: ['proven'],
    documents: ['proven'],
  });

  // Assert
  assert.deepEqual(documents, new Map([['d1', { proven: true }]]));
  const { corpus } = await layout.readTopics(files);
  assert.equal(corpus.size, 1);
});

test('mtebLayout.readColumns refuses a shard of JSON Lines whose rows all lack the column, beside one with no row', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('columns-', {
    files: {
      'corpus/0.jsonl': '',
      'corpus/1.jsonl': lines({ _id: 'd1', text: 'one', proven: true }),
      'corpus/2.jsonl': lines({ _id: 'd2', text: 'two' }),
      'queries.jsonl': lines({ _id: 'q1', text: 'one', proven: true }),
      'README.md': SHARDED,
    },
  });

  // Act
  const read = new MtebLayout({ split: 'test' }).readColumns(
    new DirFileSystem(folder.path),
    { queries: ['proven'], documents: ['proven'] },
  );

  // Assert
  await assert.rejects(read, (error: unknown) => {
    assert.ok(error instanceof MissingColumnError);
    assert.equal(
      error.message,
      'corpus/2.jsonl: the file has no column "proven"; its columns are _id, text',
    );
    return true;
  });
});
