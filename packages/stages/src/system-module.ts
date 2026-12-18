// The bin's system module for OnWorkers (ADR 0004), declared-system.ts, by
// its URL. The run stage and the smoke run build it without importing that
// module: its loader imports a declared file by an expression, which would
// make the code of every run stage untracked (#8241).
import { extname } from 'node:path';

import type { SystemModule } from '@capricious/run';

// The system that a worker builds: the one that the evaluation declares
// under the key, loaded from the srcDir as the main thread loaded it, on the
// split of the evaluation's collection that the run answers.
export type DeclaredSystem = {
  readonly srcDir: string;
  readonly evaluation: string;
  readonly split: string;
  readonly system: string;
};

// The module beside this one: .ts from the sources, .js from dist.
const declaredSystem = new URL(
  `./declared-system${extname(import.meta.filename)}`,
  import.meta.url,
);

export function declaredSystemModule(data: DeclaredSystem): SystemModule {
  // The name of declared-system.ts's SystemFactory export.
  return { url: declaredSystem, factory: 'declaredSystem', data };
}
