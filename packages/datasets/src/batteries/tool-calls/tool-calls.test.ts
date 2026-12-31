import assert from 'node:assert/strict';
import { join } from 'node:path';

import { Connection, Copy, IterableSource, Pipeline } from '@eltjs/elt';
import {
  SQLiteDestination,
  SQLiteSyncHistory,
  View,
  warehouse,
} from '@eltjs/elt-sqlite';
import { test } from '@testrig/parameterized';
import { SemaphoreSlim } from '@zukhruf/async';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { MtebLayout, type RowFormat } from '@capricious/collections';

import {
  Corpus,
  DatasetBuilder,
  GroupRoles,
  Split,
  Subset,
} from '../../index.ts';
import {
  type Given,
  datasetsToRefresh,
} from '../../testing/datasets-to-refresh.ts';
import { LinkedGroups } from '../linked-groups/index.ts';
import {
  ConversationGroups,
  InactivityGap,
  OwnGroup,
  ToolCallQueries,
  ToolCalls,
} from './index.ts';

type Call = {
  readonly call_id: string;
  readonly at: string;
  readonly tool: string;
  readonly arguments: string | null;
  readonly conversation_id: string | null;
  readonly user_id: string | null;
  readonly failed: number | null;
};

function call(call_id: string, changes: Partial<Call> = {}): Call {
  return {
    call_id,
    at: '2026-12-01T10:00:00.000Z',
    tool: 'search',
    arguments: '{"question":"words"}',
    conversation_id: null,
    user_id: null,
    failed: 0,
    ...changes,
  };
}

function callsIn(path: string) {
  const into = new SQLiteDestination({ path: join(path, 'warehouse.sqlite') });
  using database = open(into.path);
  warehouse.apply(database, { rows: 'keep' });
  return new ToolCalls({
    into,
    name: 'silver_tool_calls',
    description: 'Each recorded call.',
    sql: 'SELECT call_id, at, tool, arguments, conversation_id, user_id, failed FROM recorded',
  });
}

const text = { type: 'string', description: 'A text.' } as const;
const nullableText = {
  type: ['string', 'null'],
  description: 'A text.',
} as const;

async function load(
  calls: ToolCalls,
  rows: readonly Call[],
  derived: readonly Given[],
) {
  const source = new IterableSource({
    identity: 'tool-calls-test',
    streams: {
      recorded: {
        description: 'The calls.',
        jsonSchema: {
          type: 'object',
          description: 'A call.',
          properties: {
            call_id: text,
            at: text,
            tool: text,
            arguments: nullableText,
            conversation_id: nullableText,
            user_id: nullableText,
            failed: { type: ['integer', 'null'], description: 'A number.' },
          },
          required: Object.keys(call('any')),
        },
        primaryKey: ['call_id'],
        snapshot: () => rows,
      },
    },
  });
  await new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [
      new Connection({
        name: 'tool-calls-test',
        source,
        destination: calls.into,
        steps: [
          new Copy(source.streams.recorded, calls.into.table('recorded'), {
            id: 'recorded',
            syncMode: 'incremental',
            destinationSyncMode: 'append_dedup',
          }),
        ],
      }),
    ],
    derived: datasetsToRefresh([calls, ...derived]),
    admission: new SemaphoreSlim(1),
  }).run();
}

function readRows({ into, name }: View) {
  using database = open(into.path, { readOnly: true });
  return database
    .prepare(`SELECT * FROM "${name}" ORDER BY 1`)
    .all()
    .map((row) => ({ ...row }));
}

// Each query that the view keeps, with its reason.
function readReasons(queries: View) {
  return Object.fromEntries(
    readRows(queries).map(({ _id, reason }) => [String(_id), reason] as const),
  );
}

function readGroups(groups: View) {
  return Object.fromEntries(
    readRows(groups).map(
      ({ query_id, group_key }) => [String(query_id), group_key] as const,
    ),
  );
}

const scratchFolder = () => new TemporaryFiles().directory('tool-calls-');

test('a call of the tool is a query with its id, its text as written and its time, and a call of another tool is not there', async () => {
  await using scratch = await scratchFolder();
  const calls = callsIn(scratch.path);
  const queries = new ToolCallQueries({
    name: 'gold_queries',
    calls,
    tool: 'search',
    query: 'question',
  });

  await load(
    calls,
    [
      call('c1', { arguments: '{"question":" Who pays? "}' }),
      call('c2', { tool: 'fetch' }),
    ],
    [queries],
  );

  assert.deepEqual(readRows(queries), [
    {
      _id: 'c1',
      text: ' Who pays? ',
      at: '2026-12-01T10:00:00.000Z',
      reason: null,
    },
  ]);
});

test.each<{
  readonly name: string;
  readonly changes: Partial<Call>;
  readonly reason: string;
}>(
  [
    {
      name: 'a failed call',
      changes: { failed: 1 },
      reason: 'call_failed',
    },
    {
      name: 'a call that is not known to have succeeded',
      changes: { failed: null },
      reason: 'call_failed',
    },
    {
      name: 'a failed call with no arguments',
      changes: { failed: 1, arguments: null },
      reason: 'call_failed',
    },
    {
      name: 'a call with no recorded arguments',
      changes: { arguments: null },
      reason: 'arguments_not_recorded',
    },
    {
      name: 'a call whose arguments are cut',
      changes: { arguments: '{"question":"wor' },
      reason: 'arguments_unreadable',
    },
    {
      name: 'a call whose arguments are a list',
      changes: { arguments: '["question"]' },
      reason: 'arguments_unreadable',
    },
    {
      name: 'a call with neither the filter argument nor the query',
      changes: { arguments: '{}' },
      reason: 'filter_argument_missing',
    },
    {
      name: 'a call with no query',
      changes: { arguments: '{"corpus":"tickets"}' },
      reason: 'query_not_text',
    },
    {
      name: 'a call whose query is a number',
      changes: { arguments: '{"corpus":"tickets","question":5}' },
      reason: 'query_not_text',
    },
    {
      name: 'a call whose query is null',
      changes: { arguments: '{"corpus":"tickets","question":null}' },
      reason: 'query_not_text',
    },
    {
      name: 'a call whose query is only spaces and line ends',
      changes: {
        arguments: String.raw`{"corpus":"tickets","question":" \t\r\n"}`,
      },
      reason: 'empty_query',
    },
  ],
  ({ name, changes, reason }) =>
    test(`${name} has the reason ${reason}, and does not stop the read of the others`, async () => {
      await using scratch = await scratchFolder();
      const calls = callsIn(scratch.path);
      const queries = new ToolCallQueries({
        name: 'gold_queries',
        calls,
        tool: 'search',
        query: 'question',
        where: { corpus: 'tickets' },
      });

      await load(
        calls,
        [
          call('good', {
            arguments: '{"corpus":"tickets","question":"words"}',
          }),
          call('left-out', changes),
        ],
        [queries],
      );

      assert.deepEqual(readReasons(queries), {
        good: null,
        'left-out': reason,
      });
    }),
);

test.each<{
  readonly name: string;
  readonly where: Readonly<Record<string, string | number | boolean>>;
  readonly same: Readonly<Record<string, unknown>>;
  readonly other: Readonly<Record<string, unknown>>;
}>(
  [
    {
      name: 'a text',
      where: { corpus: 'tickets' },
      same: { corpus: 'tickets' },
      other: { corpus: 'articles' },
    },
    {
      name: 'a text, and not null',
      where: { corpus: 'tickets' },
      same: { corpus: 'tickets' },
      other: { corpus: null },
    },
    {
      name: 'true, and not 1',
      where: { exact: true },
      same: { exact: true },
      other: { exact: 1 },
    },
    {
      name: 'false, and not true',
      where: { exact: false },
      same: { exact: false },
      other: { exact: true },
    },
    {
      name: 'the number 1, and not true',
      where: { page: 1 },
      same: { page: 1 },
      other: { page: true },
    },
    {
      name: "the number 1, and not the text '1'",
      where: { page: 1 },
      same: { page: 1 },
      other: { page: '1' },
    },
    {
      name: "the text '1', and not the number 1",
      where: { page: '1' },
      same: { page: '1' },
      other: { page: 1 },
    },
    {
      name: 'a negative fraction',
      where: { score: -0.5 },
      same: { score: -0.5 },
      other: { score: 0.5 },
    },
    {
      name: 'a value with an apostrophe',
      where: { corpus: "the ticket's" },
      same: { corpus: "the ticket's" },
      other: { corpus: 'the tickets' },
    },
    {
      name: 'a name with a dot, which is no path',
      where: { 'filter.corpus': 'tickets' },
      same: { 'filter.corpus': 'tickets', filter: { corpus: 'articles' } },
      other: { 'filter.corpus': 'articles', filter: { corpus: 'tickets' } },
    },
    {
      name: 'a name with quotes and a backslash',
      where: { [String.raw`a"b'c\d`]: 'tickets' },
      same: { [String.raw`a"b'c\d`]: 'tickets' },
      other: { [String.raw`a"b'c\d`]: 'articles' },
    },
    {
      name: 'both of two arguments',
      where: { corpus: 'tickets', page: 1 },
      same: { corpus: 'tickets', page: 1 },
      other: { corpus: 'tickets', page: 2 },
    },
  ],
  ({ name, where, same, other }) =>
    test(`where compares ${name}: another value is not there, and a call without the argument stays with its reason`, async () => {
      await using scratch = await scratchFolder();
      const calls = callsIn(scratch.path);
      const queries = new ToolCallQueries({
        name: 'gold_queries',
        calls,
        tool: 'search',
        query: 'question',
        where,
      });
      const withArguments = (id: string, given: object) =>
        call(id, {
          arguments: JSON.stringify({ question: 'words', ...given }),
        });

      await load(
        calls,
        [
          withArguments('same', same),
          withArguments('other', other),
          withArguments('missing', {}),
        ],
        [queries],
      );

      assert.deepEqual(readReasons(queries), {
        same: null,
        missing: 'filter_argument_missing',
      });
    }),
);

test('a failed call of another value is not there, and a failed call that where cannot test stays', async () => {
  await using scratch = await scratchFolder();
  const calls = callsIn(scratch.path);
  const queries = new ToolCallQueries({
    name: 'gold_queries',
    calls,
    tool: 'search',
    query: 'question',
    where: { corpus: 'tickets' },
  });
  const failed = (id: string, given: object) =>
    call(id, {
      arguments: JSON.stringify({ question: 'words', ...given }),
      failed: 1,
    });

  await load(
    calls,
    [
      failed('same', { corpus: 'tickets' }),
      failed('other', { corpus: 'articles' }),
      failed('missing', {}),
    ],
    [queries],
  );

  assert.deepEqual(readReasons(queries), {
    same: 'call_failed',
    missing: 'call_failed',
  });
});

test('a query argument and a tool whose names have a dot, a quote or an apostrophe are read as they are', async () => {
  await using scratch = await scratchFolder();
  const calls = callsIn(scratch.path);
  const queries = new ToolCallQueries({
    name: 'gold_queries',
    calls,
    tool: "ticket's search",
    query: `the "user's" q.text`,
  });

  await load(
    calls,
    [
      call('c1', {
        tool: "ticket's search",
        arguments: JSON.stringify({ [`the "user's" q.text`]: 'words' }),
      }),
    ],
    [queries],
  );

  assert.deepEqual(
    readRows(queries).map(({ _id, text, reason }) => ({ _id, text, reason })),
    [{ _id: 'c1', text: 'words', reason: null }],
  );
});

test.each(
  [{ value: Number.NaN }, { value: Infinity }, { value: null }, { value: [] }],
  ({ value }) =>
    test(`where refuses the value ${value === null ? 'null' : `${typeof value} ${String(value)}`} with a TypeError`, async () => {
      await using scratch = await scratchFolder();
      const calls = callsIn(scratch.path);

      assert.throws(
        () =>
          Reflect.construct(ToolCallQueries, [
            {
              name: 'gold_queries',
              calls,
              tool: 'search',
              query: 'question',
              where: { corpus: value },
            },
          ]),
        {
          name: TypeError.name,
          message:
            'The queries gold_queries compare the argument corpus with a value that is no text, finite number or boolean.',
        },
      );
    }),
);

test('the calls of a known conversation are one group, of any tool, user and time', async () => {
  await using scratch = await scratchFolder();
  const calls = callsIn(scratch.path);
  const groups = new ConversationGroups({
    name: 'silver_query_groups',
    calls,
    withoutConversation: new InactivityGap({ minutes: 15 }),
  });

  await load(
    calls,
    [
      call('c1', { conversation_id: 'x', user_id: 'ann' }),
      call('c2', {
        conversation_id: 'x',
        user_id: 'bob',
        tool: 'fetch',
        at: '2026-12-09T10:00:00.000Z',
      }),
      call('c3', { conversation_id: 'y', user_id: 'ann' }),
    ],
    [groups],
  );

  assert.deepEqual(readGroups(groups), {
    c1: 'conversation:x',
    c2: 'conversation:x',
    c3: 'conversation:y',
  });
});

test('an inactivity gap splits the calls after a longer pause, and not after a pause of exactly its minutes', async () => {
  await using scratch = await scratchFolder();
  const calls = callsIn(scratch.path);
  const groups = new ConversationGroups({
    name: 'silver_query_groups',
    calls,
    withoutConversation: new InactivityGap({ minutes: 15 }),
  });

  await load(
    calls,
    [
      call('c1', { at: '2026-12-01T10:00:00.123Z' }),
      call('c2', { at: '2026-12-01T10:15:00.123Z' }),
      call('c3', { at: '2026-12-01T10:30:00.124Z' }),
      call('c4', { at: '2026-12-01T10:31:00.000Z' }),
    ],
    [groups],
  );

  assert.deepEqual(readGroups(groups), {
    c1: 'call:c1',
    c2: 'call:c1',
    c3: 'call:c3',
    c4: 'call:c3',
  });
});

test('an inactivity gap keeps two users in the same minutes apart, and takes the calls with no user as one user', async () => {
  await using scratch = await scratchFolder();
  const calls = callsIn(scratch.path);
  const groups = new ConversationGroups({
    name: 'silver_query_groups',
    calls,
    withoutConversation: new InactivityGap({ minutes: 15 }),
  });
  const at = (minute: string) => `2026-12-01T10:${minute}:00.000Z`;

  await load(
    calls,
    [
      call('a1', { user_id: 'ann', at: at('00') }),
      call('b1', { user_id: 'bob', at: at('01') }),
      call('n1', { at: at('02') }),
      call('a2', { user_id: 'ann', at: at('03') }),
      call('b2', { user_id: 'bob', at: at('04') }),
      call('n2', { at: at('05') }),
    ],
    [groups],
  );

  assert.deepEqual(readGroups(groups), {
    a1: 'call:a1',
    a2: 'call:a1',
    b1: 'call:b1',
    b2: 'call:b1',
    n1: 'call:n1',
    n2: 'call:n1',
  });
});

test('the calls of another user do not fill the pause of a user, and the pause of a user does not split another', async () => {
  await using scratch = await scratchFolder();
  const calls = callsIn(scratch.path);
  const groups = new ConversationGroups({
    name: 'silver_query_groups',
    calls,
    withoutConversation: new InactivityGap({ minutes: 15 }),
  });
  const at = (minute: string) => `2026-12-01T10:${minute}:00.000Z`;

  await load(
    calls,
    [
      call('a1', { user_id: 'ann', at: at('00') }),
      call('b1', { user_id: 'bob', at: at('10') }),
      call('a2', { user_id: 'ann', at: at('20') }),
      call('b2', { user_id: 'bob', at: at('24') }),
    ],
    [groups],
  );

  assert.deepEqual(readGroups(groups), {
    a1: 'call:a1',
    a2: 'call:a2',
    b1: 'call:b1',
    b2: 'call:b1',
  });
});

test('a call of a known conversation does not join the calls before and after it', async () => {
  await using scratch = await scratchFolder();
  const calls = callsIn(scratch.path);
  const groups = new ConversationGroups({
    name: 'silver_query_groups',
    calls,
    withoutConversation: new InactivityGap({ minutes: 15 }),
  });

  await load(
    calls,
    [
      call('c1', { at: '2026-12-01T10:00:00.000Z' }),
      call('c2', { at: '2026-12-01T10:10:00.000Z', conversation_id: 'x' }),
      call('c3', { at: '2026-12-01T10:20:00.000Z' }),
    ],
    [groups],
  );

  assert.deepEqual(readGroups(groups), {
    c1: 'call:c1',
    c2: 'conversation:x',
    c3: 'call:c3',
  });
});

test('an inactivity gap orders times of different offsets by instant, and calls of one instant by id', async () => {
  await using scratch = await scratchFolder();
  const calls = callsIn(scratch.path);
  const groups = new ConversationGroups({
    name: 'silver_query_groups',
    calls,
    withoutConversation: new InactivityGap({ minutes: 15 }),
  });

  await load(
    calls,
    [
      call('later', { at: '2026-12-01T10:05:00.000Z' }),
      call('second', { at: '2026-12-01T10:00:00.000Z' }),
      call('first', { at: '2026-12-01T12:00:00.000+02:00' }),
      call('apart', { at: '2026-12-01T09:00:00.000-02:00' }),
    ],
    [groups],
  );

  assert.deepEqual(readGroups(groups), {
    first: 'call:first',
    second: 'call:first',
    later: 'call:first',
    apart: 'call:apart',
  });
});

test('OwnGroup gives each call without a conversation a group of its own', async () => {
  await using scratch = await scratchFolder();
  const calls = callsIn(scratch.path);
  const groups = new ConversationGroups({
    name: 'silver_query_groups',
    calls,
    withoutConversation: new OwnGroup(),
  });

  await load(
    calls,
    [
      call('c1', { user_id: 'ann' }),
      call('c2', { user_id: 'ann' }),
      call('c3', { user_id: 'ann', conversation_id: 'x' }),
    ],
    [groups],
  );

  assert.deepEqual(readGroups(groups), {
    c1: 'call:c1',
    c2: 'call:c2',
    c3: 'conversation:x',
  });
});

test.each(
  [0, -1, Number.NaN, Infinity].map((minutes) => ({ minutes })),
  ({ minutes }) =>
    test(`an inactivity gap of ${minutes} minutes is refused with a RangeError`, () => {
      assert.throws(() => new InactivityGap({ minutes }), {
        name: RangeError.name,
        message: `The minutes of an inactivity gap must be finite and above 0; got ${minutes}.`,
      });
    }),
);

type Published = Readonly<Record<string, unknown>>;
const everyField: RowFormat<Published> = {
  fields: [],
  parse: (fields) => ({ ...fields }),
  stringify: (query) => query,
};

async function readPublished(folder: string, subset: string) {
  const splits = await Promise.all(
    ['dev', 'test'].map((split) =>
      new MtebLayout<Published>({
        subset,
        split,
        queries: everyField,
      }).readTopics(new DirFileSystem(folder)),
    ),
  );
  return Object.fromEntries(
    splits.flatMap(({ queries }) =>
      [...queries].map(([id, { text: words, group }]) => [
        id,
        { text: words, group },
      ]),
    ),
  );
}

test('two subsets on two tools of one ToolCalls build with one ConversationGroups, and publish the text and the group of each query', async () => {
  await using scratch = await new TemporaryFiles().directory('tool-calls-', {
    files: {
      'card.md': '# Tools\n\nWhat the dataset is.\n',
      'releases/.gitkeep': '',
    },
  });
  const calls = callsIn(scratch.path);
  const corpus = new Corpus({
    view: new View({
      into: calls.into,
      name: 'gold_corpus',
      description: 'The documents.',
      columns: { _id: 'The id.', title: 'The title.', text: 'The text.' },
      sql: "SELECT 'd1' AS _id, NULL AS title, 'a document' AS text",
    }),
  });
  const splits = [
    new Split({ name: 'dev', role: 'dev' }),
    new Split({ name: 'test', role: 'test' }),
  ];
  const groups = new ConversationGroups({
    name: 'silver_query_groups',
    calls,
    withoutConversation: new OwnGroup(),
  });
  const builder = new DatasetBuilder({
    name: 'tools',
    repo: 'owner/tools',
    roles: new GroupRoles({ salt: 'tools', devShare: 0.5, groups }),
    subsets: [
      new Subset({
        name: 'search',
        corpus,
        queries: new ToolCallQueries({
          name: 'gold_search',
          calls,
          tool: 'search',
          query: 'question',
        }),
        splits,
      }),
      new Subset({
        name: 'lookup',
        corpus,
        queries: new ToolCallQueries({
          name: 'gold_lookup',
          calls,
          tool: 'lookup',
          query: 'term',
        }),
        splits,
      }),
    ],
  });
  const conversations = Array.from({ length: 12 }, (_, index) => `x${index}`);
  await load(
    calls,
    [
      ...conversations.flatMap((conversation_id) => [
        call(`s-${conversation_id}`, {
          conversation_id,
          arguments: JSON.stringify({ question: `ask ${conversation_id}` }),
        }),
        call(`l-${conversation_id}`, {
          conversation_id,
          tool: 'lookup',
          arguments: JSON.stringify({ term: `find ${conversation_id}` }),
        }),
      ]),
      call('s-empty', { arguments: '{"question":""}' }),
      call('s-alone', { arguments: '{"question":"ask alone"}' }),
    ],
    [groups, builder],
  );

  const { lock } = await builder.build({
    output: join(scratch.path, 'output', 'tools'),
    releases: join(scratch.path, 'releases'),
    card: { prose: join(scratch.path, 'card.md') },
  });

  const output = join(scratch.path, 'output', 'tools');
  assert.deepEqual(await readPublished(output, 'search'), {
    ...Object.fromEntries(
      conversations.map((id) => [
        `s-${id}`,
        { text: `ask ${id}`, group: `conversation:${id}` },
      ]),
    ),
    's-alone': { text: 'ask alone', group: 'call:s-alone' },
  });
  assert.deepEqual(
    await readPublished(output, 'lookup'),
    Object.fromEntries(
      conversations.map((id) => [
        `l-${id}`,
        { text: `find ${id}`, group: `conversation:${id}` },
      ]),
    ),
  );
  assert.deepEqual(lock.funnel.gold_search, { empty_query: 1 });
});

test('a plain View as calls is refused with a TypeError, by the type checker and at runtime', async () => {
  await using scratch = await scratchFolder();
  const view = new View({
    into: new SQLiteDestination({
      path: join(scratch.path, 'warehouse.sqlite'),
    }),
    name: 'silver_searches',
    description: 'Not ToolCalls.',
    columns: { call_id: 'The id.' },
    sql: "SELECT 'c1' AS call_id",
  });
  // The typecheck proves that the types refuse it too.
  true satisfies typeof view extends ToolCalls ? false : true;

  assert.throws(
    () =>
      Reflect.construct(ToolCallQueries, [
        {
          name: 'gold_queries',
          calls: view,
          tool: 'search',
          query: 'question',
        },
      ]),
    {
      name: TypeError.name,
      message:
        'The queries gold_queries have calls that are not ToolCalls: write new ToolCalls({ into, name, description, sql }).',
    },
  );
  assert.throws(
    () =>
      Reflect.construct(ConversationGroups, [
        {
          name: 'silver_query_groups',
          calls: view,
          withoutConversation: new OwnGroup(),
        },
      ]),
    {
      name: TypeError.name,
      message:
        'The groups silver_query_groups have calls that are not ToolCalls: write new ToolCalls({ into, name, description, sql }).',
    },
  );
});

test('the arguments of a tool say which names and values query and where take', async () => {
  await using scratch = await scratchFolder();
  const calls = callsIn(scratch.path);
  type SearchArguments = {
    question: string;
    corpus?: 'tickets' | 'articles';
    limit: number;
    tags: string[];
    hint: string | null;
    exact?: boolean | null;
  };
  const base = { name: 'gold_queries', calls, tool: 'search' };

  const declared = [
    new ToolCallQueries<SearchArguments>({
      ...base,
      query: 'question',
      where: { corpus: 'tickets', limit: 5 },
    }),
    new ToolCallQueries<SearchArguments>({
      ...base,
      query: 'hint',
      where: { exact: true },
    }),
    // @ts-expect-error the tool has no such argument
    new ToolCallQueries<SearchArguments>({ ...base, query: 'text' }),
    // @ts-expect-error a number is no query
    new ToolCallQueries<SearchArguments>({ ...base, query: 'limit' }),
    new ToolCallQueries<SearchArguments>({
      ...base,
      query: 'question',
      // @ts-expect-error the tool has no such corpus
      where: { corpus: 'archive' },
    }),
    new ToolCallQueries<SearchArguments>({
      ...base,
      query: 'question',
      // @ts-expect-error the tool has no such argument
      where: { page: 1 },
    }),
  ];
  const compareList = () =>
    new ToolCallQueries<SearchArguments>({
      ...base,
      query: 'question',
      // @ts-expect-error where compares no list
      where: { tags: ['a'] },
    });

  // The type checker asserts the rest: each @ts-expect-error is an error.
  assert.equal(declared.length, 6);
  assert.throws(compareList, {
    name: TypeError.name,
    message:
      'The queries gold_queries compare the argument tags with a value that is no text, finite number or boolean.',
  });
});

test('linked groups join two conversations that read one article, and a build publishes them', async () => {
  await using scratch = await new TemporaryFiles().directory('tool-calls-', {
    files: { 'card.md': '# Linked\n', 'releases/.gitkeep': '' },
  });
  const calls = callsIn(scratch.path);
  const { into } = calls;
  const conversations = new ConversationGroups({
    name: 'silver_conversations',
    calls,
    withoutConversation: new OwnGroup(),
  });
  const articles = new View({
    into,
    name: 'silver_call_articles',
    description: 'The article that each call was made from.',
    columns: { query_id: 'The call.', group_key: 'The article.' },
    sql: `SELECT call_id AS query_id, arguments ->> '$.article' AS group_key FROM "${calls.name}"`,
  });
  const linked = new LinkedGroups({
    name: 'silver_call',
    description: 'Calls that share a conversation or an article.',
    from: [conversations, articles],
  });
  const builder = new DatasetBuilder({
    name: 'linked-calls',
    roles: new GroupRoles({
      salt: 'linked-calls',
      devShare: 0.5,
      groups: linked.groups,
    }),
    subsets: [
      new Subset({
        name: 'search',
        corpus: new Corpus({
          view: new View({
            into,
            name: 'gold_corpus',
            description: 'The documents.',
            columns: { _id: 'The id.', title: 'The title.', text: 'The text.' },
            sql: "SELECT 'd1' AS _id, NULL AS title, 'An article' AS text",
          }),
        }),
        queries: new ToolCallQueries({
          name: 'gold_queries',
          calls,
          tool: 'search',
          query: 'question',
        }),
        splits: [
          new Split({ name: 'dev', role: 'dev' }),
          new Split({ name: 'test', role: 'test' }),
        ],
      }),
    ],
    repo: 'example/linked-calls',
  });
  const asked = (id: string, conversation_id: string, article: string | null) =>
    call(id, {
      conversation_id,
      arguments: JSON.stringify({ question: `words of ${id}`, article }),
    });
  await load(
    calls,
    [
      asked('c1', 'one', null),
      asked('c2', 'one', 'reset'),
      asked('c3', 'two', 'reset'),
      asked('c4', 'three', null),
      asked('c5', 'four', 'plan'),
      asked('c6', 'five', null),
    ],
    [conversations, articles, linked, builder],
  );

  const { lock } = await builder.build({
    output: join(scratch.path, 'output'),
    releases: join(scratch.path, 'releases'),
    card: { prose: join(scratch.path, 'card.md') },
  });

  assert.deepEqual(readGroups(linked.groups), {
    c1: 'c1',
    c2: 'c1',
    c3: 'c1',
    c4: 'c4',
    c5: 'c5',
    c6: 'c6',
  });
  assert.deepEqual(lock.splits, { search: { dev: 2, test: 4 } });
});
