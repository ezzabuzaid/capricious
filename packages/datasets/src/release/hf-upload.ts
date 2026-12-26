import { Command, ExitError } from '@zukhruf/process';

/** A server that speaks the API of Hugging Face, and is not Hugging Face. */
export type HfServer = {
  readonly endpoint: string;
  readonly token: string;
};

/**
 * Uploads the files of the folder to the repo on the server, and gives the URL
 * of the commit. With replace, the repo then holds no other file. hf refuses it
 * for a repo with no commit.
 */
export async function hfUpload(
  { endpoint, token }: HfServer,
  {
    repo,
    folder,
    message,
    replace,
  }: { repo: string; folder: string; message: string; replace: boolean },
  signal: AbortSignal,
): Promise<string> {
  const { hostname } = new URL(endpoint);
  const upload = await new Command(
    'hf',
    [
      'upload',
      repo,
      folder,
      '.',
      '--repo-type',
      'dataset',
      ...(replace ? ['--delete', '*'] : []),
      '--commit-message',
      message,
      '--format',
      'quiet',
    ],
    {
      env: {
        ...process.env,
        HF_ENDPOINT: endpoint,
        HF_TOKEN: token,
        // With 1, hf ignores HF_ENDPOINT.
        HUGGINGFACE_CO_STAGING: '0',
        // The server has no Xet, which hf takes for a file over 10 MiB.
        HF_HUB_DISABLE_XET: '1',
        HF_HUB_OFFLINE: '0',
        HF_HUB_DISABLE_IMPLICIT_TOKEN: '0',
        // A proxy of the shell would get the files. hf reads both names.
        NO_PROXY: hostname,
        no_proxy: hostname,
      },
      clock: globalThis,
    },
  ).run({ signal });
  if (upload.exitCode !== 0) throw new ExitError('hf upload', upload);
  return upload.stdout.trim();
}
