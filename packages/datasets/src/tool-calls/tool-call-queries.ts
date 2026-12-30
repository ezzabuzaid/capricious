import { View } from '@eltjs/elt-sqlite';

import { InvalidDeclaration } from '../declaration/invalid-declaration.ts';
import { literal } from './literal.ts';
import { ToolCalls } from './tool-calls.ts';

/** What `where` can compare an argument with. */
export type ArgumentValue = string | number | boolean;

/** The arguments of a tool whose type is not given: any name is accepted. */
export type AnyArguments = Readonly<Record<string, unknown>>;

/** The names of the arguments that are text. */
export type TextArgument<Arguments extends object> =
  string extends keyof Arguments
    ? string
    : {
        [Name in keyof Arguments]-?: Exclude<
          Arguments[Name],
          undefined
        > extends string
          ? Name
          : never;
      }[keyof Arguments] &
        string;

/** The value that each named argument must have. */
export type ArgumentFilter<Arguments extends object> =
  string extends keyof Arguments
    ? Readonly<Record<string, ArgumentValue>>
    : {
        readonly [
          Name in keyof Arguments as Exclude<
            Arguments[Name],
            undefined
          > extends ArgumentValue
            ? Name
            : never
        ]?: Exclude<Arguments[Name], undefined>;
      };

/** The queries of a Subset: each call of one tool, by one of its arguments. */
export class ToolCallQueries<
  Arguments extends object = AnyArguments,
> extends View {
  constructor({
    name,
    calls,
    tool,
    query,
    where,
  }: {
    name: string;
    calls: ToolCalls;
    tool: string;
    query: NoInfer<TextArgument<Arguments>>;
    where?: NoInfer<ArgumentFilter<Arguments>>;
  }) {
    // A declaration runs with no typecheck, so it can give a View here.
    if (!(calls instanceof ToolCalls))
      throw new InvalidDeclaration(
        `The queries ${name} have calls that are not ToolCalls: write new ToolCalls({ into, name, description, sql }).`,
      );
    const queryArgument = argument(query);
    const filters =
      where === undefined
        ? []
        : Object.entries<unknown>(where).map(([key, value]) => {
            return {
              type: argument(key).type,
              rule: `${key} is ${JSON.stringify(value)}`,
              same: equals({ name, key, value }),
            };
          });
    const kept = [
      `tool = ${literal(tool)}`,
      ...filters.map(({ type, same }) => `(${type} IS NULL OR ${same})`),
    ];
    super({
      into: calls.into,
      name,
      description: [
        `Each call of the tool ${tool} in ${calls.name} as a query.`,
        ...filters.map(
          ({ rule }) => `Only where ${rule}, or where that cannot be tested.`,
        ),
      ].join(' '),
      columns: {
        _id: 'The call_id of the call.',
        text: `The argument ${query}, as the caller wrote it; NULL when the call has no such text.`,
        at: 'When the call was made, as an ISO time with its offset.',
        reason:
          'Why the query is not published, the first that applies: call_failed, arguments_not_recorded, arguments_unreadable, filter_argument_missing, query_not_text or empty_query; NULL when it is published.',
      },
      // A JSON function fails the whole read on a text that is not JSON, and
      // only CASE says which part SQLite computes first.
      sql: `
        SELECT
          call_id AS _id,
          CASE WHEN ${queryArgument.type} = 'text' THEN ${queryArgument.value} END AS text,
          at,
          CASE
            WHEN failed IS NOT 0 THEN 'call_failed'
            WHEN arguments IS NULL THEN 'arguments_not_recorded'
            WHEN readable IS NULL THEN 'arguments_unreadable'
            ${filters.map(({ type }) => `WHEN ${type} IS NULL THEN 'filter_argument_missing'`).join(' ')}
            WHEN ${queryArgument.type} IS NOT 'text' THEN 'query_not_text'
            WHEN trim(${queryArgument.value}, char(9, 10, 11, 12, 13, 32)) = '' THEN 'empty_query'
          END AS reason
        FROM (
          SELECT
            call_id,
            at,
            tool,
            failed,
            arguments,
            CASE WHEN json_valid(arguments) THEN
              CASE WHEN json_type(arguments) = 'object' THEN arguments END
            END AS readable
          FROM "${calls.name}"
        )
        WHERE ${kept.join(' AND ')}`,
    });
  }
}

// In a path of SQLite, a name in double quotes is one key, with the escapes of JSON.
function argument(name: string) {
  const path = literal(`$.${JSON.stringify(name)}`);
  return {
    type: `json_type(readable, ${path})`,
    value: `readable ->> ${path}`,
  };
}

// ->> gives 1 for true, so the JSON type is compared as well.
function equals({
  name,
  key,
  value,
}: {
  name: string;
  key: string;
  value: unknown;
}): string {
  const { type, value: found } = argument(key);
  if (typeof value === 'string')
    return `(${type} = 'text' AND ${found} = ${literal(value)})`;
  if (typeof value === 'boolean') return `${type} = '${String(value)}'`;
  if (typeof value === 'number' && Number.isFinite(value))
    return `(${type} IN ('integer', 'real') AND ${found} = ${value})`;
  throw new InvalidDeclaration(
    `The queries ${name} compare the argument ${key} with a value that is no text, finite number or boolean.`,
  );
}
