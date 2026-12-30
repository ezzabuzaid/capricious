import { CompositeDataset } from '@eltjs/elt';
import { ComputedDataset, type SQLiteTable, View } from '@eltjs/elt-sqlite';

import { MissingPartError } from '../invalid-declaration/missing-part-error.ts';
import { TwoWarehousesError } from '../invalid-declaration/two-warehouses-error.ts';
import { WrongPartError } from '../invalid-declaration/wrong-part-error.ts';
import { literal } from '../warehouse/literal.ts';
import { LinkedComponents } from './linked-components.ts';

// SQLite reads a blob as JSONB, so one could pass as NULL or as a text. An
// object is neither, so the rule refuses it and names its row.
function jsonValue(column: string): string {
  return `CASE typeof(${column}) WHEN 'blob' THEN json_object('blob', hex(${column})) ELSE ${column} END`;
}

/**
 * The groups of GroupRoles, from views of `query_id` and `group_key` in which
 * a query can have several rows: the queries that share a key in one view,
 * directly or through other queries, are one group.
 */
export class LinkedGroups extends CompositeDataset<SQLiteTable> {
  readonly name: string;
  readonly members: readonly [View, ComputedDataset<string>, View];
  /** One row for each query: its `query_id`, and the `group_key` of its group. */
  readonly groups: View;
  readonly from: readonly [View, ...View[]];

  constructor({
    name,
    description,
    from,
  }: {
    name: string;
    description: string;
    from: readonly [View, ...View[]];
  }) {
    super();
    // A declaration runs with no typecheck, so it can give no view here, or
    // another value.
    if (from.length === 0) throw new MissingPartError('view', name);
    if (!from.every((view) => view instanceof View))
      throw new WrongPartError('linked groups', name);
    const [first] = from;
    const { into } = first;
    const stray = from.find((view) => view.into.path !== into.path);
    if (stray !== undefined)
      throw new TwoWarehousesError({
        owner: 'linked groups',
        name,
        views: [first, stray],
      });
    const rows = from.map(
      (view) =>
        `SELECT ${literal(view.name)} AS view, query_id, group_key FROM "${view.name}"`,
    );
    const links = new View({
      into,
      name: `${name}_links`,
      description: `The links of ${name}, in one row.`,
      columns: {
        id: 'Always all.',
        links:
          'A sorted JSON list, with [view, query_id, group_key] for each row of each view.',
      },
      // Sorted, so the order of the rows of a view changes nothing.
      sql: `
        SELECT
          'all' AS id,
          json_group_array(
            json_array(view, ${jsonValue('query_id')}, ${jsonValue('group_key')})
            ORDER BY view, query_id, group_key
          ) AS links
        FROM (${rows.join(' UNION ALL ')})`,
    });
    const components = new ComputedDataset({
      into,
      name: `${name}_components`,
      description: `The groups of ${name}, computed from all links at once.`,
      from: [links],
      compute: new LinkedComponents(),
    });
    this.name = name;
    this.groups = new View({
      into,
      name: `${name}_groups`,
      description,
      columns: {
        query_id: 'The query.',
        group_key: 'The smallest query id of its group, the shorter first.',
      },
      sql: `SELECT query_id, group_key FROM "${components.name}_parts"`,
    });
    this.members = Object.freeze([links, components, this.groups] as const);
    this.from = Object.freeze([...from] as const);
    Object.freeze(this);
  }
}
