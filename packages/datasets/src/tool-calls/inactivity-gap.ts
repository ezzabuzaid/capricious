import { InvalidDeclaration } from '../declaration/invalid-declaration.ts';
import type { WithoutConversation } from './without-conversation.ts';

/** The calls of one user without a conversation are one group until a pause. */
export class InactivityGap implements WithoutConversation {
  readonly description: string;
  readonly #minutes: number;

  constructor({ minutes }: { minutes: number }) {
    if (!(Number.isFinite(minutes) && minutes > 0))
      throw new InvalidDeclaration(
        `The minutes of an inactivity gap must be finite and above 0; got ${minutes}.`,
      );
    this.#minutes = minutes;
    this.description = `The calls of one user without a conversation are one group until a pause of more than ${minutes} minutes. Calls with no user count as one user, so a group can join several people.`;
  }

  // The times are whole milliseconds, so that a pause of exactly the minutes
  // is not longer than they are by a rounding error.
  selectFirstCalls(calls: string): string {
    return `
      SELECT
        call_id,
        first_value(call_id) OVER (
          PARTITION BY user_id, pauses ORDER BY instant, call_id
        ) AS first_call_id
      FROM (
        SELECT
          call_id,
          user_id,
          instant,
          count(*) FILTER (
            WHERE instant - previous_instant > round(${this.#minutes} * 60000.0)
          ) OVER (PARTITION BY user_id ORDER BY instant, call_id) AS pauses
        FROM (
          SELECT
            call_id,
            user_id,
            instant,
            lag(instant) OVER (
              PARTITION BY user_id ORDER BY instant, call_id
            ) AS previous_instant
          FROM (
            SELECT
              call_id,
              user_id,
              CAST(round(unixepoch(at, 'subsec') * 1000) AS INTEGER) AS instant
            FROM ${calls}
          )
        )
      )`;
  }
}
