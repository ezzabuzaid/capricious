import { Command, ExitError } from '@zukhruf/process';
import z from 'zod';

const datasetInfo = z.object({
  id: z.string(),
  sha: z.string(),
  private: z.boolean(),
  siblings: z.array(z.object({ rfilename: z.string() })),
});

/** A dataset repository at its newest commit. */
export type HfDatasetInfo = {
  /** The name that the repository has now: hf follows the redirect of an old one. */
  readonly id: string;
  readonly sha: string;
  readonly private: boolean;
  readonly files: ReadonlySet<string>;
};

export async function hfDatasetInfo(
  repo: string,
  signal: AbortSignal,
): Promise<HfDatasetInfo> {
  const info = await new Command(
    'hf',
    ['datasets', 'info', repo, '--format', 'json'],
    { env: process.env, clock: globalThis },
  ).run({ signal });
  if (info.exitCode !== 0) throw new ExitError('hf datasets info', info);
  const {
    id,
    sha,
    private: hidden,
    siblings,
  } = datasetInfo.parse(JSON.parse(info.stdout));
  return {
    id,
    sha,
    private: hidden,
    files: new Set(siblings.map(({ rfilename }) => rfilename)),
  };
}
