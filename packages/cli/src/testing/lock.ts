import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

const lock = z.object({
  stages: z.record(
    z.string(),
    z.object({
      removalPolicy: z.string(),
      definition: z.string(),
      inputs: z.record(z.string(), z.string()),
      outputs: z.record(z.string(), z.string()),
    }),
  ),
});

// The entry of each stage in the root's lock, by the stage's name.
export async function lockedStages(root: string) {
  const { stages } = lock.parse(
    JSON.parse(await readFile(join(root, 'capricious.lock.json'), 'utf8')),
  );
  return stages;
}
