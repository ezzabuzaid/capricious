import { DirFileSystem } from '@zukhruf/fs';
import { Command, ExitError, type RunOptions } from '@zukhruf/process';

// A copy of agent-backlog's apps/eval/search/src/hf-download.ts, for datasets
// only. A fix goes to every copy that docs/copied-code.md names.
export async function hfDownload(
  repo: string,
  revision: string,
  include: readonly [string, ...string[]],
  { signal }: Pick<RunOptions, 'signal'>,
): Promise<DirFileSystem> {
  const download = await new Command(
    'hf',
    [
      'download',
      repo,
      '--repo-type',
      'dataset',
      '--revision',
      revision,
      ...include.flatMap((glob) => ['--include', glob]),
      '--format',
      'quiet',
    ],
    { env: process.env, clock: globalThis },
  ).run({ signal });
  if (download.exitCode !== 0) throw new ExitError('hf download', download);
  return new DirFileSystem(download.stdout.trim());
}
