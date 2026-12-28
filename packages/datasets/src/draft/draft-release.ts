import type { SQLiteReading, View } from '@eltjs/elt-sqlite';

import type {
  DeclaredFeatures,
  FeatureValues,
} from '../declaration/features.ts';
import type { GroupRoles } from '../declaration/group-roles.ts';
import type { Split } from '../declaration/split.ts';
import type { DeclaredSubset } from '../declaration/subset.ts';
import type { FrozenSubset } from '../release/frozen-subset.ts';
import type { PublishedQuery } from '../release/published-query.ts';
import type { ReleaseLock } from '../release/release-lock.ts';
import {
  type AnswerRow,
  type DocumentRow,
  GoldRows,
  type GroupRow,
  type LeftOutRow,
} from '../warehouse/gold-rows.ts';
import { type DraftCorpus, readCorpora } from './draft-corpus.ts';
import { nameRelease } from './release-name.ts';
import { type Assignment, assignSides } from './side-assignment.ts';
import { type ReleaseNames, releaseFilter } from './split-releases.ts';

type DraftQuery = {
  readonly id: string;
  readonly text: string;
  readonly at: string;
  readonly release: string;
  readonly features: FeatureValues;
  // None and several are for the checks to find.
  readonly groups: readonly Assignment[];
};

type QueryById = readonly [id: string, query: PublishedQuery];

export type DraftSubset = {
  readonly name: string;
  readonly corpus: DraftCorpus;
  readonly features: DeclaredFeatures;
  readonly queries: {
    readonly table: string;
    readonly kept: readonly DraftQuery[];
    readonly leftOut: readonly LeftOutRow[];
  };
  readonly answers:
    { readonly table: string; readonly rows: readonly AnswerRow[] } | undefined;
  readonly splits: readonly {
    readonly name: string;
    readonly queries: readonly QueryById[];
  }[];
};

export type DraftRelease = {
  readonly name: string;
  readonly previous: ReleaseLock['previous'];
  readonly asOf: string;
  readonly fingerprints: Readonly<Record<string, string>>;
  readonly roles: string;
  readonly funnel: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly groups: {
    readonly table: string;
    readonly rows: readonly GroupRow[];
  };
  readonly subsets: readonly DraftSubset[];
};

// Subsets can share a View, and what one of them publishes is not left out.
function countLeftOut(subsets: readonly DraftSubset[]): Record<string, number> {
  const taken = new Set(
    subsets.flatMap(({ splits }) =>
      splits.flatMap(({ queries }) => queries.map(([id]) => id)),
    ),
  );
  const reasons = new Map(
    subsets.flatMap(({ queries }) => [
      ...queries.kept
        .filter(({ id }) => !taken.has(id))
        .map(({ id }) => [id, 'no_split'] as const),
      ...queries.leftOut.map(({ _id, reason }) => [_id, reason] as const),
    ]),
  );
  return Object.fromEntries(
    [...Map.groupBy(reasons.values(), (reason) => reason)]
      .map(([reason, { length }]) => [reason, length] as const)
      .sort(([one], [other]) => (one < other ? -1 : 1)),
  );
}

function takeQueries(
  split: Split,
  kept: readonly DraftQuery[],
  names: ReleaseNames,
): QueryById[] {
  const takes = releaseFilter(split, names);
  return kept
    .filter(({ release }) => takes(release))
    .flatMap(({ id, text, at, release, features, groups }) =>
      groups
        .filter(({ role }) => role === split.role)
        .map(
          ({ group, role }) =>
            [id, { text, at, release, role, group, features }] as const,
        ),
    );
}

function draftSubset(
  gold: GoldRows,
  subset: DeclaredSubset,
  {
    names,
    corpus,
    frozen,
    assignments,
  }: {
    readonly names: ReleaseNames;
    readonly corpus: DraftCorpus;
    readonly frozen: FrozenSubset;
    readonly assignments: ReadonlyMap<string, readonly Assignment[]>;
  },
): DraftSubset {
  const rows = gold.queries(subset);
  const isNew = ({ _id }: { readonly _id: string }) => !frozen.queries.has(_id);
  const kept = [
    ...[...frozen.queries].map(([id, { text, at, release, features }]) => ({
      id,
      text,
      at,
      release,
      features,
    })),
    ...rows.kept.filter(isNew).map(({ _id, text, at, features }) => ({
      id: _id,
      text,
      at,
      release: names.draft,
      features,
    })),
  ].map((query) => ({ ...query, groups: assignments.get(query.id) ?? [] }));
  return {
    name: subset.name,
    corpus,
    features: subset.features,
    queries: {
      table: subset.queries.name,
      kept,
      leftOut: rows.leftOut.filter(isNew),
    },
    answers: subset.qrels && {
      table: subset.qrels.name,
      rows: [
        ...frozen.answers,
        ...gold
          .answers(subset.qrels)
          .filter((row) => !frozen.queries.has(row['query-id'])),
      ],
    },
    splits: subset.splits.map((split) => ({
      name: split.name,
      queries: takeQueries(split, kept, names),
    })),
  };
}

export function assembleRelease(
  { sql, position, at }: SQLiteReading,
  {
    dataset,
    fingerprints,
    roles,
    subsets,
    frozenDocuments,
    locks,
  }: {
    readonly dataset: string;
    readonly fingerprints: Readonly<Record<string, string>>;
    readonly roles: GroupRoles;
    readonly subsets: ReadonlyMap<DeclaredSubset, FrozenSubset>;
    readonly frozenDocuments: ReadonlyMap<View, readonly DocumentRow[]>;
    // One for each frozen release, the oldest first.
    readonly locks: readonly ReleaseLock[];
  },
): DraftRelease {
  const date = at.toZonedDateTimeISO('UTC').toPlainDate().toString();
  const frozenNames = locks.map(({ release }) => release);
  const names = { draft: nameRelease(date, frozenNames), frozen: frozenNames };
  const gold = new GoldRows(dataset, sql);
  const groups = gold.groups(roles.groups);
  const assignments = assignSides(roles, groups, subsets.values());
  const corpora = readCorpora(gold, subsets.keys(), frozenDocuments);
  const drafts = [...subsets].map(([subset, frozen]) => {
    const corpus = corpora.get(subset.corpus.view);
    if (corpus === undefined)
      throw new Error(`The subset ${subset.name} has no corpus.`);
    return draftSubset(gold, subset, { names, corpus, frozen, assignments });
  });
  return {
    name: names.draft,
    previous: locks.at(-1)?.digest ?? null,
    asOf: position,
    fingerprints,
    roles: roles.rule,
    funnel: Object.fromEntries(
      [...Map.groupBy(drafts, ({ queries }) => queries.table)].map(
        ([table, ofView]) => [table, countLeftOut(ofView)],
      ),
    ),
    groups: { table: roles.groups.name, rows: groups },
    subsets: drafts,
  };
}
