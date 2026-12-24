import type { JudgedReply } from './judged-reply.ts';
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
  const usage = { calls: 0, inputTokens: 0, outputTokens: 0, cost: 0 };
  for (const reply of replies) {
    const { query, document, request } = reply;
    if (reply.usage !== undefined) {
      usage.calls += 1;
      usage.inputTokens += reply.usage.inputTokens;
      usage.outputTokens += reply.usage.outputTokens;
      usage.cost += reply.usage.cost;
    }
    if (reply.kind === 'failed') {
      failed.push({ query, document, request, reason: reply.reason });
      continue;
    }
    const { grade, rationale } = reply;
    qrels
      .getOrInsertComputed(query, () => new Map())
      .set(document, { grade, request, rationale });
  }
  return { qrels, failed, usage };
}
