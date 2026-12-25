import { basename, isAbsolute, join, relative, resolve } from 'node:path';

import { z } from 'zod';

import { importDeclared, schemaProblems } from './declared-files.ts';
import { DeclarationError } from './errors.ts';

// What capricious.config.ts at the root default-exports. Each folder is
// absolute or relative to the root.
export type Config = {
  // Holds collections/, systems/, judges/, evaluations/, comparisons/,
  // decisions/ and checks/; default ./src.
  readonly srcDir?: string;
  // Holds runs/, scores/, judgments/, judge-checks/, agreements/, checks/,
  // verdicts/, reports/ and decisions/; default ./output, as Astro's outDir
  // defaults to ./dist.
  readonly outDir?: string;
};

// Every folder absolute.
export type ResolvedConfig = {
  readonly root: string;
  readonly srcDir: string;
  readonly outDir: string;
};

const configFile = 'capricious.config.ts';

const config = z.strictObject({
  srcDir: z.string().min(1).optional(),
  outDir: z.string().min(1).optional(),
});

export async function loadConfig(root: string): Promise<ResolvedConfig> {
  const file = join(root, configFile);
  const imported = await importDeclared(root, '.', basename(configFile, '.ts'));
  const parsed = config.safeParse(
    imported.kind === 'missing' ? {} : imported.declared,
  );
  if (!parsed.success)
    throw new DeclarationError(file, schemaProblems(parsed.error.issues));
  const resolved = {
    root,
    srcDir: resolve(root, parsed.data.srcDir ?? 'src'),
    outDir: resolve(root, parsed.data.outDir ?? 'output'),
  };
  // The lock records each output by its path under the root.
  const under = relative(root, resolved.outDir);
  if (under.split(/[/\\]/)[0] === '..' || isAbsolute(under))
    throw new DeclarationError(file, [
      `outDir: ${resolved.outDir} is outside the root ${root}`,
    ]);
  return resolved;
}
