# The ledger writes one file of its own per spend, and reads them from git history and the tree

Status: Proposed 2026-12-19 (backlog #9422), for review; no code.

Decision-makers: Ezz, on a git-kept record found in history (#9422, DECIDED 2026-12-19: "records each use (decision, commit, time) in a git-kept file and finds records in history"); the paper's session, on whose file it is, its name and the reads.

capricious spends a split by writing `decisions/<decision>/<split>.<key>.json`, whose key is a digest of the split's data: `@zukhruf/evals`'s `JsonDecision` record with a `confirmation` key of capricious's own (`ConfirmationRecord` in `packages/stages/src/files.ts`). It finds every such record by its name with `git log --all --reflog --full-history --diff-merges=separate` and a walk of the working tree (`ConfirmationLedger` in `confirmation-ledger.ts`). ladder has no record file. offers-evals' results live in its store, outside the repo.

## Decision

1. **The ledger owns its record file: `<folder>/<id>.spent.json`, one file per spend.** `folder` is a required input of `HoldoutLedger`, an absolute path inside a git repository. `<id>` is the first 16 hex digits of the SHA-256 of the canonical JSON (RFC 8785, by `canonicalize`) of `[declaration, items]`, so one use on one set always has one path. The file holds `decision`, `declaration`, `items`, `commit` and `spentAt`, and nothing of a host.
2. **The `.spent.json` suffix finds records anywhere.** A host names its folder; the reads look for the suffix in the whole repository, so a moved folder, a second root or a host's other folder still counts.
3. **Records are read from every commit git can reach, from reflogs, and from the working tree.** `git log --all --reflog --no-renames -z --format=%H --name-only -- ':(top,glob)**/*.spent.json'`, each blob by `git cat-file`, then `git ls-files --cached --others -z -- ':(top,glob)**/*.spent.json'` for the tree, tracked, untracked and ignored files alike. `git ls-files` replaces capricious's hand walk of the tree (house rule 12: a standard tool before own code); it reaches dot folders, as the walk does.
4. **The write is `createExclusive` of `@zukhruf/fs`.** It refuses a file that exists; `EEXIST` means the same use and set was written by a call that raced this one, so the call reads it back and resolves `repeated` (EAFP: try the write and catch the one expected code, instead of checking first).
5. **A spend needs a commit.** `spend` runs `git rev-parse --verify HEAD` and records the full hash. Outside git, or before the first commit, it rejects with `NoCommitError`: a record git cannot keep spends nothing for long. `spendsMeeting` works outside git and reads the folder only, so a host can still ask.
6. **The record is read strictly by the fields the ledger needs**; other fields are allowed. A file of the suffix without them rejects with `UnreadableSpendError`, which names the commit and path, or the file. The ledger fails closed: a record it cannot read may spend the set.

## Considered Options

- **A section of the host's decision record (capricious's `confirmation` key).** A spend comes before any score ([ADR 0005](./0005-a-host-spends-the-set-before-it-scores-it.md)), so there is no result record to hold it yet. ladder has no record file, and offers-evals' results are outside the repo. Each host would need one JSON format with one key the ledger reads, which is the ledger's file under another name. capricious's one file per decision stays: it holds the result, and the ledger's file holds the spend.
- **One append-only file for the ledger (`held-out.jsonl`).** Two branches that each spend conflict on merge, and a revert of the file hides lines that git history still holds; one file per spend merges without a conflict.
- **A lock entry.** capricious ADR 0007 rejected it: the lock is rewritten by every run, and a deleted or reverted lock would unspend the split.
- **git notes.** They are not pushed or fetched by default, so a clone would not see the spends.
- **A fixed folder name (`held-out/`).** It would collide with a host's data folder of that name, such as a held-out store.
- **A hand walk of the tree, as capricious does.** `git ls-files --others` lists the same files with git's own walk.

## Consequences

- The host commits the record. Until it does, a record deleted from the tree spends nothing (as capricious ADR 0007, "Spent is read from the records, in git and on disk").
- A commit that only a reflog holds counts until git's gc expires the entry.
- capricious will keep two files per confirmation: its decision record and the ledger's spend.

## Confirmation

- Tests on a temporary git repository: a committed record in another folder refuses; a record deleted and committed as deleted still refuses; a record that a reset left only in the reflog refuses; a record on another branch refuses; an untracked record in a dot folder refuses; a record in a path outside ASCII is read; a hand-edited record without `items` rejects with `UnreadableSpendError` naming its commit and path; `spend` outside git rejects with `NoCommitError`, and `spendsMeeting` there reads the folder.
