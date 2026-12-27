import { RefusedDataError, type Row } from '@zukhruf/evals/ranking';

import type { IdFields } from './row-file.ts';
import type { RowFormat } from './row-format.ts';

/** The id of the row, which `seen` does not hold yet. */
export function newId(
  row: Row,
  seen: { has(id: string): boolean },
  names: IdFields,
): string {
  const id = row.id(names);
  if (seen.has(id))
    throw new RefusedDataError(
      `${row.where}: the ${names.join(' or ')} "${id}" is listed a second time`,
    );
  return id;
}

/**
 * The document or the query of the row, which `format` parses from its fields
 * with the id fields `ids` left out; the error of a row that does not parse
 * starts with its place.
 */
export function parseValue<T>(
  row: Row,
  format: Pick<RowFormat<T>, 'parse'>,
  ids: IdFields,
): T {
  const fields = Object.fromEntries(
    Object.entries(row.fields).filter(
      ([name]) => !ids.some((id) => id === name),
    ),
  );
  try {
    return format.parse(fields);
  } catch (error) {
    throw new RefusedDataError(
      `${row.where}: ${Error.isError(error) ? error.message : String(error)}`,
      { cause: error },
    );
  }
}
