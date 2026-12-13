import type { Grade } from '../umbrela/umbrela-judge.ts';

export type Judgments = {
  readonly id: string;
  readonly snapshot: string;
  readonly judge: {
    readonly model: string;
    readonly settings: Readonly<Record<string, unknown>>;
    readonly prompt: string;
  };
  // query → document → grade
  readonly qrels: ReadonlyMap<string, ReadonlyMap<string, Grade>>;
  readonly failed: readonly {
    readonly query: string;
    readonly document: string;
    readonly reason: string;
  }[];
  // Only the calls that answered; cost in US dollars.
  readonly usage: {
    readonly calls: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cost: number;
  };
};
