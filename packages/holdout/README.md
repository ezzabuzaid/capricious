> **Design for review.** This is the API on paper of a package that does not exist yet (backlog #9422, decided by Ezz on 2026-12-19: "Yes, paper first"). There is no code, no `package.json` and no `tsconfig`. Each decision is an ADR in [docs/adr](./docs/adr) with status Proposed. Nothing here is built until Ezz rules on it.

# @capricious/holdout

A held-out set gives an honest score only the first time it informs a decision. After that it is **spent**: a second score on it measures how well you tuned to it, not how well the change works on new data. This package is a ledger of spent held-out sets. A host spends a set before it scores it; the ledger records the use in a file that git keeps, and refuses any later use, by another declaration, of a set that shares an item with a spent one. A repeat of the same use gets the first record back.

The ledger knows a set by the digests of its items, never by a name or a path, so a renamed split or a set cut from a spent one is still spent. It reads its records from every commit that git can reach, from reflogs, and from the working tree, so a deleted record, a reset or another branch does not unspend a set.

The words in these documents have one meaning each. They are listed at the end of this page under [Words for the glossary](#words-for-the-glossary), and go into the repo's [GLOSSARY.md](../../GLOSSARY.md) with the code.

## Use it

```sh
npm install @capricious/holdout
```

```ts
import { createHash } from 'node:crypto';
import { join } from 'node:path';

import {
  HeldOutSet,
  HoldoutLedger,
  HoldoutUse,
  SpentHeldOutError,
} from '@capricious/holdout';

const sha256 = (text: string) =>
  createHash('sha256').update(text).digest('hex');

const ledger = new HoldoutLedger({
  folder: join(import.meta.dirname, 'held-out-spends'),
  clock: globalThis,
});
const [first, ...rest] = testPages.map((page) => sha256(page.text));
if (first === undefined) throw new Error('the test split has no page');
const set = new HeldOutSet([first, ...rest]);
const use = new HoldoutUse('phase-1-final', sha256(rulesSource));

try {
  const spent = await ledger.spend(set, use);
  // 'recorded' the first time; 'repeated' when this use ran before.
  console.log(spent.kind, spent.record.place);
} catch (error) {
  if (!(error instanceof SpentHeldOutError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
// Score the test pages only now, after the spend.
```

The host commits the record file the spend wrote. From then on, the spend holds in every clone, branch and reflog that git keeps.

## Spend a held-out set

`ledger.spend(set, use)` is the one call before a held-out set is scored.

- **The first use of a set** writes `<folder>/<id>.spent.json` and resolves to `{ kind: 'recorded', record }`. The record holds the decision, the declaration, the set's items, the commit that `HEAD` names and the time from the clock.
- **A repeat of the same use** (the same declaration, on a set that meets the one it spent) writes nothing and resolves to `{ kind: 'repeated', record }`, the first record. A rerun after a crash, or a rerun to print the result again, is a repeat ([ADR 0003](./docs/adr/0003-a-use-is-its-declaration-and-a-repeat-of-it-returns-the-first-record.md)).
- **Another use of a set that meets a spent one** rejects with `SpentHeldOutError`, which names the first use and says to add a new held-out set. It writes nothing.

Spend the set before you score it, not after: the spend is the decision to look, as DataRobot's `unlock_holdout()` comes before any holdout score ([ADR 0005](./docs/adr/0005-a-host-spends-the-set-before-it-scores-it.md)).

## Find the spends that meet a set

`ledger.spendsMeeting(set)` resolves to every record whose items meet the set, oldest first, and writes nothing. A host calls it to say "this set is spent" before it does expensive work, such as runs that a refused spend would waste. It works outside git too: there it reads the folder only.

## What happens underneath

| Call                                    | What happens underneath                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new HeldOutSet(items)`                 | Checks each item is a SHA-256 in lowercase hex (64 digits) and folds duplicates; the sorted items are the set. A non-empty tuple type refuses an empty set at compile time. A bad item throws `TypeError`, as `new URL('x')` does for a bad input.                                                                                                                                                                                                                                                                                                                                                                                                         |
| `new HoldoutUse(decision, declaration)` | Checks the decision is a non-empty label and the declaration is a SHA-256 digest (64 lowercase hex digits). A bad input throws `TypeError`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `new HoldoutLedger({ folder, clock })`  | Keeps the two inputs. Reads nothing and starts nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `spendsMeeting(set)`                    | Runs `git rev-parse --show-toplevel` in the folder (`LC_ALL=C`). On exit 128 with "not a git repository", reads the `*.spent.json` files of the folder only. Else runs `git log --all --reflog --no-renames -z --format=%H --name-only -- ':(top,glob)**/*.spent.json'`, reads each blob with `git cat-file`, then lists the working tree's records with `git ls-files --cached --others -z -- ':(top,glob)**/*.spent.json'`. Parses each strictly; a file it cannot read rejects with `UnreadableSpendError`. One record found in several places is one record, placed at its oldest commit. Keeps the records that meet the set, oldest `spentAt` first. |
| `spend(set, use)`                       | Does what `spendsMeeting(set)` does. Picks the oldest meeting record. If it is of `use`'s declaration, resolves `repeated` with it. If it is of another declaration, rejects with `SpentHeldOutError`. If none meets, runs `git rev-parse --verify HEAD`; when the folder is outside git or `HEAD` has no commit, rejects with `NoCommitError`. Else writes the record with `createExclusive` of `@zukhruf/fs`, which refuses a file that exists; a file that exists (`EEXIST`) is the same use and set written by a run that raced this one, so the call reads it and resolves `repeated`. Else resolves `recorded`.                                      |

Git runs through `Command` of `@zukhruf/process`. The calls try the operation and catch only the failures they expect, by exit code and message: exit 128 "not a git repository", exit 128 on an unborn `HEAD`, exit 1 of `rev-parse --verify` for a path that a commit deleted, and `EEXIST`. Any other failure propagates as `ExitError` of `@zukhruf/process`.

## Errors

Each error is under `ErrorScope('@capricious/holdout')` of `@zukhruf/errors`, so an error of another copy of the package is one of this copy. There is one class for each next step a caller takes.

| Error                  | When                                                                                                                                                                                                                                                                                                                                                                  | What the caller does next                                                                                                     |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `SpentHeldOutError`    | The set meets a set that another declaration spent. It holds `first`, the oldest such record with its place, and `shared`, the number of items the two sets share. Message: `held-out set is spent: decision <decision> spent <shared> of its <size> items at <commit> (<path>) on <time>; add a new held-out set`.                                                   | Adds a new held-out set, or goes back to the declaration of the first use.                                                    |
| `NoCommitError`        | A spend in a folder outside git, or in a repository whose `HEAD` has no commit yet. A spend that git cannot keep would spend nothing.                                                                                                                                                                                                                                 | Runs `git init` or makes the first commit, then spends.                                                                       |
| `UnreadableSpendError` | A `*.spent.json` file, in the tree or in a commit, that lacks a field the ledger reads (decision, declaration, items, commit, spentAt) or holds one of the wrong shape. Fields it does not read are allowed. It names the commit and path, or the file, and keeps the parse failure as its cause. The ledger fails closed: a record it cannot read may spend the set. | Finds who edited the file by hand; only a hand edit makes one, since the format changes only with a migration of the records. |

## What the package does not do

- **It does not keep agents or people from reading the held-out data.** offers-evals keeps its pages outside the repo behind a Claude Code hook; that is an agent-tooling concern of one repo (#9422, out of scope).
- **It does not scan git history for leaked held-out content.** That is offers-evals' `history-scan`, a data-hygiene question, not a count of uses (#9422).
- **It does not blind a held-out split before a change is chosen.** That is capricious's engine (ADR 0007 point 5).
- **It does not hash declarations or items.** The host knows what its declaration and its items are; the ledger takes their digests ([ADR 0002](./docs/adr/0002-a-held-out-set-is-the-digests-of-its-items-and-two-sets-meet-on-one-shared-item.md)).
- **It does not decide what a spent set becomes.** offers-evals moves spent rows to tuning; capricious says "replace it in confirm.splits with a new held-out split". Each repo keeps its policy.
- **It does not commit.** The host commits the record, as a capricious root commits its decision record today (ADR 0007, Consequences). Until then, a record that is deleted before any commit spends nothing.
- **It does not see a deliberate copy.** A copy of the held-out data with one byte changed per item has other digests. capricious ADR 0007 names the same limit.
- **It does not order two spends that run at the same moment in one working tree.** Two different declarations that both read "no spend" and then both write leave two records; the oldest `spentAt` wins from then on, and the other declaration is refused at its next call ([ADR 0003](./docs/adr/0003-a-use-is-its-declaration-and-a-repeat-of-it-returns-the-first-record.md)).
- **It does not give a reuse budget.** Blum and Hardt's Ladder and Dwork et al.'s Thresholdout are papers with no maintained code, and do not fit a ship-or-not decision ([ADR 0001](./docs/adr/0001-the-package-is-capricious-holdout-a-ledger-of-spent-held-out-sets.md)).

## Who uses it

Today no code uses it. These are the planned moves, each after the first release ("later" in the map below).

| Consumer                                           | Before                                                                                                                                                                                                                                                               | After                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Record                     |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| ladder, `apps/rules` `final`                       | `--confirm` is checked and nothing else (`final` in `apps/rules/src/cli.ts`). A second `final` with changed rules runs and prints a new test score.                                                                                                                  | `final --confirm` builds a `HeldOutSet` of the SHA-256 of each test page and a `HoldoutUse` of the phase name and the SHA-256 of the rules it scores, and spends before it loads `test`. The second run with rules 7 and 3 changed rejects with `SpentHeldOutError`, exit 1. A rerun of the same rules prints the curve again. The flag stays: it is the deliberate act, as `unlock_holdout()` is a call of its own.                                                                                                                                                                                                                                                                                  | #9422                      |
| offers-evals, `apps/offers/src/held-out-run.ts`    | Runs promptfoo on the store's rows every time it is called; "run once" is a written step of `pass-bar.md`.                                                                                                                                                           | Spends a set of the rows' `metadata.sha256` under a `HoldoutUse` of the claim and the SHA-256 of the frozen harness, before promptfoo runs. Its hook, its outside store, `history-scan` and `spend-held-out` (spent rows become tuning) stay.                                                                                                                                                                                                                                                                                                                                                                                                                                                         | #9422                      |
| capricious, `packages/stages/src/confirm-stage.ts` | `ConfirmationLedger` finds the decision records in git and on disk, and `spentBy` builds the `SpentSplitError` that blocks the confirm stage in the plan, or fails it when the record appears later. The split is spent after the score, when the record is written. | The confirm stage spends a set of the split's query digests under a `HoldoutUse` of the decision and its declaration hash, before it scores. `SpentSplitError` and `spentBy` go; capricious keeps blinding, the declaration hash, `foreknowledge` and its `JsonDecision` record. The move must keep the refusal of a record that has the split's key: a collection that reads another column of a query gives it another digest, so query digests alone do not meet. It must also keep the match of ids when the query columns differ (`shareQuery`, with `queryIds` and `queryColumns` of the record, `packages/stages/src/held-queries.ts`). ADR 0007 points 7 and 8 change in their own amendment. | #9422, capricious ADR 0007 |

## The same concepts in other systems

| Concept                                   | Other systems                                                                                                                                                                                         |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A one-way spend of the holdout            | DataRobot `Project.unlock_holdout()`, which "cannot be undone", and `holdout_unlocked`, which "can only have value of True" (`datarobot/models/project.py:1418-1420`, quoted in capricious ADR 0007). |
| Refuse a use after the lock               | Codabench `is_locked_phase` and "This phase is locked: it only accepts migrated submissions" (`src/apps/competitions/models.py:438-448`).                                                             |
| A few chosen uses of the private set      | Kaggle: "up to two (2) Final Submissions" scored on the private leaderboard; the SDK's `private_score` (`kaggle-sdk-python`, `competition_api_service.py:4641-4646`).                                 |
| The use is stated before the data is seen | OSF preregistration; capricious's declaration hash (ADR 0007 point 6).                                                                                                                                |
| Reuse with a budget (not taken)           | Blum and Hardt's Ladder mechanism (arXiv 1502.04585); Dwork et al.'s Thresholdout (arXiv 1506.02629).                                                                                                 |
| Advice only                               | scikit-learn's cross-validation guide: "a test set should still be held out for final evaluation".                                                                                                    |

Go's standard library and `golang.org/x` have no such API, and neither has .NET's base class library.

## Why no npm package does it

A search of npm on 2026-12-19 for `holdout`, `held-out`, `reusable holdout`, `thresholdout`, `test set reuse` and `spent split`, and stdlib-js's keywords, found no package that records the use of a held-out set (#9422):

| Candidate             | Why it fails                                              |
| --------------------- | --------------------------------------------------------- |
| `holdout` 0.3.0       | A command line for fine-tuning; it records no use.        |
| `@tuned-tensor/local` | LoRA training.                                            |
| agentevals.dev        | An eval runner; nothing limits how often a set is scored. |

Node has no built-in for it. Of Ezz's own packages, only capricious holds the knowledge (zukhruf, deepagents, elt and sdk-it have none).

## The now, later and never map

| Now (the first release)                                                                              | Later                                                                | Never                                                |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------- |
| `HeldOutSet`, `HoldoutUse`, `HoldoutLedger` with `spend` and `spendsMeeting`, `SpendRecord`, `Spent` | capricious's confirm stage moves onto it and drops `SpentSplitError` | Agent read guards (offers-evals' hook and deny rule) |
| `SpentHeldOutError`, `NoCommitError`, `UnreadableSpendError`                                         | ladder's `final` spends its test pages                               | Scans of git history for leaked held-out content     |
| Records found in every commit, reflog and the working tree                                           | offers-evals' `held-out-run` spends its rows                         | Blinding a held-out split before the change is set   |
|                                                                                                      |                                                                      | Hashing a declaration or an item                     |
|                                                                                                      |                                                                      | What a spent set becomes (tuning rows, a new split)  |
|                                                                                                      |                                                                      | A reuse budget (Ladder, Thresholdout)                |

## API

```ts
import type { WallClock } from '@zukhruf/async';

/** A held-out set: the digests of its items, never a name or a path. */
export class HeldOutSet {
  /** SHA-256 digests, 64 lowercase hex digits each; duplicates fold. */
  constructor(items: readonly [string, ...string[]]);
  /** Sorted and distinct. */
  readonly items: readonly [string, ...string[]];
}

/** What a spend is for: the decision, and its declaration stated before any score. */
export class HoldoutUse {
  /** decision: a non-empty label. declaration: a SHA-256 digest, 64 lowercase hex digits. */
  constructor(decision: string, declaration: string);
  readonly decision: string;
  readonly declaration: string;
}

/** Where a record was found: the oldest commit that holds it, else its file. Paths are from the repository's top. */
export type SpendPlace =
  | { readonly kind: 'commit'; readonly commit: string; readonly path: string }
  | { readonly kind: 'file'; readonly path: string };

/** One spend, as the ledger wrote it. */
export class SpendRecord {
  readonly use: HoldoutUse;
  readonly set: HeldOutSet;
  /** The full hash of the commit HEAD named when the set was spent. */
  readonly commit: string;
  /** From the ledger's clock, `Date.now()`. */
  readonly spentAt: Date;
  readonly place: SpendPlace;
}

export type Spent =
  | { readonly kind: 'recorded'; readonly record: SpendRecord }
  | { readonly kind: 'repeated'; readonly record: SpendRecord };

export class HoldoutLedger {
  /** folder: an absolute path inside a git repository, where spends are written. clock: `globalThis` in production. */
  constructor(options: { readonly folder: string; readonly clock: WallClock });
  /** Records the first use of a set; gives back the first record on a repeat. */
  spend(set: HeldOutSet, use: HoldoutUse): Promise<Spent>;
  /** Every record whose set meets this one, oldest first. Writes nothing. */
  spendsMeeting(set: HeldOutSet): Promise<readonly SpendRecord[]>;
}

export class SpentHeldOutError extends Error {
  readonly first: SpendRecord;
  readonly shared: number;
}
export class NoCommitError extends Error {
  readonly folder: string;
}
export class UnreadableSpendError extends Error {
  readonly place: SpendPlace;
}
```

The record file, `<folder>/<id>.spent.json`, where `<id>` is the first 16 hex digits of the SHA-256 of the canonical JSON (RFC 8785) of `[declaration, items]`:

```json
{
  "decision": "phase-1-final",
  "declaration": "9f2c…64 hex digits",
  "items": ["0a1b…", "4c5d…"],
  "commit": "02a323e1…40 or 64 hex digits",
  "spentAt": "2026-12-19T10:00:00.000Z"
}
```

Patterns: `HeldOutSet`, `HoldoutUse` and `SpendRecord` are Value Objects (Evans, _Domain-Driven Design_, 2003): checked when built, equal by content. `HoldoutLedger` is a Repository (Evans; Fowler, _Patterns of Enterprise Application Architecture_, 2002) over append-only records, kept in git: one file per entry, never rewritten, as a ledger's postings are (Fowler, _Analysis Patterns_, 1997, "Account" and "Posting"). `Spent` is a discriminated union, not a flag.

## Words for the glossary

These go into the root [GLOSSARY.md](../../GLOSSARY.md) with the code.

**Held-out set**:
The items kept apart from all tuning, to score a decision once: a set of item digests (`HeldOutSet`). capricious's held-out split is one; ladder's `test` split and offers-evals' store rows are others.
_Avoid_: Test set (ladder's word for the same thing), holdout (the package's name, not a value)

**Item digest**:
The SHA-256 of one item in the host's canonical form, in lowercase hex (64 digits).
_Avoid_: Item id (an id can be renamed; a digest cannot)

**Use**:
What a spend is for: the decision's label and its declaration, the SHA-256 of what the decision stated before any held-out score (`HoldoutUse`). Two uses are the same when their declarations are.
_Avoid_: Run (a use can run more than once)

**Spend**:
The first use of a held-out set, recorded in a `*.spent.json` file before the set is scored (`SpendRecord`). A set is spent when a record meets it.
_Avoid_: Unlock (DataRobot's word), confirm (capricious's stage, which spends)

**Meet**:
Two held-out sets meet when they share one item digest or more.
_Avoid_: Overlap (fine in prose, but the API says meet)

## Documentation

**Decisions**

- [ADR 0001](./docs/adr/0001-the-package-is-capricious-holdout-a-ledger-of-spent-held-out-sets.md): the package is @capricious/holdout, a ledger of spent held-out sets.
- [ADR 0002](./docs/adr/0002-a-held-out-set-is-the-digests-of-its-items-and-two-sets-meet-on-one-shared-item.md): a held-out set is the digests of its items, and two sets meet on one shared item.
- [ADR 0003](./docs/adr/0003-a-use-is-its-declaration-and-a-repeat-of-it-returns-the-first-record.md): a use is its declaration, and a repeat of it returns the first record.
- [ADR 0004](./docs/adr/0004-the-ledger-writes-one-file-of-its-own-per-spend-and-reads-them-from-git-history-and-the-tree.md): the ledger writes one file of its own per spend, and reads them from git history and the tree.
- [ADR 0005](./docs/adr/0005-a-host-spends-the-set-before-it-scores-it.md): a host spends the set before it scores it.
