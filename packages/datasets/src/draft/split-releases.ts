import { InvalidDeclaration } from '../declaration/invalid-declaration.ts';
import type { Split } from '../declaration/split.ts';

export type ReleaseNames = {
  readonly draft: string;
  readonly frozen: readonly string[];
};

export function releaseFilter(
  { name, releases }: Split,
  { draft, frozen }: ReleaseNames,
): (release: string) => boolean {
  if (releases === 'all') return () => true;
  if (releases === 'newest') return (release) => release === draft;
  if (releases === 'closed') return (release) => release !== draft;
  const known = [...frozen, draft];
  const unknown = releases.filter((release) => !known.includes(release));
  if (unknown.length > 0)
    throw new InvalidDeclaration(
      `Split ${name} names ${unknown.join(', ')}, and the dataset has only ${known.join(', ')}.`,
    );
  return (release) => releases.includes(release);
}
