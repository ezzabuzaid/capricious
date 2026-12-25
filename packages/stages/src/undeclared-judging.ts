import { glob } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import type { LoadedDecision } from '@capricious/declarations/loaders';

import type { Declared } from './declared.ts';
import type { JudgeStage } from './judge-stage.ts';
import { CollectionJudgePaths } from './paths.ts';
import { stageNames } from './stage-names.ts';

// Paid work of a judge or judge-check stage that the root does not declare, so
// no command reads it: the lock records none of these files, and the batch is
// at the provider whatever the root declares.
export type UndeclaredJudging = {
  readonly stage: string;
  readonly left: PaidFiles;
  readonly reason: UndeclaredReason;
};

// A batch has two records when an earlier version left one too, and a journal
// once a reply came.
export type PaidFiles =
  | {
      readonly kind: 'batch';
      readonly records: readonly [string, ...string[]];
      readonly journal?: string;
    }
  | { readonly kind: 'journal'; readonly journal: string };

// A decision that holds a split out.
export type HoldingDecision = Pick<LoadedDecision, 'name' | 'file'>;

export type UndeclaredReason =
  | {
      readonly kind: 'held-out';
      readonly decisions: readonly [HoldingDecision, ...HoldingDecision[]];
    }
  // The decision confirmed the split, and its record is final.
  | { readonly kind: 'confirmed'; readonly decision: HoldingDecision }
  | { readonly kind: 'not-declared' };

type Found = {
  readonly command: JudgeStage['command'];
  readonly file: 'record' | 'journal';
  readonly collection: string;
  readonly split: string;
  readonly judge: string;
  readonly path: string;
};

// The layout's own paths with * for each name, so that they are the globs of
// the files of every stage that ever was.
const layout = CollectionJudgePaths.from('', {
  collection: { name: '*' },
  split: '*',
  judge: { name: '*' },
});

const places = [
  { command: 'judge', file: 'record', pattern: layout.formerPendingBatch },
  { command: 'judge', file: 'record', pattern: layout.pendingBatch },
  { command: 'judge', file: 'journal', pattern: layout.judgmentsJournal },
  {
    command: 'judge-check',
    file: 'record',
    pattern: layout.formerPendingCheckBatch,
  },
  { command: 'judge-check', file: 'record', pattern: layout.pendingCheckBatch },
  {
    command: 'judge-check',
    file: 'journal',
    pattern: layout.judgeChecksJournal,
  },
] as const;

// Finds the paid files of an outDir that no stage of the root owns. It starts
// from the files, as a stage that is gone leads to none.
export class UndeclaredJudgings {
  readonly #outDir: string;
  readonly #declared: Declared;
  readonly #paid: ReadonlyMap<string, JudgeStage>;

  constructor(
    outDir: string,
    declared: Declared,
    paid: ReadonlyMap<string, JudgeStage>,
  ) {
    this.#outDir = outDir;
    this.#declared = declared;
    this.#paid = paid;
  }

  // By the stage's name, as a file system gives its files in any order.
  async find(): Promise<readonly UndeclaredJudging[]> {
    const byStage = Map.groupBy(
      await Array.fromAsync(this.#files()),
      ({ command, collection, split, judge }) =>
        stageNames[command](collection, split, judge),
    );
    return [...byStage]
      .filter(([stage]) => !this.#paid.has(stage))
      .toSorted(([one], [other]) => (one < other ? -1 : 1))
      .flatMap(([stage, [first, ...rest]]) =>
        first === undefined
          ? []
          : [
              {
                stage,
                left: paidFiles([first, ...rest]),
                reason: this.#reason(first),
              },
            ],
      );
  }

  async *#files(): AsyncGenerator<Found> {
    for (const { command, file, pattern } of places) {
      const names = new RegExp(
        `^${pattern
          .split('*')
          .map((part) => RegExp.escape(part))
          .join(String.raw`([^\\/]+)`)}$`,
      );
      for await (const path of glob(pattern, { cwd: this.#outDir })) {
        const [, collection, split, judge] = names.exec(path) ?? [];
        if (
          collection === undefined ||
          split === undefined ||
          judge === undefined
        )
          throw new Error(`${path} matches ${pattern} and names no stage`);
        yield {
          command,
          file,
          collection,
          split,
          judge,
          path: join(this.#outDir, path),
        };
      }
    }
  }

  #reason({ collection, split }: Found): UndeclaredReason {
    const { evaluations, checks, heldOut, confirmed } = this.#declared;
    const collections = [
      ...evaluations
        .filter((each) => each.collection.name === collection)
        .map((each) => each.evaluation.collection),
      ...checks
        .flatMap(({ parts }) => parts)
        .filter((part) => part.collection.name === collection)
        .map((part) => part.graded),
    ];
    // One confirmation spends the data of the split, whatever the names of its
    // collection and of the split (ADR 0007).
    const spent = confirmed.all().find((each) => {
      const key = heldOut.key(
        each.decision.evaluation.evaluation.collection,
        each.split,
      );
      return collections.some((one) =>
        isDeepStrictEqual(heldOut.key(one, split), key),
      );
    });
    if (spent !== undefined)
      return { kind: 'confirmed', decision: holding(spent.decision) };
    const [first, ...rest] = new Set(
      collections.flatMap((each) => heldOut.by(each, split)),
    );
    return first === undefined
      ? { kind: 'not-declared' }
      : { kind: 'held-out', decisions: [holding(first), ...rest.map(holding)] };
  }
}

// A decision loads its whole evaluation, which no reader of a plan needs.
function holding({ name, file }: LoadedDecision): HoldingDecision {
  return { name, file };
}

function paidFiles(files: readonly [Found, ...Found[]]): PaidFiles {
  const [record, ...records] = files
    .filter(({ file }) => file === 'record')
    .map(({ path }) => path);
  if (record === undefined) return { kind: 'journal', journal: files[0].path };
  const journal = files.find(({ file }) => file === 'journal')?.path;
  return {
    kind: 'batch',
    records: [record, ...records],
    ...(journal === undefined ? {} : { journal }),
  };
}
