// The system module of a run on workers (ADR 0004): each worker of
// OnWorkers calls declaredSystem to find the system that the evaluation
// declares under the key, from the declarations as the main thread found
// them (system-module.ts). Its loader imports a declared file by an
// expression, which the lock cannot follow, so no module of a stage's code
// imports it; the run stage lists the declared files and OnWorkers.modules.
import type { QueryType } from '@zukhruf/retrieval';

import { loadEachCollectionOnce, systemTopics } from '@capricious/declarations';
import { DeclarationLoader } from '@capricious/declarations/loaders';
import type { SystemFactory, WorkerSystem } from '@capricious/run';

import type { DeclaredSystem } from './system-module.ts';

export async function declaredSystem({
  srcDir,
  evaluation: name,
  split,
  system: key,
}: DeclaredSystem): Promise<WorkerSystem<QueryType>> {
  const { evaluation } = await new DeclarationLoader({ srcDir }).load(
    'evaluation',
    name,
  );
  const system = evaluation.systems[key];
  if (system === undefined)
    throw new Error(`evaluation ${name} declares no system ${key}`);
  const { topics, snapshot } = await systemTopics(
    evaluation.collection,
    split,
    loadEachCollectionOnce(),
  );
  return {
    topics,
    build: (scope, signal) => system(topics, scope, snapshot, signal),
  };
}
declaredSystem satisfies SystemFactory<DeclaredSystem>;
