import type { DeclaredSubset } from '../declaration/subset.ts';
import {
  type FrozenChange,
  FrozenDeclarationError,
} from '../invalid-declaration/frozen-declaration-error.ts';
import type { ReleaseLock } from './release-lock.ts';

type FrozenDeclaration = ReleaseLock['subsets'][string];

function findChanges(
  subset: string,
  frozen: FrozenDeclaration,
  declared: DeclaredSubset | undefined,
): FrozenChange[] {
  if (declared === undefined) return [{ of: 'subset', subset }];
  const changes: FrozenChange[] = [];
  if (frozen.answers !== (declared.qrels !== undefined))
    changes.push({
      of: 'answers',
      subset,
      frozen: frozen.answers ? 'with answers' : 'without answers',
    });
  for (const change of declared.features.findChanges(frozen.features))
    changes.push({ of: 'query feature', subset, ...change });
  for (const change of declared.corpus.features.findChanges(
    frozen.documentFeatures,
  ))
    changes.push({ of: 'corpus feature', subset, ...change });
  return changes;
}

/**
 * Refuses a declaration that the frozen releases rule out. A new subset, a new
 * feature and a feature that is no longer declared are allowed.
 */
export function checkFrozenDeclarations(
  dataset: string,
  subsets: readonly DeclaredSubset[],
  locks: readonly ReleaseLock[],
): void {
  const declared = new Map(subsets.map((subset) => [subset.name, subset]));
  for (const { release, subsets: frozen } of locks) {
    const changes = Object.entries(frozen).flatMap(([name, declaration]) =>
      findChanges(name, declaration, declared.get(name)),
    );
    if (changes.length > 0)
      throw new FrozenDeclarationError({ dataset, release, changes });
  }
}
