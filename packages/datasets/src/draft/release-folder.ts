import { hash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Qrels } from '@zukhruf/evals/ranking';
import { DirFileSystem } from '@zukhruf/fs';
import { DatasetCard, DatasetRepository } from '@zukhruf/hugging-face';

import { MtebLayout, TestCollection, Topics } from '@capricious/collections';

import { card } from '../release/published-copy.ts';
import { PublishedDocumentFormat } from '../release/published-document.ts';
import { PublishedQueryFormat } from '../release/published-query.ts';
import { ReleaseLock } from '../release/release-lock.ts';
import { gradeAnswers } from './draft-answers.ts';
import { loadCorpus } from './draft-corpus.ts';
import type { DraftRelease, DraftSubset } from './draft-release.ts';

function queriesPath(subset: string, split: string) {
  return `queries/${subset}/${split}.parquet`;
}

// MtebLayout puts the splits of a subset in one queries file unless the
// card names a file for each split before the first write.
async function writeCard(
  folder: string,
  subsets: readonly DraftSubset[],
  prose: string,
): Promise<void> {
  let named = DatasetCard.parse(card, `---\n{}\n---\n${prose}`);
  for (const { name, corpus, splits } of subsets) {
    named = named.withSplit(`${name}-corpus`, 'corpus', corpus.path);
    for (const split of splits)
      named = named.withSplit(
        `${name}-queries`,
        split.name,
        queriesPath(name, split.name),
      );
  }
  await writeFile(join(folder, card), named.toString());
}

async function writeSubset(
  { name, corpus, features, answers, splits }: DraftSubset,
  folder: string,
): Promise<Map<string, number>> {
  const documents = loadCorpus(corpus);
  const rows = new Map([[corpus.path, documents.size]]);
  for (const split of splits) {
    const queries = new Map(split.queries);
    const topics = {
      corpus: documents,
      queries,
      ignoreIdenticalIds: false,
    };
    const layout = new MtebLayout({
      subset: name,
      split: split.name,
      queries: new PublishedQueryFormat(features),
      documents: new PublishedDocumentFormat(corpus.features),
    });
    rows.set(queriesPath(name, split.name), queries.size);
    if (answers === undefined) {
      await layout.write(new Topics(topics), folder);
      continue;
    }
    const grades = gradeAnswers(answers.rows, queries);
    await layout.write(
      new TestCollection({ ...topics, qrels: new Qrels(grades) }),
      folder,
    );
    rows.set(
      `qrels/${name}/${split.name}.parquet`,
      grades.values().reduce((sum, { size }) => sum + size, 0),
    );
  }
  return rows;
}

function dropEmptySplits(subsets: readonly DraftSubset[]): DraftSubset[] {
  return subsets
    .map((subset) => ({
      ...subset,
      splits: subset.splits.filter(({ queries }) => queries.length > 0),
    }))
    .filter(({ splits }) => splits.length > 0);
}

export async function writeRelease(
  { name, previous, asOf, fingerprints, roles, funnel, subsets }: DraftRelease,
  {
    checks,
    prose,
    folder,
  }: {
    readonly checks: ReleaseLock['checks'];
    readonly prose: string;
    readonly folder: string;
  },
): Promise<ReleaseLock> {
  const published = dropEmptySplits(subsets);
  await writeCard(folder, published, prose);
  const rows = new Map<string, number>();
  for (const subset of published)
    for (const [path, count] of await writeSubset(subset, folder))
      rows.set(path, count);

  const dataset = await new DatasetRepository(
    new DirFileSystem(folder),
  ).resolve();
  const { configsFile } = dataset.card;
  const problems = [
    ...dataset.problems.map(({ message }) => `${configsFile}: ${message}`),
    ...dataset.undeclared.map(
      (path) =>
        `${path}: no split of any config in ${configsFile} names this data file`,
    ),
  ];
  if (problems.length > 0)
    throw new Error(
      `The release ${name} is not a Hugging Face dataset: ${problems.join('; ')}`,
    );

  const tables: Record<string, { rows: number; sha256: string }> = {};
  for (const [path, count] of rows)
    tables[path] = {
      rows: count,
      sha256: hash('sha256', await readFile(join(folder, path))),
    };
  const lock = new ReleaseLock({
    release: name,
    previous,
    asOf,
    fingerprints,
    roles,
    card: hash('sha256', await readFile(join(folder, card))),
    tables,
    subsets: Object.fromEntries(
      subsets.map((subset) => [
        subset.name,
        {
          features: subset.features.types,
          documentFeatures: subset.corpus.features.types,
          answers: subset.answers !== undefined,
        },
      ]),
    ),
    splits: Object.fromEntries(
      subsets.map((subset) => [
        subset.name,
        Object.fromEntries(
          subset.splits.map((split) => [split.name, split.queries.length]),
        ),
      ]),
    ),
    funnel,
    checks,
  });
  await lock.write(join(folder, 'release.lock.json'));
  return lock;
}
