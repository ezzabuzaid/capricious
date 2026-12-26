import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { basename, join, matchesGlob } from 'node:path';
import { parseArgs } from 'node:util';

import { isErrno } from '@zukhruf/fs';
import z from 'zod';

import { Hub, readFiles, writeFiles } from './hub.ts';

const text = z.string();

/** What goes wrong in a run, from the variable HF_FAULT. */
export type HfFault =
  | 'upload fails'
  | 'upload hangs'
  | 'upload stores another README.md'
  | 'server is away after the upload'
  | 'download hangs'
  | 'the draft changes before the upload reads it'
  | 'another run writes the record';

/**
 * The stand-in of hf for the repositories of a Hub in the folder `root`, as hf
 * 2.7.0 answers (probed 2026-12-27). An option that it does not know is an
 * error, as it is for hf.
 */
export async function hf(root: string, args: readonly string[]): Promise<void> {
  const { HF_FAULT: fault, HF_TOKEN: token } = process.env;
  const hub = new Hub(join(root, 'repositories'));
  const calls = join(root, 'calls.jsonl');
  const earlier = await readFile(calls, 'utf8');
  await appendFile(
    calls,
    `${JSON.stringify({ pid: process.pid, args, token })}\n`,
  );
  const {
    positionals: [command, ...names],
    values,
  } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      format: { type: 'string' },
      'repo-type': { type: 'string' },
      revision: { type: 'string' },
      include: { type: 'string', multiple: true, default: [] },
      delete: { type: 'string', multiple: true, default: [] },
      'commit-message': { type: 'string' },
    },
  });

  if (command === 'datasets') {
    const repo = text.parse(names[1]);
    if (
      fault === 'server is away after the upload' &&
      earlier.includes('["upload"')
    ) {
      fail('Error: the server is away');
      return;
    }
    try {
      const info = await hub.info(repo);
      const files = await hub.files(repo, info.sha);
      console.log(
        JSON.stringify({
          ...info,
          siblings: [...files.keys()].map((rfilename) => ({ rfilename })),
        }),
      );
    } catch (error) {
      if (!isErrno(error, 'ENOENT')) throw error;
      fail(`Error: Dataset '${repo}' not found.`);
    }
    return;
  }

  const repo = text.parse(names[0]);
  if (values['repo-type'] !== 'dataset') {
    fail(`Error: Model '${repo}' not found.`);
  } else if (command === 'download') {
    if (fault === 'download hangs') {
      hang();
      return;
    }
    const revision = text.parse(values.revision);
    const found = new Map(
      [...(await hub.files(repo, revision))].filter(([path]) =>
        values.include.some((glob) => matchesGlob(path, glob)),
      ),
    );
    if (found.size === 0)
      console.log(
        `No files matched allow_patterns=${JSON.stringify(values.include)}`,
      );
    const snapshot = join(root, 'cache', repo, revision);
    await writeFiles(snapshot, found);
    console.log(snapshot);
  } else if (fault === 'upload fails') fail('Error: the server refused it');
  else if (fault === 'upload hangs') hang();
  else {
    const folder = text.parse(names[1]);
    const release = text.parse(values['commit-message']);
    // The name of the dataset, in the projects of the tests.
    const name = basename(repo);
    if (fault === 'the draft changes before the upload reads it') {
      await appendFile(join('output', name, 'README.md'), 'changed');
      await writeFile(join('output', name, 'late.txt'), '');
    }
    const uploaded = await readFiles(folder);
    if (fault === 'upload stores another README.md')
      uploaded.set('README.md', btoa('another'));
    const sha = await hub.commit(repo, (files) => {
      for (const path of [...files.keys()])
        if (
          path !== '.gitattributes' &&
          values.delete.some((glob) => matchesGlob(path, glob))
        )
          files.delete(path);
      for (const [path, content] of uploaded) files.set(path, content);
    });
    if (fault === 'another run writes the record')
      await writeFile(
        join('releases', name, `${release}.json`),
        'of another run',
      );
    console.log(`https://huggingface.co/datasets/${repo}/commit/${sha}`);
  }
}

function hang(): void {
  setInterval(() => {}, 1000);
}

function fail(message: string): void {
  console.error(message);
  process.exitCode = 1;
}
