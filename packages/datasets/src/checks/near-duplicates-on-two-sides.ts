import type { Role } from '../declaration/group-roles.ts';
import type { DraftRelease } from '../draft/draft-release.ts';

type QueryText = {
  readonly words: ReadonlySet<string>;
  readonly queryOn: Map<Role, string>;
};

const nearDuplicate = 0.6;

function splitWords(text: string): Set<string> {
  return new Set(
    text
      .normalize('NFC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu),
  );
}

function collectTexts({ subsets }: DraftRelease): QueryText[] {
  const texts = new Map<string, QueryText>();
  for (const { queries, splits } of subsets)
    for (const [id, { text, role }] of splits.flatMap((split) => split.queries))
      texts
        .getOrInsertComputed(text, () => ({
          words: splitWords(text),
          queryOn: new Map(),
        }))
        .queryOn.getOrInsert(role, `${id} of ${queries.table}`);
  return [...texts.values()];
}

function describePair(one: QueryText, other: QueryText): string[] {
  for (const [dev, test] of [
    [one.queryOn.get('dev'), other.queryOn.get('test')],
    [other.queryOn.get('dev'), one.queryOn.get('test')],
  ])
    if (dev !== undefined && test !== undefined)
      return [`The dev query ${dev} is near the test query ${test}.`];
  return [];
}

export function findNearDuplicates(release: DraftRelease): string[] {
  const textsWith = new Map<string, QueryText[]>();
  return collectTexts(release).flatMap((text) => {
    const shared = new Map<QueryText, number>();
    for (const word of text.words) {
      const earlier = textsWith.getOrInsertComputed(word, () => []);
      for (const other of earlier)
        shared.set(other, (shared.get(other) ?? 0) + 1);
      earlier.push(text);
    }
    const near = [...shared].flatMap(([other, count]) => {
      const union = text.words.size + other.words.size - count;
      return count / union >= nearDuplicate ? describePair(other, text) : [];
    });
    return [...describePair(text, text), ...near];
  });
}
