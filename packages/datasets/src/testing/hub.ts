import { hash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { DirFileSystem, walkDir } from '@zukhruf/fs';
import z from 'zod';

const repository = z.object({
  id: z.string(),
  private: z.boolean(),
  sha: z.string(),
});

/**
 * Dataset repositories in a folder: `<repo>/<sha>` has the files of a commit,
 * and `<repo>/repository.json` names the newest one.
 */
export class Hub {
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  /** As `hf repos create`, whose first commit has .gitattributes alone. */
  async create(
    repo: string,
    { private: hidden }: { private: boolean },
  ): Promise<void> {
    await this.#write(
      repo,
      { id: repo, private: hidden },
      new Map([['.gitattributes', '']]),
      '',
    );
  }

  /** The repository has another name, and the old one leads to it. */
  async rename(repo: string, id: string): Promise<void> {
    await this.#save(repo, { ...(await this.info(repo)), id });
  }

  async info(repo: string) {
    const path = join(this.#root, repo, 'repository.json');
    return repository.parse(JSON.parse(await readFile(path, 'utf8')));
  }

  /** Each file of the commit in base64, by path. */
  async files(repo: string, sha: string): Promise<Map<string, string>> {
    return await readFiles(join(this.#root, repo, sha));
  }

  /** A commit on the newest one. The same files again make no commit. */
  async commit(
    repo: string,
    change: (files: Map<string, string>) => unknown,
  ): Promise<string> {
    const { sha, ...settings } = await this.info(repo);
    const files = await this.files(repo, sha);
    const before = new Map(files);
    change(files);
    if (isDeepStrictEqual(files, before)) return sha;
    return await this.#write(repo, settings, files, sha);
  }

  async #write(
    repo: string,
    settings: { id: string; private: boolean },
    files: ReadonlyMap<string, string>,
    parent: string,
  ): Promise<string> {
    const sha = hash('sha1', JSON.stringify([parent, ...files]));
    await writeFiles(join(this.#root, repo, sha), files);
    await this.#save(repo, { ...settings, sha });
    return sha;
  }

  async #save(
    repo: string,
    content: z.infer<typeof repository>,
  ): Promise<void> {
    await writeFile(
      join(this.#root, repo, 'repository.json'),
      JSON.stringify(content),
    );
  }
}

/** Each file below the folder in base64, by path. */
export async function readFiles(folder: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for await (const [path, { isDirectory }] of walkDir(
    new DirFileSystem(folder),
    '.',
  ))
    if (!isDirectory)
      files.set(path, await readFile(join(folder, path), 'base64'));
  return files;
}

export async function writeFiles(
  folder: string,
  files: ReadonlyMap<string, string>,
): Promise<void> {
  await mkdir(folder, { recursive: true });
  for (const [path, content] of files) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), content, 'base64');
  }
}
