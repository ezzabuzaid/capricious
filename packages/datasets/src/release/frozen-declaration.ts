import { InvalidDeclaration } from '../declaration/invalid-declaration.ts';
import type { Subset } from '../declaration/subset.ts';
import type { ReleaseLock } from './release-lock.ts';

type FrozenDeclaration = ReleaseLock['subsets'][string];

function findChanges(
  name: string,
  frozen: FrozenDeclaration,
  declared: Subset | undefined,
): string[] {
  if (declared === undefined)
    return [
      `it has the subset ${name}, which is not declared any more. A frozen subset stays declared under its name; another shape is another dataset with its own repo.`,
    ];
  const changes: string[] = [];
  if (frozen.answers !== (declared.qrels !== undefined))
    changes.push(
      frozen.answers
        ? `its subset ${name} is frozen with answers, and the declaration has no qrels.`
        : `its subset ${name} is frozen without answers, and the declaration has qrels.`,
    );
  const types = new Map(Object.entries(declared.features));
  for (const [feature, type] of Object.entries(frozen.features)) {
    const now = types.get(feature);
    if (now !== undefined && now !== type)
      changes.push(
        `its subset ${name} has the feature ${feature} as ${type}, and the declaration has it as ${now}.`,
      );
  }
  return changes;
}

/**
 * Refuses a declaration that the frozen releases rule out. A new subset, a new
 * feature and a feature that is no longer declared are allowed.
 */
export function checkFrozenDeclarations(
  dataset: string,
  subsets: readonly Subset[],
  locks: readonly ReleaseLock[],
): void {
  const declared = new Map(subsets.map((subset) => [subset.name, subset]));
  for (const { release, subsets: frozen } of locks) {
    const changes = Object.entries(frozen).flatMap(([name, declaration]) =>
      findChanges(name, declaration, declared.get(name)),
    );
    if (changes.length > 0)
      throw new InvalidDeclaration(
        [
          `Dataset ${dataset} does not agree with its frozen release ${release}:`,
          ...changes.map((change) => `  - ${change}`),
        ].join('\n'),
      );
  }
}
