// What a judging keeps of itself before its judgments files are written: each
// reply, as it arrives, so a judging whose process dies loses no answer that
// was paid for.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { CorruptJournalError, Journal } from '@zukhruf/journal';
import { z } from 'zod';

import type { JudgedReply } from './judged-reply.ts';
import { JudgingRoutes } from './judging-routes.ts';
import { graded, judge, pair, tokensAndCost } from './judgments-file.ts';
import type { Judgments } from './judgments.ts';
import { type Prompt, canonical } from './rubric-judge.ts';

// What an earlier process left of its judging: how many requests it had to
// send, how many of them have a reply here, failed ones too, and the judgments
// that the replies make, under the ids that their files get.
export type EarlierJudging = {
  readonly requests: number;
  readonly answered: number;
  readonly judgments: readonly Judgments<number>[];
};

// A judging starts with its line, before its first reply; each reply line is
// of the judging line before it.
type JudgingLine = {
  readonly kind: 'judging';
  readonly requests: number;
  readonly routes: readonly Pick<Judgments<number>, 'id' | 'judge'>[];
};
type Line = JudgingLine | JudgedReply<number>;

const sent = { route: z.int().min(0), ...pair };
const line = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('judging'),
    requests: z.int().positive(),
    routes: z.array(z.strictObject({ id: z.string(), judge })).min(1),
  }),
  z.strictObject({
    kind: z.literal('graded'),
    ...sent,
    ...graded.shape,
    usage: tokensAndCost,
  }),
  z.strictObject({
    kind: z.literal('failed'),
    ...sent,
    reason: z.string(),
    usage: tokensAndCost.optional(),
  }),
]);

// A judging as the file holds it.
type Judging = {
  readonly line: JudgingLine;
  readonly replies: JudgedReply<number>[];
};

// The journal of one judge's judging, at path: a Journal of @zukhruf/journal,
// so a torn last line is dropped and any other bad line is refused with a
// CorruptJournalError. Its name has no key of the work, as a run's journal
// has: replies were paid for, so those of a changed judge are kept, and the
// request of each says whether its grade still holds.
export class JudgmentsJournal {
  readonly #journal: Journal<Line>;

  constructor(path: string) {
    this.#journal = new Journal<Line>(path, (value) => line.parse(value));
  }

  // undefined when no judging got a reply.
  async earlier(): Promise<EarlierJudging | undefined> {
    const judgings = (await this.#judgings()).filter(
      ({ replies }) => replies.length > 0,
    );
    const last = judgings.at(-1);
    if (last === undefined) return undefined;
    return {
      requests: last.line.requests,
      answered: judgings.reduce((sum, { replies }) => sum + replies.length, 0),
      judgments: judgings.flatMap(({ line: { routes }, replies }) =>
        new JudgingRoutes(routes).judgments(replies),
      ),
    };
  }

  // Appends each reply as it comes, and asks for the next one once it is in the
  // file: a batch forgets itself when it is asked for the result after its
  // last. prompts are those that were sent, judges the judge on each of its
  // routes.
  //
  // The judging's line goes out with its first reply, so a send that is
  // refused leaves no journal. The judging of an earlier process goes on under
  // its own ids, so its replies and the new ones make one file, and a reply
  // whose prompt has one here is not written again: a batch that is attached
  // to gives all of its results again, and on any route. A judge that changed
  // starts a judging of its own, as a judgments file names the one judge that
  // gave its grades. The judges are compared as JSON, which is what the file
  // holds: a setting declared as undefined is not in it.
  async keep({
    prompts,
    judges,
    replies,
  }: {
    readonly prompts: readonly Prompt[];
    readonly judges: readonly [
      Judgments<number>['judge'],
      ...Judgments<number>['judge'][],
    ];
    readonly replies: AsyncIterable<JudgedReply<number>>;
  }): Promise<void> {
    const earlier = await this.#judgings();
    const held = heldRequests(
      prompts,
      earlier.flatMap((judging) => judging.replies),
    );
    let begun = isDeepStrictEqual(
      earlier.at(-1)?.line.routes.map(({ judge }) => canonical(judge)),
      judges.map(canonical),
    );
    for await (const reply of replies) {
      // Such a line would make the journal, with the replies that were paid
      // for, one that no later process reads.
      if (judges[reply.route] === undefined)
        throw new TypeError(
          `A reply names route ${reply.route}, and the judge has ${judges.length}`,
        );
      if (held.has(requestKey(reply))) continue;
      if (!begun) {
        await this.#journal.append({
          kind: 'judging',
          requests: prompts.length,
          routes: judges.map((judge) => ({ id: randomUUID(), judge })),
        });
        begun = true;
      }
      await this.#journal.append(reply);
    }
  }

  // Deletes the journal, once the judgments files are written.
  ended(): Promise<void> {
    return this.#journal.remove();
  }

  async #judgings(): Promise<readonly Judging[]> {
    const judgings: Judging[] = [];
    for (const [at, entry] of (await this.#journal.read()).entries()) {
      if (entry.kind === 'judging') {
        judgings.push({ line: entry, replies: [] });
        continue;
      }
      const current = judgings.at(-1);
      if (current?.line.routes[entry.route] === undefined)
        throw new CorruptJournalError(this.#journal.path, at + 1, {
          cause: new Error(
            `the reply for query ${entry.query} and document ${entry.document} names route ${entry.route}, which no judging before it has`,
          ),
        });
      current.replies.push(entry);
    }
    return judgings;
  }
}

// Every request of each prompt that one of replies answers: one for its query
// and its document, with one of its requests. A request alone does not say
// which prompt it is of, as two queries of one text, or two documents of one
// passage, send the same.
function heldRequests(
  prompts: readonly Prompt[],
  replies: readonly JudgedReply<number>[],
): ReadonlySet<string> {
  const answered = new Set(replies.map(requestKey));
  return new Set(
    prompts
      .map(({ query, document, requests }) =>
        requests.map((request) => requestKey({ query, document, request })),
      )
      .filter((keys) => keys.some((key) => answered.has(key)))
      .flat(),
  );
}

function requestKey({
  query,
  document,
  request,
}: Pick<JudgedReply<number>, 'query' | 'document' | 'request'>): string {
  return JSON.stringify([query, document, request]);
}
