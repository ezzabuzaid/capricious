import {
  type LoadedRow,
  type RuleColumns,
  type TableRuleResult,
  UniformTableRule,
} from '@eltjs/elt';
import z from 'zod';

import { LinkedQueries } from './linked-queries.ts';

const linkRows = z.array(z.tuple([z.string(), z.unknown(), z.unknown()]));
const link = z.object({
  query_id: z.string().min(1),
  group_key: z.string().min(1).nullable(),
});

const output = {
  query_id: { type: 'text', description: 'The query.' },
  group_key: {
    type: 'text',
    description: 'The smallest query id of its group, the shorter first.',
  },
} as const;
// A part is of all links, so it has no place in them.
const place = {} as const satisfies RuleColumns;
const reads = ['id', 'links'] as const;

type QueryGroup = { readonly query_id: string; readonly group_key: string };

function findGroups(links: string): QueryGroup[] {
  const queries = new LinkedQueries();
  // A key counts within its own view.
  const firstOf = new Map<string, Map<string, string>>();
  for (const [view, query_id, group_key] of linkRows.parse(JSON.parse(links))) {
    const row = link.safeParse({ query_id, group_key });
    // Thrown and not returned as an error, which elt would only store.
    if (!row.success)
      throw new TypeError(
        `${view} gives the row ${JSON.stringify({ query_id, group_key })}: query_id is a text that is not empty, and group_key is one too, or NULL when the query has no link.`,
      );
    const { query_id: id, group_key: key } = row.data;
    queries.add(id);
    if (key !== null)
      queries.join(
        id,
        firstOf.getOrInsertComputed(view, () => new Map()).getOrInsert(key, id),
      );
  }
  return Array.from(queries.roots(), ([id, root]) => ({
    query_id: id,
    group_key: root,
  }));
}

/** Makes one part for each query of the links: the query and its group. */
export class LinkedComponents extends UniformTableRule<
  string,
  typeof output,
  typeof place,
  typeof reads
> {
  readonly key = { name: 'id', description: 'The one row of all links.' };
  readonly output = output;
  readonly place = place;
  readonly batch = 1;
  readonly concurrency = 1;
  readonly reads = reads;

  read({ id, links }: LoadedRow<(typeof reads)[number]>) {
    return { key: String(id), input: String(links) };
  }

  // A change of how the groups are made takes the next number.
  async madeBy(): Promise<string> {
    return 'linked-groups-1';
  }

  async compute(
    inputs: readonly string[],
  ): Promise<readonly TableRuleResult<QueryGroup>[]> {
    return inputs.map((links) => {
      const [first, ...rest] = findGroups(links);
      return first === undefined
        ? { empty: true }
        : { parts: [first, ...rest] };
    });
  }
}
