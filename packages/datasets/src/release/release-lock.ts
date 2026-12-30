import { hash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

import z from 'zod';

import { type Features, featureType } from '../declaration/features.ts';
import { InvalidReleaseLock } from './invalid-release-lock.ts';

export type ReleaseLockContent = {
  release: string;
  previous: string | null;
  asOf: string;
  fingerprints: Readonly<Record<string, string>>;
  roles: string;
  card: string;
  tables: Readonly<Record<string, { rows: number; sha256: string }>>;
  subsets: Readonly<
    Record<
      string,
      { features: Features; documentFeatures: Features; answers: boolean }
    >
  >;
  splits: Readonly<Record<string, Readonly<Record<string, number>>>>;
  funnel: Readonly<Record<string, Readonly<Record<string, number>>>>;
  checks: readonly {
    name: string;
    severity: 'warn' | 'error';
    failing: number;
  }[];
};

const count = z.number().int().nonnegative();

export const lockFile = z.strictObject({
  release: z.string(),
  previous: z.string().nullable(),
  asOf: z.string(),
  fingerprints: z.record(z.string(), z.string()),
  roles: z.string(),
  card: z.string(),
  tables: z.record(
    z.string(),
    z.strictObject({ rows: count, sha256: z.string() }),
  ),
  subsets: z.record(
    z.string(),
    z.strictObject({
      features: z.record(z.string(), featureType),
      documentFeatures: z.record(z.string(), featureType),
      answers: z.boolean(),
    }),
  ),
  splits: z.record(z.string(), z.record(z.string(), count)),
  funnel: z.record(z.string(), z.record(z.string(), count)),
  checks: z.array(
    z.strictObject({
      name: z.string(),
      severity: z.enum(['warn', 'error']),
      failing: count,
    }),
  ),
  digest: z.string(),
});

function compareKeys([a]: [string, unknown], [b]: [string, unknown]) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// Keys are sorted at every depth so the digest depends on content, not on insertion order.
function canonicalJson(value: unknown) {
  return JSON.stringify(value, (_key, nested: unknown) => {
    if (nested === null || typeof nested !== 'object' || Array.isArray(nested))
      return nested;
    return Object.fromEntries(Object.entries(nested).sort(compareKeys));
  });
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

export class ReleaseLock {
  readonly release: ReleaseLockContent['release'];
  // The digest of the newest frozen release, null when the dataset has none.
  readonly previous: ReleaseLockContent['previous'];
  // The bronze as-of point the build read.
  readonly asOf: ReleaseLockContent['asOf'];
  // View → the fingerprint that elt gives it, which covers all that it reads.
  readonly fingerprints: ReleaseLockContent['fingerprints'];
  // The text of GroupRoles.rule, which no view holds.
  readonly roles: ReleaseLockContent['roles'];
  // The sha256 of README.md.
  readonly card: ReleaseLockContent['card'];
  readonly tables: ReleaseLockContent['tables'];
  // What the build declared of each subset, also of one with no query.
  readonly subsets: ReleaseLockContent['subsets'];
  // Subset → split → number of queries.
  readonly splits: ReleaseLockContent['splits'];
  // Table → reason → rows not kept.
  readonly funnel: ReleaseLockContent['funnel'];
  readonly checks: ReleaseLockContent['checks'];
  readonly digest: string;

  constructor(content: ReleaseLockContent) {
    const {
      release,
      previous,
      asOf,
      fingerprints,
      roles,
      card,
      tables,
      subsets,
      splits,
      funnel,
      checks,
    } = deepFreeze(structuredClone(content));
    this.release = release;
    this.previous = previous;
    this.asOf = asOf;
    this.fingerprints = fingerprints;
    this.roles = roles;
    this.card = card;
    this.tables = tables;
    this.subsets = subsets;
    this.splits = splits;
    this.funnel = funnel;
    this.checks = checks;
    this.digest = hash(
      'sha256',
      canonicalJson({
        release,
        previous,
        asOf,
        fingerprints,
        roles,
        card,
        tables,
        subsets,
        splits,
        funnel,
        checks,
      }),
    );
    Object.freeze(this);
  }

  toJSON() {
    return {
      release: this.release,
      previous: this.previous,
      asOf: this.asOf,
      fingerprints: this.fingerprints,
      roles: this.roles,
      card: this.card,
      tables: this.tables,
      subsets: this.subsets,
      splits: this.splits,
      funnel: this.funnel,
      checks: this.checks,
      digest: this.digest,
    };
  }

  async write(path: string) {
    await writeFile(path, `${JSON.stringify(this, null, 2)}\n`);
  }
}

/** The lock in the JSON of the file at `path`, whose content hashes to its digest. */
export function parseReleaseLock(path: string, json: unknown): ReleaseLock {
  const { digest, ...content } = lockFile.parse(json);
  const lock = new ReleaseLock(content);
  if (lock.digest !== digest)
    throw new InvalidReleaseLock(path, {
      kind: 'other digest',
      stored: digest,
      actual: lock.digest,
    });
  return lock;
}
