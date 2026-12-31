import { hash } from 'node:crypto';

import { CompositeDataset, RowRule } from '@eltjs/elt';
import { ComputedDataset, type SQLiteTable, View } from '@eltjs/elt-sqlite';

import type { Draw } from './draw.ts';

/**
 * A repeatable sample of the rows of a view: the same rows and columns, with
 * the reason `not_drawn` on each row that had no reason and was not drawn. The
 * salt and the `_id` alone give a row its number, so another text or another
 * order of the rows changes no draw.
 */
export class Sample extends CompositeDataset<SQLiteTable> {
  readonly name: string;
  readonly members: readonly [ComputedDataset<{ readonly _id: string }>, View];
  /** Each row of `from`, with its columns. */
  readonly rows: View;

  constructor({
    name,
    from,
    salt,
    draw,
  }: {
    name: string;
    from: View;
    salt: string;
    draw: Draw;
  }) {
    super();
    // A declaration runs with no typecheck, so it can give another value here.
    if (!(from instanceof View))
      throw new TypeError(
        `The sample ${name} has a from that is not a View: write new View({ into, name, description, columns, sql }), and give the view rows of another sample.`,
      );
    const missing = new Set(['_id', 'reason', ...draw.reads]).difference(
      new Set(Object.keys(from.columns)),
    );
    if (missing.size > 0)
      throw new TypeError(
        `The sample ${name} reads columns that the view ${from.name} does not have: ${[...missing].join(', ')}. Give the view each of them, or correct the name.`,
      );
    const { into } = from;
    const numbers = new ComputedDataset({
      into,
      name: `${salt}_numbers`,
      description: `The number of each row of ${from.name} for the salt ${JSON.stringify(salt)}. The name comes from the salt, so two samples with one salt are refused: their draws would not be independent.`,
      from: [from],
      compute: new RowRule({
        // A change of how the numbers are made takes the next number.
        madeBy: `sample-number-1 ${JSON.stringify(salt)}`,
        key: {
          name: 'id',
          description: 'The _id of the row.',
          columns: ['_id'],
        },
        reads: { _id: 'text' },
        output: {
          row_id: { type: 'text', description: 'The _id of the row.' },
          number: {
            type: 'integer',
            description:
              'The first 52 bits of a SHA-256 of the salt and the _id. The lowest numbers are drawn.',
          },
        },
        compute: ({ _id }) => ({
          value: {
            row_id: _id,
            number: Number.parseInt(
              hash('sha256', JSON.stringify([salt, _id])).slice(0, 13),
              16,
            ),
          },
        }),
      }),
    });
    const drawn = draw.selectDrawn({
      row: 'candidate',
      number: 'numbered.number',
    });
    // Each column with its table: SQLite reads an unknown bare name as a text.
    const selected = Object.keys(from.columns).map((column) =>
      column === 'reason'
        ? `coalesce(candidate.reason, iif(${drawn}, NULL, 'not_drawn')) AS reason`
        : `candidate."${column}" AS "${column}"`,
    );
    this.name = name;
    // A salt is any text, so the name that it makes can hold a quote.
    const numbersName = numbers.name.replaceAll('"', '""');
    this.rows = new View({
      into,
      name: `${name}_rows`,
      description: `The rows of ${from.name}. ${draw.description}`,
      columns: Object.fromEntries(
        Object.entries(from.columns).map(([column, description]) => [
          column,
          column === 'reason'
            ? `not_drawn when the sample alone left the row out, and else the reason of ${from.name}: ${description}`
            : description,
        ]),
      ),
      sql: `
        SELECT ${selected.join(', ')}
        FROM "${from.name}" AS candidate
        JOIN "${numbersName}" AS numbered ON numbered.row_id = candidate._id`,
    });
    this.members = Object.freeze([numbers, this.rows] as const);
    Object.freeze(this);
  }
}
