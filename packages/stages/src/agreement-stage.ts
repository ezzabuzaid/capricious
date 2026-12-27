import { writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { Measure } from '@zukhruf/evals/ranking';
import type { QueryType } from '@zukhruf/retrieval';

import {
  type Agreement,
  JudgeCheck,
  makeDurableFolder,
  rankingFloor,
} from '@capricious/assessor';
import {
  type LoadCollection,
  type Splits,
  loadForJudge,
} from '@capricious/declarations';
import type { CollectionLoader } from '@capricious/declarations/collection';

import { CollectionJudge } from './collection-judge.ts';
import { type SliceAgreement, judgedSlices } from './declared-slice.ts';
import type { Emit, StagesEvent } from './events.ts';
import { readJudgments, readRuns } from './files.ts';
import { qrelsPool } from './judge-stage.ts';
import { CollectionJudgePaths } from './paths.ts';

export async function agree(
  collectionJudge: CollectionJudge,
  loader: CollectionLoader<QueryType, Splits, 'HumanGrades'>,
  paths: CollectionJudgePaths,
  {
    measures,
    loadCollection,
    emit,
  }: {
    readonly measures: readonly Measure[];
    readonly loadCollection: LoadCollection;
    readonly emit: Emit<StagesEvent>;
  },
): Promise<void> {
  const { collection, split, pooledSystems, evaluations } = collectionJudge;
  const { sources, judgments } = await readJudgments(paths.judgeChecks);
  const judged = await loadForJudge(collection, loader, split, loadCollection);
  // Of the pairs that a judge check sends, so a complete check holds them all.
  const gradedPairs = qrelsPool(judged.collection).judged;
  // Before the first judge-check no check holds a grade, as when none holds
  // a current one, so the agreement has no pair.
  const check = new JudgeCheck(collectionJudge.routed);
  const agreement: Agreement =
    sources.length === 0
      ? { kind: 'no-pairs' }
      : await check.agreement(
          judged,
          judgments,
          pooledSystems.length < rankingFloor
            ? { kind: 'too-few', systems: pooledSystems }
            : {
                kind: 'ranked',
                runs: await readRuns(pooledSystems, paths),
                measures,
              },
        );
  // Durable, as this stage can be the first to make the outDir, which holds the
  // record of a judging's paid batch too.
  await makeDurableFolder(dirname(paths.agreement));
  const write = (slices?: readonly SliceAgreement[]) =>
    writeFile(
      paths.agreement,
      `${JSON.stringify({ gradedPairs, ...agreement, slices }, null, 2)}\n`,
    );
  await write();
  emit(
    sources.length === 0
      ? {
          type: 'no-judge-check',
          evaluation: evaluations[0].name,
          path: paths.agreement,
        }
      : {
          type: 'agreement',
          checks: sources.length,
          gradedPairs,
          agreement,
          path: paths.agreement,
        },
  );
  const declared = judgedSlices(collectionJudge);
  if (declared.length === 0 || agreement.kind === 'no-pairs') return;
  // After the agreement of every pair, which a slice that is refused leaves
  // written and shown.
  const pairs = await check.checkedPairs(judged, judgments);
  const slices: SliceAgreement[] = [];
  for (const slice of declared)
    slices.push(await slice.agreement(pairs, judged.scale));
  await write(slices);
  emit({ type: 'slice-agreement', slices });
}
