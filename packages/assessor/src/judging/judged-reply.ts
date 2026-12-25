// What one reply cost; cost in US dollars, as @zukhruf/batch gives it.
export type ReplyUsage = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cost: number;
};

// The grade that a reply gave, or why there is none.
export type ReplyOutcome<G extends number> =
  | {
      readonly kind: 'graded';
      readonly grade: G;
      readonly rationale: string;
      readonly usage: ReplyUsage;
    }
  | {
      readonly kind: 'failed';
      readonly reason: string;
      // Of a reply that was paid for and does not fit the output; a request
      // that got no reply cost nothing.
      readonly usage?: ReplyUsage;
    };

// What came back for one request of a judging. route is the place, among the
// routes of the judge's sending, of the one that answered; request is the
// prompt's request there.
export type JudgedReply<G extends number> = {
  readonly route: number;
  readonly query: string;
  readonly document: string;
  readonly request: string;
} & ReplyOutcome<G>;
