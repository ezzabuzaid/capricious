import { writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import plur from 'plur';

import {
  type HumanAgreement,
  JudgeCheck,
  RoutedJudge,
  humanAgreement,
  makeDurableFolder,
  mistakes,
} from '@capricious/assessor';
import {
  DeclarationError,
  type LoadCollection,
  loadForJudge,
} from '@capricious/declarations';
import type {
  LoadedCheck,
  LoadedCheckPart,
  LoadedMark,
} from '@capricious/declarations/loaders';

import type { Emit, StagesEvent } from './events.ts';
import { readJudgments } from './files.ts';
import { qrelsPool, uncheckedPairs } from './judge-stage.ts';
import { CollectionJudgePaths, checkFile } from './paths.ts';

export type DecidedMark = LoadedMark & {
  readonly wrong: number;
  readonly passes: boolean;
};

export type DecidedPart = {
  readonly collection: string;
  readonly split: string;
  // None for a part that decides nothing.
  readonly marks: readonly DecidedMark[];
  readonly agreement: HumanAgreement;
};

// Undecided while a pair that people graded has no grade of the judge: an
// answer that is missing is neither right nor wrong.
export type CheckResult =
  | {
      readonly kind: 'decided';
      readonly passes: boolean;
      readonly parts: readonly DecidedPart[];
    }
  | {
      readonly kind: 'undecided';
      readonly checked: number;
      readonly pairs: number;
    };

export async function check(
  loaded: LoadedCheck,
  outDir: string,
  loadCollection: LoadCollection,
  emit: Emit<StagesEvent>,
): Promise<void> {
  const result = await decide(loaded, outDir, loadCollection);
  const path = checkFile(outDir, loaded);
  await makeDurableFolder(dirname(path));
  await writeFile(path, `${JSON.stringify(result, null, 2)}\n`);
  emit({ type: 'checked', check: loaded.name, result, path });
}

// Read from the judge's checks on disk: nothing is sent, so a new mark decides
// on the answers that are paid already.
export async function decide(
  loaded: LoadedCheck,
  outDir: string,
  loadCollection: LoadCollection,
): Promise<CheckResult> {
  await refuseMisfit(loaded, loadCollection);
  const { judge, parts } = loaded;
  const judgeCheck = new JudgeCheck(new RoutedJudge(loaded.check.judge));
  const { grades } = loaded.check.judge.prompt;
  const decided: DecidedPart[] = [];
  let pairs = 0;
  let toCheck = 0;
  for (const { collection, split, graded, pass } of parts) {
    const paths = CollectionJudgePaths.from(outDir, {
      collection,
      split,
      judge,
    });
    const judged = await loadForJudge(
      collection,
      graded,
      split,
      loadCollection,
    );
    const { judgments } = await readJudgments(paths.judgeChecks);
    const { pool, prompts } = await uncheckedPairs(
      judgeCheck,
      judged,
      judgments,
    );
    pairs += pool.judged;
    toCheck += prompts.length;
    const checked = await judgeCheck.checkedPairs(judged, judgments);
    const [first, ...rest] = checked;
    if (first === undefined) continue;
    decided.push({
      collection: collection.name,
      split,
      marks:
        pass === undefined
          ? []
          : pass.marks.map((mark) => {
              const found = mistakes(checked, pass.relevanceLevel);
              const { wrong } = found[mark.mistake];
              return { ...mark, wrong, passes: wrong <= mark.atMost };
            }),
      agreement: humanAgreement([first, ...rest], judged.scale, grades),
    });
  }
  if (toCheck > 0)
    return { kind: 'undecided', checked: pairs - toCheck, pairs };
  return {
    kind: 'decided',
    passes: decided.every(({ marks }) => marks.every(({ passes }) => passes)),
    parts: decided,
  };
}

const knownGrades = { falsePositives: 0, falseNegatives: 1 } as const;

// A mark is stated for the pairs that the split holds, so another number of
// them is refused, and a judge-check refuses it before it sends one.
export async function refuseMisfit(
  { file, parts }: LoadedCheck,
  loadCollection: LoadCollection,
): Promise<void> {
  const problems: string[] = [];
  for (const [at, part] of parts.entries())
    problems.push(
      ...(await misfits(part, loadCollection)).map(
        (problem) => `parts.${at}.${problem}`,
      ),
    );
  if (problems.length > 0) throw new DeclarationError(file, problems);
}

async function misfits(
  { collection, split, graded, pass }: LoadedCheckPart,
  loadCollection: LoadCollection,
): Promise<string[]> {
  const known = [
    ...qrelsPool(
      (await loadCollection(graded, split)).collection,
    ).qrels.values(),
  ].flatMap((documents) => [...documents.values()]);
  const on = `${collection.name}@${split}`;
  if (known.length === 0)
    return [`split: ${on} holds no graded pair to check a judge on`];
  return (pass?.marks ?? []).flatMap(({ mistake, of }) => {
    const grade = knownGrades[mistake];
    const held = known.filter((each) => each === grade).length;
    return held === of
      ? []
      : [
          `pass.${mistake}.of: is ${of}, and ${on} holds ${held} ${plur('pair', held)} that people graded ${grade}`,
        ];
  });
}
