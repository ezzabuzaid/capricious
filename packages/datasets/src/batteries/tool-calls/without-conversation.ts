/** How ConversationGroups groups the calls whose conversation is not known. */
export interface WithoutConversation {
  /** The rule as a sentence, for the description of the view. */
  readonly description: string;
  /**
   * A SELECT that gives each call its `call_id` and, as `first_call_id`, the
   * first call of its group. `calls` stands after FROM, and has the columns
   * of ToolCalls.
   */
  selectFirstCalls(calls: string): string;
}
