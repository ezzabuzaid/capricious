import {
  type JudgedReply,
  type ReplyUsage,
  usageParts,
} from './judged-reply.ts';
import type { Judgments } from './judgments.ts';
import type { Graded } from './rubric-judge.ts';

// The routes of one judging, in the order of the judge's sending: the id of
// the judgments that each gives, and the judge as that route sends it.
export class JudgingRoutes {
  readonly #routes: readonly Pick<Judgments<number>, 'id' | 'judge'>[];

  constructor(routes: readonly Pick<Judgments<number>, 'id' | 'judge'>[]) {
    this.#routes = routes;
  }

  // One judgments of each route that answered, the first to answer first: a
  // judgments names one model and the settings that its grades were sent with.
  judgments<G extends number>(
    replies: readonly JudgedReply<G>[],
  ): Judgments<G>[] {
    return Map.groupBy(replies, ({ route }) => route)
      .entries()
      .map(([route, answered]) => {
        const sent = this.#routes[route];
        if (sent === undefined)
          throw new TypeError(
            `A reply names route ${route}, and the judging has ${this.#routes.length}`,
          );
        return { ...sent, ...grades(answered) };
      })
      .toArray();
  }
}

function grades<G extends number>(
  replies: readonly JudgedReply<G>[],
): Omit<Judgments<G>, 'id' | 'judge'> {
  const qrels = new Map<string, Map<string, Graded<G>>>();
  const failed: Judgments<G>['failed'][number][] = [];
  const paid: ReplyUsage[] = [];
  for (const reply of replies) {
    const { query, document, request } = reply;
    if (reply.usage !== undefined) paid.push(reply.usage);
    if (reply.kind === 'failed') {
      failed.push({ query, document, request, reason: reply.reason });
      continue;
    }
    const { grade, rationale } = reply;
    qrels
      .getOrInsertComputed(query, () => new Map())
      .set(document, { grade, request, rationale });
  }
  return { qrels, failed, usage: spent(paid) };
}

// The sum of each part over the calls that know it, and how many do not. No
// call at all is a sum of 0: nothing was spent.
function spent(paid: readonly ReplyUsage[]): Judgments<number>['usage'] {
  const sums: Partial<Record<keyof ReplyUsage, number>> = {};
  const unknown: Partial<Record<keyof ReplyUsage, number>> = {};
  for (const part of usageParts) {
    const known = paid
      .map((usage) => usage[part])
      .filter((value) => value !== undefined);
    const lacking = paid.length - known.length;
    if (lacking > 0) unknown[part] = lacking;
    if (lacking === 0 || known.length > 0)
      sums[part] = known.reduce((sum, value) => sum + value, 0);
  }
  const usage = { calls: paid.length, ...sums };
  return Object.keys(unknown).length === 0 ? usage : { ...usage, unknown };
}
