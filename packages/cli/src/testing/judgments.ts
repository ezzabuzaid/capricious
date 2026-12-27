import { basename, join } from 'node:path';

import { DirFileSystem } from '@zukhruf/fs';

import {
  type Graded,
  type JudgeModel,
  JudgmentsFile,
  UmbrelaJudge,
} from '@capricious/assessor';
import { JsonQrelsLayout } from '@capricious/collections';
import {
  CollectionLoader,
  NoGrades,
} from '@capricious/declarations/collection';

// Writes at file the grades that a judge gave, by query and document, each
// with the request that UmbrelaJudge sends the model "none" for its pair from
// the root's data, at a fixed sampling with the given settings: with none,
// the request that the declared judge sends now.
export async function writeJudgments(
  root: string,
  file: string,
  grades: Readonly<Record<string, Readonly<Record<string, number>>>>,
  settings: JudgeModel['settings'] = {},
): Promise<void> {
  // A request holds the texts of its pair and no grade of people.
  const { topics } = await new CollectionLoader(
    new DirFileSystem(join(root, 'data')),
    () => new JsonQrelsLayout(),
    new NoGrades(),
    { ignoreIdenticalIds: false, splits: ['test'] },
  ).load('test');
  const judge = new UmbrelaJudge();
  const model: JudgeModel = {
    model: 'none',
    sampling: { kind: 'fixed' },
    settings,
  };
  const qrels = new Map<string, Map<string, Graded<number>>>();
  let calls = 0;
  for (const [query, documents] of Object.entries(grades)) {
    const graded = new Map<string, Graded<number>>();
    for (const [document, grade] of Object.entries(documents))
      for (const {
        requests: [request],
      } of await judge.prompts(topics, [{ query, document }], [model])) {
        graded.set(document, { grade, request, rationale: 'By hand.' });
        calls += 1;
      }
    qrels.set(query, graded);
  }
  await new JudgmentsFile(join(root, file)).write({
    id: basename(file, '.json'),
    judge: { ...model, prompt: judge.prompt },
    qrels,
    failed: [],
    usage: { calls, inputTokens: 0, outputTokens: 0, cost: 0 },
  });
}
