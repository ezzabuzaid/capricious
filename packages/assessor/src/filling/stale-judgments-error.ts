// Judgments made from another snapshot of the collection than the one being
// filled. Their grades do not carry over, not even for the pairs whose texts
// are unchanged: TREC and ir_datasets tie qrels to one version of a
// collection, so a new version is judged anew.
export class StaleJudgmentsError extends Error {
  readonly judgments: string;
  readonly snapshot: string;
  readonly collectionSnapshot: string;

  constructor(judgments: string, snapshot: string, collectionSnapshot: string) {
    super(
      `the judgments ${judgments} were made from the collection's snapshot ${snapshot}, and the collection is now ${collectionSnapshot}`,
    );
    this.name = 'StaleJudgmentsError';
    this.judgments = judgments;
    this.snapshot = snapshot;
    this.collectionSnapshot = collectionSnapshot;
  }
}
