import { View } from '@eltjs/elt-sqlite';

import { InvalidDeclaration } from '../declaration/invalid-declaration.ts';
import { ToolCalls } from './tool-calls.ts';
import type { WithoutConversation } from './without-conversation.ts';

/** The groups of GroupRoles: each call of any tool, by its conversation. */
export class ConversationGroups extends View {
  constructor({
    name,
    calls,
    withoutConversation,
  }: {
    name: string;
    calls: ToolCalls;
    withoutConversation: WithoutConversation;
  }) {
    // A declaration runs with no typecheck, so it can give a View here.
    if (!(calls instanceof ToolCalls))
      throw new InvalidDeclaration(
        `The groups ${name} have calls that are not ToolCalls: write new ToolCalls({ into, name, description, sql }).`,
      );
    const withoutId = `(SELECT * FROM "${calls.name}" WHERE conversation_id IS NULL)`;
    super({
      into: calls.into,
      name,
      description: `Each call of ${calls.name} with its conversation as its group. ${withoutConversation.description}`,
      columns: {
        query_id: 'The call_id of the call.',
        group_key:
          'conversation:<the conversation_id>, or call:<the call_id of the first call of the group> when the conversation is not known.',
      },
      // Subqueries and no WITH: a name of a WITH would hide a view of that name.
      sql: `
        SELECT
          call_id AS query_id,
          'conversation:' || conversation_id AS group_key
        FROM "${calls.name}"
        WHERE conversation_id IS NOT NULL
        UNION ALL
        SELECT call_id AS query_id, 'call:' || first_call_id AS group_key
        FROM (${withoutConversation.selectFirstCalls(withoutId)})`,
    });
  }
}
