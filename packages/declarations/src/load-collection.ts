import plur from 'plur';

import type { JudgedQuery } from '@capricious/assessor';
import { Topics } from '@capricious/collections';

import type { CollectionLoader } from './collection-loader.ts';
import type { DeclaredFile } from './declared-files.ts';
import { DeclarationError } from './errors.ts';
import type {
  GradesName,
  LoadedSplit,
  LoadedTopics,
  SplitForJudge,
} from './grades.ts';
import type { Splits } from './splits.ts';

// How one command loads a split of a collection: each split parses at most
// once, however many of the command's stages read it, as snapshotKey keys it
// once. The next command parses again.
export type LoadCollection = <Q, G extends GradesName>(
  collection: CollectionLoader<Q, Splits, G>,
  split: string,
) => Promise<LoadedSplit<Q, G>>;

export function loadEachCollectionOnce(): LoadCollection {
  // A loader parses its own Q and its own grades part's split, so each value
  // is the one its key loads.
  const parsed = new Map<
    CollectionLoader<unknown>,
    Map<string, Promise<LoadedSplit<unknown, GradesName>>>
  >();
  function load<Q, G extends GradesName>(
    collection: CollectionLoader<Q, Splits, G>,
    split: string,
  ): Promise<LoadedSplit<Q, G>>;
  function load(
    collection: CollectionLoader<unknown>,
    split: string,
  ): Promise<LoadedSplit<unknown, GradesName>> {
    return parsed
      .getOrInsertComputed(collection, () => new Map())
      .getOrInsertComputed(split, () => collection.load(split));
  }
  return load;
}

// What a system gets: the topics of the split alone, so it reads no grade, of
// a graded collection too, whose TestCollection is Topics with its qrels.
export async function systemTopics<Q>(
  collection: CollectionLoader<Q>,
  split: string,
  loadCollection: LoadCollection,
): Promise<LoadedTopics<Q>> {
  const loaded = await loadCollection(collection, split);
  return {
    snapshot: loaded.snapshot,
    topics: new Topics(collection.grades.topics(loaded)),
  };
}

// What each stage that renders a judge's prompts loads, so a judgeLayout that
// lacks a text of the split is refused before any prompt is rendered, and no
// request leaves. It is refused whole, not at the first pair that needs the
// text: the pairs of a later pool would find the gap once others are paid.
export async function loadForJudge<Q extends JudgedQuery, G extends GradesName>(
  { file }: DeclaredFile,
  collection: CollectionLoader<Q, Splits, G>,
  split: string,
  loadCollection: LoadCollection,
): Promise<LoadedSplit<Q, G> & SplitForJudge<Q, G>> {
  const loaded = await loadCollection(collection, split);
  const topics = collection.grades.topics<Q>(loaded);
  const { judgeTexts } = collection;
  if (judgeTexts === undefined) return { ...loaded, judgeTopics: topics };
  const { topics: judgeTopics } = await loadCollection(judgeTexts, split);
  const lacked = await lackedTexts(topics, judgeTopics);
  if (lacked !== undefined)
    throw new DeclarationError(file, [
      `judgeLayout of the split ${split} ${lacked}`,
    ]);
  return { ...loaded, judgeTopics };
}

async function lackedTexts(
  { corpus, queries }: Topics<unknown>,
  judgeTopics: Topics<JudgedQuery>,
): Promise<string | undefined> {
  const documents: string[] = [];
  for await (const [id] of corpus)
    if (!judgeTopics.corpus.has(id)) documents.push(id);
  const asked = [...queries.keys()].filter(
    (id) => !judgeTopics.queries.has(id),
  );
  const [document] = documents;
  const [query] = asked;
  let first: string;
  if (document !== undefined) first = `document ${JSON.stringify(document)}`;
  else if (query !== undefined) first = `query ${JSON.stringify(query)}`;
  else return undefined;
  return `reads no ${first}, which layout reads; a judge layout reads every query and document of its split (${documents.length} ${plur('document', documents.length)}, ${asked.length} ${plur('query', asked.length)} missing)`;
}
