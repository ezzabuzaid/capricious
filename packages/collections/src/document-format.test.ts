import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Qrels, RefusedDataError } from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { test } from '@zukhruf/parameterized-test';
import { parquetMetadata, parquetReadObjects } from 'hyparquet';
import { parquetWriteBuffer } from 'hyparquet-writer';

import {
  BeirLayout,
  type Document,
  JsonQrelsLayout,
  type Layout,
  MemoryCorpus,
  MtebLayout,
  type RowFormat,
  TestCollection,
  TextDocument,
  TextQuery,
  TitledDocument,
  Topics,
} from './index.ts';
import { lines } from './testing/lines.ts';

// A ticket as it stands today, beside its text on the day it was filed and
// whether that text is proven.
type Ticket = Document & { readonly filed: string; readonly proven: boolean };

const ticketFormat: RowFormat<Ticket> = {
  fields: [
    [
      {
        name: 'title',
        type: 'BYTE_ARRAY',
        converted_type: 'UTF8',
        repetition_type: 'OPTIONAL',
      },
    ],
    [
      {
        name: 'text',
        type: 'BYTE_ARRAY',
        converted_type: 'UTF8',
        repetition_type: 'REQUIRED',
      },
    ],
    [
      {
        name: 'filed',
        type: 'BYTE_ARRAY',
        converted_type: 'UTF8',
        repetition_type: 'REQUIRED',
      },
    ],
    [{ name: 'proven', type: 'BOOLEAN', repetition_type: 'REQUIRED' }],
  ],
  parse({ title, text, filed, proven }) {
    if (
      (title !== undefined && typeof title !== 'string') ||
      typeof text !== 'string' ||
      typeof filed !== 'string' ||
      typeof proven !== 'boolean'
    )
      throw new TypeError('the row is no ticket');
    return { title, text, filed, proven };
  },
  stringify: ({ title, text, filed, proven }) => ({
    title,
    text,
    filed,
    proven,
  }),
};

const TICKETS: readonly (readonly [id: string, ticket: Ticket])[] = [
  [
    't1',
    {
      title: 'Search is slow',
      text: 'Closed as a duplicate of t2.',
      filed: 'Search takes ten seconds.',
      proven: true,
    },
  ],
  [
    't2',
    {
      title: undefined,
      text: 'The index is rebuilt on each query.',
      filed: 'Rebuild the index once.',
      proven: false,
    },
  ],
];

const tickets = () =>
  new TestCollection<string, Ticket>({
    corpus: new MemoryCorpus(new Map(TICKETS)),
    queries: new Map([['q1', 'slow search']]),
    qrels: new Qrels(new Map([['q1', new Map([['t1', 1]])]])),
    ignoreIdenticalIds: false,
  });

const ROWS = TICKETS.map(([_id, ticket]) => ({ _id, ...ticket }));

const layouts = [
  {
    name: 'beirLayout',
    ticket: (): Layout<string, Ticket> =>
      new BeirLayout({ split: 'test', documents: ticketFormat }),
    read: (documents: RowFormat<Document>): Layout =>
      new BeirLayout({ split: 'test', documents }),
    plain: (): Layout => new BeirLayout({ split: 'test' }),
    file: 'corpus.jsonl',
    place: 'corpus.jsonl: line 2',
    write: (path: string, rows: readonly Record<string, unknown>[]) =>
      writeFile(path, lines(...rows)),
  },
  {
    name: 'jsonQrelsLayout',
    ticket: (): Layout<string, Ticket> =>
      new JsonQrelsLayout({ documents: ticketFormat }),
    read: (documents: RowFormat<Document>): Layout =>
      new JsonQrelsLayout({ documents }),
    plain: (): Layout => new JsonQrelsLayout(),
    file: 'corpus.jsonl',
    place: 'corpus.jsonl: line 2',
    write: (path: string, rows: readonly Record<string, unknown>[]) =>
      writeFile(path, lines(...rows)),
  },
  {
    name: 'mtebLayout',
    ticket: (): Layout<string, Ticket> =>
      new MtebLayout({ split: 'test', documents: ticketFormat }),
    read: (documents: RowFormat<Document>): Layout =>
      new MtebLayout({ split: 'test', documents }),
    plain: (): Layout => new MtebLayout({ split: 'test' }),
    file: 'corpus.parquet',
    place: 'corpus.parquet: row 2',
    // The column filed is JSON, so a row may hold a number or no value there.
    write: (path: string, rows: readonly Record<string, unknown>[]) =>
      writeFile(
        path,
        new Uint8Array(
          parquetWriteBuffer({
            columnData: [
              { name: '_id', data: rows.map(({ _id }) => _id), type: 'STRING' },
              {
                name: 'text',
                data: rows.map(({ text }) => text),
                type: 'STRING',
              },
              {
                name: 'filed',
                data: rows.map(({ filed }) => filed),
                type: 'JSON',
              },
            ],
          }),
        ),
      ),
  },
];

void test.each(layouts, ({ name, ticket }) =>
  test(`${name} with a document format that has more fields than a document writes them, and read and readTopics give the same documents back, by id and in order`, async () => {
    // Arrange
    await using folder = await new TemporaryFiles().directory('tickets-');
    const layout = ticket();

    // Act
    await layout.write(tickets(), folder.path);
    const read = await layout.read(new DirFileSystem(folder.path));
    const topics = await layout.readTopics(new DirFileSystem(folder.path));

    // Assert
    assert.deepEqual(await Array.fromAsync(read.corpus), TICKETS);
    assert.deepEqual(await Array.fromAsync(topics.corpus), TICKETS);
    assert.deepEqual(await read.corpus.get('t2'), TICKETS[1]?.[1]);
  }),
);

void test('mtebLayout.write writes the parquet schema of a document format, after _id, in the corpus file, and a second split adds nothing to it', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('schema-');
  const write = (split: string) =>
    new MtebLayout({ split, documents: ticketFormat }).write(
      tickets(),
      folder.path,
    );

  // Act
  await write('dev');
  await write('test');

  // Assert
  const { buffer } = await readFile(join(folder.path, 'corpus.parquet'));
  assert.deepEqual(
    parquetMetadata(buffer).schema.map((element) =>
      Object.fromEntries(
        Object.entries(element).filter(([, value]) => value !== undefined),
      ),
    ),
    [
      { name: 'root', num_children: 5 },
      {
        name: '_id',
        type: 'BYTE_ARRAY',
        converted_type: 'UTF8',
        repetition_type: 'REQUIRED',
      },
      ...ticketFormat.fields.flat(),
    ],
  );
  assert.deepEqual(
    await parquetReadObjects({ file: buffer }),
    ROWS.map((row) => ({ ...row, title: row.title ?? null })),
  );
});

void test('mtebLayout.write of a second split refuses a document that the shared corpus file holds with another value in a field that only its format names, and leaves the file as it was', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('changed-');
  const corpus = join(folder.path, 'corpus.parquet');
  await new MtebLayout({ split: 'dev', documents: ticketFormat }).write(
    tickets(),
    folder.path,
  );
  const before = await readFile(corpus);
  const { queries, qrels, ignoreIdenticalIds } = tickets();
  const changed = new TestCollection<string, Ticket>({
    queries,
    qrels,
    ignoreIdenticalIds,
    corpus: new MemoryCorpus(
      new Map(
        TICKETS.map(([id, ticket]) => [id, { ...ticket, filed: 'Changed.' }]),
      ),
    ),
  });

  // Act
  const write = new MtebLayout({
    split: 'test',
    documents: ticketFormat,
  }).write(changed, folder.path);

  // Assert
  await assert.rejects(
    write,
    /corpus\.parquet holds the row "t1" with other fields/,
  );
  assert.deepEqual(await readFile(corpus), before);
});

void test.each(layouts, ({ name, ticket, read, plain }) =>
  test(`${name} reads one row as the text that a TextDocument or a TitledDocument names, and as its title and text with no documents`, async () => {
    // Arrange
    await using folder = await new TemporaryFiles().directory('columns-');
    await ticket().write(tickets(), folder.path);
    const documents = async (layout: Layout) => {
      const { corpus } = await layout.read(new DirFileSystem(folder.path));
      return await Array.fromAsync(corpus, ([, document]) => document);
    };

    // Act
    const untitled = await documents(read(new TextDocument({ text: 'filed' })));
    const titled = await documents(
      read(new TitledDocument({ title: 'title', text: 'filed' })),
    );
    const system = await documents(plain());

    // Assert
    assert.deepEqual(untitled, [
      { title: undefined, text: 'Search takes ten seconds.' },
      { title: undefined, text: 'Rebuild the index once.' },
    ]);
    assert.deepEqual(titled, [
      { title: 'Search is slow', text: 'Search takes ten seconds.' },
      { title: undefined, text: 'Rebuild the index once.' },
    ]);
    assert.deepEqual(system, [
      { title: 'Search is slow', text: 'Closed as a duplicate of t2.' },
      { title: undefined, text: 'The index is rebuilt on each query.' },
    ]);
  }),
);

void test.each(
  [
    {
      name: 'a TextDocument',
      documents: new TextDocument({ text: 'filed' }),
      rows: [
        { _id: 'd1', filed: 'one' },
        { _id: 'd2', filed: 'two' },
      ],
    },
    {
      name: 'a TitledDocument of two other fields',
      documents: new TitledDocument({ title: 'subject', text: 'filed' }),
      rows: [
        { _id: 'd1', filed: 'one' },
        { _id: 'd2', subject: 'Two', filed: 'two' },
      ],
    },
  ],
  ({ name, documents, rows }) =>
    test(`a layout with ${name} writes the text and the title to the fields that it names`, async () => {
      // Arrange
      await using folder = await new TemporaryFiles().directory('named-', {
        files: {
          'in/corpus.jsonl': lines(...rows),
          'in/queries.jsonl': lines({ _id: 'q1', filed: 'one?' }),
          'in/qrels.json': '{"q1": {"d1": 1}}',
        },
      });
      const layout = new JsonQrelsLayout({
        queries: new TextQuery({ text: 'filed' }),
        documents,
      });
      const collection = new TestCollection({
        ...(await layout.read(new DirFileSystem(join(folder.path, 'in')))),
        ignoreIdenticalIds: false,
      });

      // Act
      await layout.write(collection, join(folder.path, 'out'));

      // Assert
      const written = (file: string) =>
        readFile(join(folder.path, 'out', file), 'utf8');
      assert.deepEqual(
        (await written('corpus.jsonl'))
          .trim()
          .split('\n')
          .map((line): unknown => JSON.parse(line)),
        rows,
      );
      assert.equal(
        await written('queries.jsonl'),
        lines({ _id: 'q1', filed: 'one?' }),
      );
    }),
);

const refusedRows = [
  { what: 'lacks the field', row: {}, shown: 'undefined' },
  { what: 'holds a number in the field', row: { filed: 7 }, shown: '7' },
];

void test.each(
  layouts.flatMap((layout) =>
    refusedRows.map((refused) => ({ ...layout, ...refused })),
  ),
  ({ name, ticket, read, file, place, write, what, row, shown }) =>
    test(`${name} refuses a row that ${what} of its TextDocument with a RefusedDataError that names the file, the row and the field`, async () => {
      // Arrange
      await using folder = await new TemporaryFiles().directory('refused-');
      await ticket().write(tickets(), folder.path);
      await write(join(folder.path, file), [
        { _id: 't1', text: 'one', filed: 'one' },
        { _id: 't2', text: 'two', ...row },
      ]);

      // Act
      const reading = read(new TextDocument({ text: 'filed' })).read(
        new DirFileSystem(folder.path),
      );

      // Assert
      await assert.rejects(reading, (error: unknown) => {
        assert.ok(error instanceof RefusedDataError);
        assert.equal(
          error.message,
          `${place}: filed is a string, not ${shown}`,
        );
        return true;
      });
    }),
);

void test('a layout refuses a row whose title is no string with a RefusedDataError that names the field of its TitledDocument', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('title-', {
    files: {
      'corpus.jsonl': lines({ _id: 'd1', subject: ['Cats'], text: 'one' }),
      'queries.jsonl': lines({ _id: 'q1', text: 'one?' }),
    },
  });
  const layout = new JsonQrelsLayout({
    documents: new TitledDocument({ title: 'subject', text: 'text' }),
  });

  // Act
  const reading = layout.readTopics(new DirFileSystem(folder.path));

  // Assert
  await assert.rejects(reading, (error: unknown) => {
    assert.ok(error instanceof RefusedDataError);
    assert.equal(
      error.message,
      'corpus.jsonl: line 1: subject is a string or missing, not ["Cats"]',
    );
    return true;
  });
});

void test.each(
  [
    {
      make: () => new TextDocument({ text: '_id' }),
      message:
        'A TextDocument reads its text from the field "_id", which a layout reads as the id of a row',
    },
    {
      make: () => new TextDocument({ text: 'id' }),
      message:
        'A TextDocument reads its text from the field "id", which a layout reads as the id of a row',
    },
    {
      make: () => new TextQuery({ text: '_id' }),
      message:
        'A TextQuery reads its text from the field "_id", which a layout reads as the id of a row',
    },
    {
      make: () => new TitledDocument({ title: 'title', text: '_id' }),
      message:
        'A TitledDocument reads its text from the field "_id", which a layout reads as the id of a row',
    },
    {
      make: () => new TitledDocument({ title: '_id', text: 'text' }),
      message:
        'A TitledDocument reads its title from the field "_id", which a layout reads as the id of a row',
    },
    {
      make: () => new TitledDocument({ title: 'filed', text: 'filed' }),
      message:
        'A TitledDocument reads its title and its text from two fields, not both from "filed"',
    },
  ],
  ({ make, message }) =>
    test(`the constructor of a format throws the RangeError: ${message}`, () => {
      // Act and assert
      assert.throws(make, { name: 'RangeError', message });
    }),
);

// What the layouts gave at cb744ac, before a layout had documents: the
// description, the text of each file, and the sha256 of each Parquet file.
const CATS =
  '{"_id":"d1","title":"Cats","text":"A cat purrs."}\n{"_id":"d2","text":"A dog barks."}\n';
const QUERY = '{"_id":"q1","text":"Which pet purrs?"}\n';

void test.each(
  [
    {
      layout: (): Layout => new BeirLayout({ split: 'test' }),
      json: '{"format":"beir","split":"test"}',
      files: { 'corpus.jsonl': CATS, 'queries.jsonl': QUERY },
      parquet: {},
    },
    {
      layout: (): Layout => new JsonQrelsLayout(),
      json: '{"format":"json"}',
      files: { 'corpus.jsonl': CATS, 'queries.jsonl': QUERY },
      parquet: {},
    },
    {
      layout: (): Layout => new MtebLayout({ split: 'test' }),
      json: '{"format":"mteb","split":"test"}',
      files: {},
      parquet: {
        'corpus.parquet':
          'd3be25b01c290b0500cce9fc3a32071b7d6cac012fb457e1385e816b1c324cbb',
        'queries.parquet':
          '9de9055820fadd0cacb14a51ea7de37b5ec6068ce61a24c7c3a2d9a3c880647c',
      },
    },
    {
      layout: (): Layout => new MtebLayout({ subset: 'search', split: 'test' }),
      json: '{"format":"mteb","subset":"search","split":"test"}',
      files: {},
      parquet: {
        'corpus.parquet':
          'd3be25b01c290b0500cce9fc3a32071b7d6cac012fb457e1385e816b1c324cbb',
        'queries.parquet':
          '9de9055820fadd0cacb14a51ea7de37b5ec6068ce61a24c7c3a2d9a3c880647c',
      },
    },
  ],
  ({ layout, json, files, parquet }) =>
    test(`a layout with no queries and no documents describes itself as ${json} and writes the bytes that it wrote before a layout had documents`, async () => {
      // Arrange
      await using folder = await new TemporaryFiles().directory('default-');
      const collection = new TestCollection({
        corpus: new MemoryCorpus(
          new Map([
            ['d1', { title: 'Cats', text: 'A cat purrs.' }],
            ['d2', { title: undefined, text: 'A dog barks.' }],
          ]),
        ),
        queries: new Map([['q1', 'Which pet purrs?']]),
        qrels: new Qrels(new Map([['q1', new Map([['d1', 1]])]])),
        ignoreIdenticalIds: false,
      });

      // Act
      await layout().write(collection, folder.path);
      const described = JSON.stringify(layout());
      const columns = layout().columns();

      // Assert
      assert.equal(described, json);
      assert.deepEqual(columns, {});
      for (const [file, text] of Object.entries(files))
        assert.equal(
          await readFile(join(folder.path, file), 'utf8'),
          text,
          file,
        );
      for (const [file, sha256] of Object.entries(parquet))
        assert.equal(
          hash('sha256', await readFile(join(folder.path, file))),
          sha256,
          file,
        );
    }),
);

void test('layouts over one subset and split have one description, and name in columns() the fields of each format that is not the default', () => {
  // Arrange
  const shared = { subset: 'duplicate', split: 'dev' };
  const filed = new TextDocument({ text: 'filed' });
  const queries = new TextQuery({ text: 'filed' });
  const layouts = [
    new MtebLayout(shared),
    new MtebLayout({ ...shared, documents: new TitledDocument() }),
    new MtebLayout({ ...shared, documents: filed }),
    new MtebLayout({
      ...shared,
      documents: new TitledDocument({ title: 'title', text: 'filed' }),
    }),
    new MtebLayout({ ...shared, queries, documents: filed }),
    new BeirLayout({ split: 'dev', documents: filed }),
    new JsonQrelsLayout({ queries }),
  ];

  // Act
  const described = layouts.map((layout) => JSON.stringify(layout));
  const columns = layouts.map((layout) => layout.columns());

  // Assert
  const mteb = '{"format":"mteb","subset":"duplicate","split":"dev"}';
  assert.deepEqual(described, [
    mteb,
    mteb,
    mteb,
    mteb,
    mteb,
    '{"format":"beir","split":"dev"}',
    '{"format":"json"}',
  ]);
  assert.deepEqual(columns, [
    {},
    {},
    { documents: ['filed'] },
    { documents: ['title', 'filed'] },
    { queries: ['filed'], documents: ['filed'] },
    { documents: ['filed'] },
    { queries: ['filed'] },
  ]);
});

const textField = (
  name: string,
  repetition_type: 'OPTIONAL' | 'REQUIRED',
): RowFormat<unknown>['fields'][number] => [
  { name, type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type },
];

type Topic = {
  readonly text: string;
  readonly keywords?: string | undefined;
};

// It leaves the keywords out of the fields of a query that lacks them, and
// parses a row that lacks them to a query whose keywords are undefined.
const topicFormat: RowFormat<Topic> = {
  fields: [textField('text', 'REQUIRED'), textField('keywords', 'OPTIONAL')],
  parse: ({ text, keywords }) => ({
    text: String(text),
    keywords: typeof keywords === 'string' ? keywords : undefined,
  }),
  stringify: (topic) => ({ ...topic }),
};

const graded = <Q>(queries: ReadonlyMap<string, Q>) =>
  new Qrels(
    new Map([...queries.keys()].map((query) => [query, new Map([['t1', 1]])])),
  );

const topics = (queries: ReadonlyMap<string, Topic>) =>
  new TestCollection<Topic, Ticket>({
    corpus: new MemoryCorpus(new Map(TICKETS)),
    queries,
    qrels: graded(queries),
    ignoreIdenticalIds: false,
  });

const NARROWER: readonly {
  readonly what: string;
  readonly write: (
    layout: { readonly split: string },
    directory: string,
  ) => Promise<void>;
  readonly refusal: string;
}[] = [
  {
    what: 'the document format',
    write: (split, directory) =>
      new MtebLayout<Topic>({ ...split, queries: topicFormat }).write(
        topics(new Map([['q2', { text: 'fast search' }]])),
        directory,
      ),
    refusal:
      'corpus.parquet has columns that the format of this write does not name and would delete from each row: "filed", "proven"',
  },
  {
    what: 'the query format',
    write: (split, directory) =>
      new MtebLayout<string, Ticket>({
        ...split,
        documents: ticketFormat,
      }).write(
        new TestCollection<string, Ticket>({
          corpus: new MemoryCorpus(new Map(TICKETS)),
          queries: new Map([['q2', 'fast search']]),
          qrels: graded(new Map([['q2', 'fast search']])),
          ignoreIdenticalIds: false,
        }),
        directory,
      ),
    refusal:
      'queries.parquet has columns that the format of this write does not name and would delete from each row: "keywords"',
  },
];

void test.each(NARROWER, ({ what, write, refusal }) =>
  test(`mtebLayout.write of a second split refuses a shared file that has a column which ${what} does not name, with the file and the column, and changes no file`, async () => {
    // Arrange
    await using folder = await new TemporaryFiles().directory('narrower-');
    await new MtebLayout({
      split: 'dev',
      queries: topicFormat,
      documents: ticketFormat,
    }).write(topics(new Map([['q1', { text: 'slow search' }]])), folder.path);
    const files = async () => {
      const names = await readdir(folder.path, { recursive: true });
      return Promise.all(
        names
          .filter((name) => name.includes('.'))
          .toSorted()
          .map(async (name) => [
            name,
            hash('sha256', await readFile(join(folder.path, name))),
          ]),
      );
    };
    const before = await files();

    // Act
    const writing = write({ split: 'test' }, folder.path);

    // Assert
    await assert.rejects(writing, {
      name: 'RangeError',
      message: `write changed nothing in ${folder.path}: ${refusal}. Instead, write with a format that names each column of the file, or write into a new folder`,
    });
    assert.deepEqual(await files(), before);
  }),
);

void test('two subsets with one document format share one corpus file, and each reads back its documents with every field', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('subsets-');
  const layout = (subset: string) =>
    new MtebLayout({ subset, split: 'test', documents: ticketFormat });

  // Act
  await layout('duplicate').write(tickets(), folder.path);
  await layout('merged-later').write(tickets(), folder.path);

  // Assert
  assert.deepEqual(
    (await readdir(folder.path)).filter((name) => name.startsWith('corpus')),
    ['corpus.parquet'],
  );
  const documents = async (subset: string) => {
    const { corpus } = await layout(subset).read(
      new DirFileSystem(folder.path),
    );
    return await Array.fromAsync(corpus);
  };
  assert.deepEqual(await documents('duplicate'), TICKETS);
  assert.deepEqual(await documents('merged-later'), TICKETS);
});

void test('mtebLayout.write of topics that take no query from the shared queries file writes the file of their split alone with another query format, and leaves the shared file as it was', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('own-');
  await new MtebLayout({
    split: 'dev',
    queries: topicFormat,
    documents: ticketFormat,
  }).write(topics(new Map([['q1', { text: 'slow search' }]])), folder.path);
  const shared = join(folder.path, 'queries.parquet');
  const before = await readFile(shared);
  const layout = new MtebLayout({ split: 'test', documents: ticketFormat });

  // Act
  await layout.write(
    new Topics<string, Ticket>({
      corpus: new MemoryCorpus(new Map(TICKETS)),
      queries: new Map([['q2', 'fast search']]),
      ignoreIdenticalIds: false,
    }),
    folder.path,
  );

  // Assert
  const { queries } = await layout.readTopics(new DirFileSystem(folder.path));
  assert.deepEqual(queries, new Map([['q2', 'fast search']]));
  assert.deepEqual(await readFile(shared), before);
});

void test('mtebLayout.write of a second split takes a query that the shared file holds when its format leaves out the field that the query lacks', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('lacks-');
  const queries = new Map([['q1', { text: 'no keywords' }]]);
  const layout = (split: string) =>
    new MtebLayout({ split, queries: topicFormat, documents: ticketFormat });
  await layout('dev').write(topics(queries), folder.path);

  // Act
  await layout('test').write(topics(queries), folder.path);

  // Assert
  const read = await layout('test').read(new DirFileSystem(folder.path));
  assert.deepEqual(
    read.queries,
    new Map([['q1', { text: 'no keywords', keywords: undefined }]]),
  );
});

void test('mtebLayout.write of a second split merges into a corpus with an INT64 column, and refuses a document with another number there', async () => {
  // Arrange
  type Numbered = Document & { readonly number: bigint };
  await using folder = await new TemporaryFiles().directory('int64-');
  const documents: RowFormat<Numbered> = {
    fields: [
      textField('text', 'REQUIRED'),
      [{ name: 'number', type: 'INT64', repetition_type: 'REQUIRED' }],
    ],
    parse({ text, number }) {
      if (typeof number !== 'bigint') throw new TypeError('no INT64');
      return { title: undefined, text: String(text), number };
    },
    stringify: ({ text, number }) => ({ text, number }),
  };
  const write = (split: string, number: bigint) =>
    new MtebLayout({ split, documents }).write(
      new TestCollection<string, Numbered>({
        corpus: new MemoryCorpus(
          new Map([['t1', { title: undefined, text: 'one', number }]]),
        ),
        queries: new Map([['q1', 'one?']]),
        qrels: graded(new Map([['q1', 'one?']])),
        ignoreIdenticalIds: false,
      }),
      folder.path,
    );
  await write('dev', 2n ** 60n);

  // Act
  await write('test', 2n ** 60n);
  const changed = write('train', 1n);

  // Assert
  await assert.rejects(
    changed,
    /corpus\.parquet holds the row "t1" with other fields/,
  );
  const { buffer } = await readFile(join(folder.path, 'corpus.parquet'));
  assert.deepEqual(await parquetReadObjects({ file: buffer }), [
    { _id: 't1', text: 'one', number: 2n ** 60n },
  ]);
});

void test.each(
  ['_id', 'id'].flatMap((field) => {
    const format = {
      fields: [textField('text', 'REQUIRED'), textField(field, 'OPTIONAL')],
    } as const;
    const documents: RowFormat<Document> = {
      ...format,
      parse: () => ({ title: undefined, text: '' }),
      stringify: ({ text }) => ({ text }),
    };
    const queries: RowFormat<string> = {
      ...format,
      parse: () => '',
      stringify: (text) => ({ text }),
    };
    return [
      {
        field,
        part: 'documents',
        name: 'BeirLayout',
        make: () => new BeirLayout({ split: 'test', documents }),
      },
      {
        field,
        part: 'documents',
        name: 'MtebLayout',
        make: () => new MtebLayout({ split: 'test', documents }),
      },
      {
        field,
        part: 'queries',
        name: 'JsonQrelsLayout',
        make: () => new JsonQrelsLayout({ queries }),
      },
    ];
  }),
  ({ field, part, name, make }) =>
    test(`new ${name} refuses a format of the host for the ${part} that names the field "${field}", with a RangeError`, () => {
      // Act and assert
      assert.throws(make, {
        name: 'RangeError',
        message: `The format of the ${part} names the field "${field}", which a layout reads as the id of a row`,
      });
    }),
);

void test('write of a document that has a title through a layout typed as a Layout, whose documents are a TextDocument, throws a RangeError that shows the title, and writes no file', async () => {
  // Arrange
  await using folder = await new TemporaryFiles().directory('titled-');
  const layout: Layout = new BeirLayout({
    split: 'test',
    documents: new TextDocument({ text: 'text' }),
  });
  const titled = new Topics({
    corpus: new MemoryCorpus(
      new Map([['d1', { title: 'Cats', text: 'A cat purrs.' }]]),
    ),
    queries: new Map([['q1', 'Which pet purrs?']]),
    ignoreIdenticalIds: false,
  });

  // Act
  const writing = layout.write(titled, folder.path);

  // Assert
  await assert.rejects(writing, {
    name: 'RangeError',
    message:
      'A TextDocument writes no title, and a document has the title "Cats": write it with a TitledDocument',
  });
  assert.deepEqual(await readdir(folder.path), []);
});

void test('a layout does not compile without documents for a document that has more fields, or may have one, nor writes a title through a TextDocument', () => {
  // typecheck proves this test: an @ts-expect-error that has no error fails it.
  const filed = new TextDocument({ text: 'filed' });
  type Late = Document & { readonly filed?: string };
  const illegal = [
    // @ts-expect-error A Ticket needs its RowFormat.
    () => new BeirLayout<string, Ticket>({ split: 'test' }),
    // @ts-expect-error A Ticket needs its RowFormat.
    () => new MtebLayout<string, Ticket>({ split: 'test' }),
    // @ts-expect-error A Ticket needs its RowFormat.
    () => new JsonQrelsLayout<string, Ticket>(),
    // @ts-expect-error A document that may have one more field needs its RowFormat.
    () => new BeirLayout<string, Late>({ split: 'test' }),
    // @ts-expect-error A document that may have one more field needs its RowFormat.
    () => new MtebLayout<string, Late>({ split: 'test' }),
    // @ts-expect-error A document that may have one more field needs its RowFormat.
    () => new JsonQrelsLayout<string, Late>(),
    // @ts-expect-error A TextDocument has no field for a title.
    () => filed.stringify({ title: 'Cats', text: 'one' }),
  ];

  assert.equal(illegal.length, 7);
});
