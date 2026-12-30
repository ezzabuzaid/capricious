import type { Run } from '@zukhruf/evals/ranking';
import type { QueryType } from '@zukhruf/retrieval';

import {
  type CheckedPair,
  type GradeScale,
  gradeOnScale,
} from '@capricious/assessor';
import {
  type ColumnsData,
  EmptySliceError,
  type PairSlice,
  RefusedCollectionError,
  type SliceCounts,
  type SlicedCollection,
  type TestCollection,
} from '@capricious/collections';
import { DeclarationError } from '@capricious/declarations';
import { TestCollectionError } from '@capricious/declarations/collection';
import type { LoadedEvaluation } from '@capricious/declarations/loaders';

import type { CollectionJudge } from './collection-judge.ts';
import { EvaluatedRuns, type RunScoreFiles } from './evaluated-runs.ts';
import { writeScores } from './files.ts';

// The runs on a slice, or why no measure has a value there.
export type SliceScores = { readonly name: string } & (
  | {
      readonly kind: 'scored';
      readonly counts: SliceCounts;
      readonly runs: EvaluatedRuns;
    }
  | { readonly kind: 'unscored'; readonly reason: string }
);

export type AgreedPairs = { readonly pairs: number; readonly agreed: number };

// How many of the known pairs that a judge graded it graded as people did, by
// where the slice has the pair.
export type SliceAgreement = {
  readonly name: string;
  readonly inside: AgreedPairs;
  readonly outside: AgreedPairs;
  readonly unknown: AgreedPairs;
};

// A slice that an evaluation declares, on one split of its collection.
export class DeclaredSlice {
  readonly slice: PairSlice;
  // The slice's own name, but for two slices of one name in a judge's agreement.
  readonly name: string;
  readonly #loaded: LoadedEvaluation;
  readonly #split: string;

  constructor(
    slice: PairSlice,
    loaded: LoadedEvaluation,
    split: string,
    name = slice.name,
  ) {
    this.slice = slice;
    this.name = name;
    this.#loaded = loaded;
    this.#split = split;
  }

  // As declared, under the name that tells it from the others.
  toJSON() {
    return { ...this.slice.toJSON(), name: this.name };
  }

  // A slice that is empty on this split is a result of it. Every other refusal is
  // a mistake of the declaration or of the data (ADR 0022).
  async score(
    collection: TestCollection<QueryType>,
    runs: readonly Run[],
  ): Promise<SliceScores> {
    const columns = await this.#columns();
    let sliced: SlicedCollection;
    try {
      sliced = this.slice.of(collection, columns);
    } catch (error) {
      if (error instanceof EmptySliceError)
        return { name: this.name, kind: 'unscored', reason: error.message };
      throw this.#named(error);
    }
    return {
      name: this.name,
      kind: 'scored',
      counts: sliced.counts,
      runs: new EvaluatedRuns(this.#loaded.evaluation, (measures) =>
        sliced.evaluate(runs, measures),
      ),
    };
  }

  async agreement(
    pairs: readonly CheckedPair[],
    scale: GradeScale,
  ): Promise<SliceAgreement> {
    const columns = await this.#columns();
    const membership = (pair: CheckedPair) => {
      try {
        return this.slice.membership(pair, columns);
      } catch (error) {
        throw this.#named(error);
      }
    };
    const byMembership = Map.groupBy(pairs, membership);
    const agreed = (of: 'inside' | 'outside' | 'unknown'): AgreedPairs => {
      const found = byMembership.get(of) ?? [];
      return {
        pairs: found.length,
        agreed: found.filter(
          ({ human, judge }) => gradeOnScale(judge, scale) === human,
        ).length,
      };
    };
    return {
      name: this.name,
      inside: agreed('inside'),
      outside: agreed('outside'),
      unknown: agreed('unknown'),
    };
  }

  // From the layout that systems read. It is the layout of the rows that are
  // scored, and an evaluation with no judge has no other.
  async #columns(): Promise<ColumnsData> {
    try {
      return await this.#loaded.evaluation.collection.readColumns(
        this.#split,
        this.slice.columns(),
      );
    } catch (error) {
      throw this.#named(error);
    }
  }

  // The declaration names the columns and their values, so a refusal is a
  // problem of the evaluation's file. Any other error stays as it is.
  #named(error: unknown): unknown {
    let problem: string;
    if (error instanceof TestCollectionError)
      problem = error.problems.join('; ');
    else if (error instanceof RefusedCollectionError) problem = error.message;
    else return error;
    return new DeclarationError(
      this.#loaded.file,
      [
        `the slice ${this.slice.name} of the evaluation ${this.#loaded.name}, on the split ${this.#split}: ${problem}`,
      ],
      { cause: error },
    );
  }
}

export function declaredSlices(
  loaded: LoadedEvaluation,
  split: string,
): DeclaredSlice[] {
  return (loaded.evaluation.slices ?? []).map(
    (slice) => new DeclaredSlice(slice, loaded, split),
  );
}

// Those of the evaluations that share a judge, one of each declaration. Two
// evaluations can give one name to two slices, so each then names its
// evaluation too.
export function judgedSlices({
  evaluations,
  split,
}: CollectionJudge): DeclaredSlice[] {
  const byDeclaration = new Map<
    string,
    { readonly slice: PairSlice; readonly loaded: LoadedEvaluation }
  >();
  for (const loaded of evaluations)
    for (const slice of loaded.evaluation.slices ?? [])
      byDeclaration.getOrInsert(JSON.stringify(slice), { slice, loaded });
  const slices = [...byDeclaration.values()];
  return slices.map(({ slice, loaded }) => {
    const same = slices.filter((each) => each.slice.name === slice.name);
    return new DeclaredSlice(
      slice,
      loaded,
      split,
      same.length === 1 ? slice.name : `${slice.name} of ${loaded.name}`,
    );
  });
}

// The files of a slice's scores, as those of the whole. With no query to score
// each holds the run's name alone, which TrecRes reads as a run with no value:
// the stage declares its files before it reads a row.
export async function writeSliceScores(
  scores: SliceScores,
  runs: readonly string[],
  files: RunScoreFiles,
): Promise<void> {
  if (scores.kind === 'scored') {
    // One event names the folder of them all.
    await scores.runs.write(files, () => undefined);
    return;
  }
  for (const run of runs)
    for (const path of [files.scores(run), files.coverage(run)])
      await writeScores(path, { run, scores: new Map() });
}
