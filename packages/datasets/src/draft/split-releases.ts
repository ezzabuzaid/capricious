import type { Split } from '../declaration/split.ts';
import { UnknownReleaseError } from '../invalid-declaration/unknown-release-error.ts';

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
    throw new UnknownReleaseError({ split: name, unknown, known });
  return (release) => releases.includes(release);
}
