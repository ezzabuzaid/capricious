import type { WithoutConversation } from './without-conversation.ts';

/** Each call without a conversation is a group of its own. */
export class OwnGroup implements WithoutConversation {
  readonly description =
    'A call without a conversation is a group of its own, so one conversation can be in several groups.';

  selectFirstCalls(calls: string): string {
    return `SELECT call_id, call_id AS first_call_id FROM ${calls}`;
  }
}
