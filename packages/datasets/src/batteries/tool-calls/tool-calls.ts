import { type SQLiteDestination, View } from '@eltjs/elt-sqlite';

/** The tool calls that a product recorded: a View with one row for each call. */
export class ToolCalls extends View {
  // Without a member of its own, this type would take any View. It is only a
  // type, as View freezes itself and so no subclass can add a public field.
  declare protected readonly rows: 'tool calls';

  constructor({
    into,
    name,
    description,
    sql,
  }: {
    into: SQLiteDestination;
    name: string;
    description: string;
    sql: string;
  }) {
    super({
      into,
      name,
      description,
      columns: {
        call_id: 'The id of the call, unique in this view.',
        at: 'When the call was made, as an ISO time with its offset.',
        tool: 'The name of the tool.',
        arguments:
          'The arguments of the call as a JSON object; NULL when they were not recorded.',
        conversation_id:
          'The conversation of the call; NULL when it is not known, never an empty text.',
        user_id:
          'Who made the call; NULL when it is not known. It is never published.',
        failed: '0 when the call succeeded; any other value is a failure.',
      },
      sql,
    });
  }
}
