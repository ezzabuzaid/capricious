import { isDeepStrictEqual } from 'node:util';

import type { SchemaElement } from 'hyparquet';

import type { Document } from './corpus.ts';
import { RefusedFieldError } from './errors.ts';
import { ID_FIELDS } from './row-file.ts';
import { valueText } from './value-text.ts';

/**
 * One row of a corpus or a queries file, JSON Lines or parquet, and the
 * document or the query that it holds, as a `QrelsFormat` is one qrels file
 * and its `Qrels` (ADR 0011): ir_datasets' `_JsonlBase`, which is under its
 * docs and its queries. The id of the row is the layout's and no field here.
 * A query is plain data, so it survives `structuredClone` and `postMessage`.
 */
export interface RowFormat<T> {
  /**
   * The parquet schema of each field that `stringify` writes beside `_id`:
   * one list per field, the field's element first, then its children in
   * order, as hyparquet-writer's `schema` reads them. The `columns()` of a
   * layout names these fields.
   */
  readonly fields: ReadonlyArray<readonly [SchemaElement, ...SchemaElement[]]>;
  /**
   * The value of one row, from its fields with its id field left out. A
   * throw refuses the row: the layout throws a `RefusedRowError` that names
   * the row's line, with what `parse` threw as its cause.
   */
  parse(fields: Readonly<Record<string, unknown>>): T;
  /**
   * The fields that a layout writes beside the row's `_id`, and that `parse`
   * reads back to an equal value. They hold no `_id` of their own.
   */
  stringify(value: T): Readonly<Record<string, unknown>>;
}

/**
 * The query is one string field of its row, `text` as in BEIR and MTEB or the
 * one that `text` names, and every other field is ignored (ADR 0001, rule 2).
 */
export class TextQuery implements RowFormat<string> {
  readonly fields: RowFormat<string>['fields'];
  readonly #text: string;

  constructor({ text }: { readonly text: string } = { text: 'text' }) {
    refuseId('TextQuery', 'text', text);
    this.#text = text;
    this.fields = [stringField(text, 'REQUIRED')];
  }

  parse(fields: Readonly<Record<string, unknown>>): string {
    return readString(fields, this.#text);
  }

  stringify(query: string): Readonly<Record<string, unknown>> {
    return { [this.#text]: query };
  }
}

/**
 * The document has no title, and its text is one string field of its row, as
 * ir_datasets' `GenericDoc`. Every other field is ignored.
 */
export class TextDocument implements RowFormat<
  Document & { readonly title: undefined }
> {
  readonly fields: RowFormat<Document>['fields'];
  readonly #text: string;

  constructor({ text }: { readonly text: string }) {
    refuseId('TextDocument', 'text', text);
    this.#text = text;
    this.fields = [stringField(text, 'REQUIRED')];
  }

  parse(
    fields: Readonly<Record<string, unknown>>,
  ): Document & { readonly title: undefined } {
    return { title: undefined, text: readString(fields, this.#text) };
  }

  /**
   * A document that has a title is a `RangeError`, since the row has no field
   * for it. The type refuses one too, but not through a layout that is typed as
   * a `Layout` of any `Document`: TypeScript compares methods loosely.
   */
  stringify(
    document: Document & { readonly title: undefined },
  ): Readonly<Record<string, unknown>>;
  stringify({ title, text }: Document): Readonly<Record<string, unknown>> {
    if (title !== undefined)
      throw new RangeError(
        `A TextDocument writes no title, and a document has the title ${valueText(title)}: write it with a TitledDocument`,
      );
    return { [this.#text]: text };
  }
}

/**
 * The document has a title, which a row may lack, and a text, as ir_datasets'
 * `BeirTitleDoc`: the fields `title` and `text` of BEIR and MTEB, or the two
 * that the options name. Every other field is ignored.
 */
export class TitledDocument implements RowFormat<Document> {
  readonly fields: RowFormat<Document>['fields'];
  readonly #title: string;
  readonly #text: string;

  constructor(
    { title, text }: { readonly title: string; readonly text: string } = {
      title: 'title',
      text: 'text',
    },
  ) {
    refuseId('TitledDocument', 'title', title);
    refuseId('TitledDocument', 'text', text);
    if (title === text)
      throw new RangeError(
        `A TitledDocument reads its title and its text from two fields, not both from "${text}"`,
      );
    this.#title = title;
    this.#text = text;
    this.fields = [
      stringField(title, 'OPTIONAL'),
      stringField(text, 'REQUIRED'),
    ];
  }

  parse(fields: Readonly<Record<string, unknown>>): Document {
    const title = fields[this.#title];
    if (title !== undefined && typeof title !== 'string')
      throw new RefusedFieldError({
        field: this.#title,
        expected: 'a string or missing',
        given: title,
      });
    return { title, text: readString(fields, this.#text) };
  }

  stringify({ title, text }: Document): Readonly<Record<string, unknown>> {
    return { [this.#title]: title, [this.#text]: text };
  }
}

function stringField(
  name: string,
  repetition: 'REQUIRED' | 'OPTIONAL',
): RowFormat<unknown>['fields'][number] {
  return [
    {
      name,
      type: 'BYTE_ARRAY',
      converted_type: 'UTF8',
      repetition_type: repetition,
    },
  ];
}

function readString(
  fields: Readonly<Record<string, unknown>>,
  name: string,
): string {
  const value = fields[name];
  if (typeof value !== 'string')
    throw new RefusedFieldError({
      field: name,
      expected: 'a string',
      given: value,
    });
  return value;
}

// A layout leaves the id fields out of what parse gets, so a format that reads
// one would refuse each row.
function refuseId(format: string, part: 'title' | 'text', field: string): void {
  if (isId(field))
    throw new RangeError(
      `A ${format} reads its ${part} from the field "${field}", which a layout reads as the id of a row`,
    );
}

function refuseIdFields(
  part: 'queries' | 'documents',
  format: Pick<RowFormat<unknown>, 'fields'>,
): void {
  const field = columns(format).find(isId);
  if (field !== undefined)
    throw new RangeError(
      `The format of the ${part} names the field "${field}", which a layout reads as the id of a row`,
    );
}

/** Whether a layout reads the field as the id of a row. */
export function isId(field: string): boolean {
  return ID_FIELDS.some((id) => id === field);
}

/**
 * `T` when `Q` is `string` exactly, else `never`: the options of a layout's
 * constructor that takes no `queries` and reads each query as its `text`.
 * `string | Foo` is left out too, since `TextQuery.stringify` writes a string
 * only.
 */
export type WhenText<Q, T> = [Q] extends [string]
  ? [string] extends [Q]
    ? T
    : never
  : never;

/**
 * `T` when `D` is `Document` exactly, else `never`: the options of a layout's
 * constructor that takes no `documents` and reads each document as its
 * `title` and its `text`. A field that a `D` may have is compared by its key,
 * since a `Document` is a `D` whose optional fields are missing.
 */
export type WhenDocument<D extends Document, T> = [Document] extends [D]
  ? [keyof D] extends [keyof Document]
    ? T
    : never
  : never;

/**
 * The formats that a layout's constructor takes: `queries` for the rows of the
 * queries, or none for a `TextQuery`, and `documents` for those of the corpus,
 * or none for a `TitledDocument`.
 */
export type FormatOptions<Q, D extends Document> = (
  { readonly queries: RowFormat<Q> } | WhenText<Q, { readonly queries?: never }>
) &
  (
    | { readonly documents: RowFormat<D> }
    | WhenDocument<D, { readonly documents?: never }>
  );

/** The formats that a constructor got, before the default takes the place of a missing one. */
export type GivenFormats<Q, D extends Document> = {
  readonly queries?: RowFormat<Q>;
  readonly documents?: RowFormat<D>;
};

/**
 * The names of the fields that a layout reads and writes beside the id of a
 * row, in the order of its formats. A key is absent when they are those of the
 * default format, so a key that a host stored for such a layout holds.
 */
export type FormatColumns = {
  readonly queries?: readonly string[];
  readonly documents?: readonly string[];
};

const QUERY_COLUMNS = columns(new TextQuery());
const DOCUMENT_COLUMNS = columns(new TitledDocument());

/** The formats of a layout, with the default for each one that its options lack. */
export class LayoutFormats<Q, D extends Document> {
  readonly queries: RowFormat<Q>;
  readonly documents: RowFormat<D>;

  constructor({ queries, documents }: GivenFormats<Q, D>) {
    this.queries = orText(queries);
    this.documents = orTitled(documents);
    refuseIdFields('queries', this.queries);
    refuseIdFields('documents', this.documents);
  }

  columns(): FormatColumns {
    const queries = columns(this.queries);
    const documents = columns(this.documents);
    return {
      ...(isDeepStrictEqual(queries, QUERY_COLUMNS) ? {} : { queries }),
      ...(isDeepStrictEqual(documents, DOCUMENT_COLUMNS) ? {} : { documents }),
    };
  }
}

export function columns({
  fields,
}: Pick<RowFormat<unknown>, 'fields'>): readonly string[] {
  return fields.map(([{ name }]) => name);
}

/**
 * `queries`, or `TextQuery` when the constructor of a layout took none, which
 * `FormatOptions` allows only for a `Layout<string>`. The signature proves
 * that `Q` is `string` when `queries` is undefined, a proof that TypeScript
 * cannot follow into the generic body of a constructor, so this one generic
 * signature over a `string` body is the bridge, and only the options of a
 * `FormatOptions` constructor may reach it without `queries`.
 */
function orText<Q>(queries: RowFormat<Q> | undefined): RowFormat<Q>;
function orText(queries: RowFormat<string> | undefined): RowFormat<string> {
  return queries ?? new TextQuery();
}

/** `documents`, or `TitledDocument` when the constructor took none: the bridge of `orText` for a `Document`. */
function orTitled<D extends Document>(
  documents: RowFormat<D> | undefined,
): RowFormat<D>;
function orTitled(
  documents: RowFormat<Document> | undefined,
): RowFormat<Document> {
  return documents ?? new TitledDocument();
}
