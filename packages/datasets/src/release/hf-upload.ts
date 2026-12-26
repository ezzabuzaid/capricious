import { Command, type Environment, ExitError } from '@zukhruf/process';

/**
 * Uploads the files of the folder to the repo, in the environment that names
 * the server, and gives what hf prints: the URL of the commit. A file of the
 * repo that matches a glob of `deletes` and is not in the folder is deleted. hf
 * refuses a glob for a repo with no commit.
 */
export async function hfUpload(
  {
    repo,
    folder,
    message,
    deletes,
  }: {
    repo: string;
    folder: string;
    message: string;
    deletes: readonly string[];
  },
  env: Environment,
  signal: AbortSignal,
): Promise<string> {
  const upload = await new Command(
    'hf',
    [
      'upload',
      repo,
      folder,
      '.',
      '--repo-type',
      'dataset',
      ...deletes.flatMap((glob) => ['--delete', glob]),
      '--commit-message',
      message,
      '--format',
      'quiet',
    ],
    { env, clock: globalThis },
  ).run({ signal });
  if (upload.exitCode !== 0) throw new ExitError('hf upload', upload);
  return upload.stdout.trim();
}
