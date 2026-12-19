# A use is its declaration, and a repeat of it returns the first record

Status: Proposed 2026-12-19 (backlog #9422), for review; no code.

Decision-makers: Ezz, on idempotent repeats and the refusal (#9422, DECIDED 2026-12-19: "refuses a second use that overlaps a spent set (naming the first use, 'add a new held-out set'), and returns the existing record for a repeat of the same use"); the paper's session, on what makes two uses the same and on the order of two records (own judgement, marked below).

A held-out set may be scored again for one honest reason: the same use runs again, after a crash or to print its result. It may not be scored for another use: another rule, another change, another set of ladder's rules. capricious tells the two apart by the declaration hash, the SHA-256 of the canonical JSON of what the decision stated before any held-out score (ADR 0007 point 6); a comment or a reflow is the same declaration, and another margin is another. A decision's name is no identity there: a renamed decision with the same declaration is the same confirmation.

## Decision

1. **`new HoldoutUse(decision, declaration)`**: `decision` is a non-empty label for messages; `declaration` is a SHA-256 digest (64 lowercase hex digits) that the host computes (#9422, out of scope). Two uses are the same when their declarations are equal, whatever their labels.
2. **`spend(set, use)` reads every record that meets the set.** When the oldest is of the same declaration, it resolves `{ kind: 'repeated', record }` with that record and writes nothing. When the oldest is of another declaration, it rejects with `SpentHeldOutError`, which holds that record and the number of shared items, and says `add a new held-out set`. When none meets, it writes a record and resolves `{ kind: 'recorded', record }`. A discriminated union tells the two outcomes apart, not a boolean.
3. **A repeat on a changed set still returns the first record.** The same declaration on a set that meets the spent one, with items added or removed, is the same use: the record is never rewritten, and the added items are not recorded (capricious ADR 0007 point 7: "the record is never rewritten").
4. **Own judgement: the oldest record wins, by `spentAt`.** Two branches can each spend a set under another declaration; after a merge both records exist. The oldest is the spend; the other declaration is refused from its next call, even though it once was recorded. capricious today prefers a record of its own declaration over an older one of another; that lets a raced second use keep running, which the use-once rule forbids. Equal times fall back to the declaration's order, so the answer is the same on every machine.

## Considered Options

- **The decision's name as the use.** A renamed decision would spend again; the same name with another rule would be a repeat.
- **A refusal for a repeat too (strict once).** A crash after the spend and before the score would lose the set for good. DataRobot's unlock is one-way, but the scores behind it can be read again as often as you like; a repeat is that read.
- **An error class for "already spent by this use".** The caller's next step is the same as for a first spend (score the set), so it is an outcome, not an error.

## Consequences

- ladder must give a declaration: the SHA-256 of the rules it scores (and of any setting that changes the score). Changed rules are another use and are refused; the same rules print the curve again.
- `SpentHeldOutError` replaces capricious's `SpentSplitError`; capricious renders the message of its own words from the error's `first` record when it moves.

## Confirmation

- Tests through `spend` on a temporary git repository: the same declaration with another label resolves `repeated` with the first record; another declaration on a set that shares one item rejects and writes nothing; a repeat with an added item resolves `repeated` and leaves the record's bytes; two records of two declarations from two merged branches: the older one's declaration resolves `repeated`, the newer one's rejects naming the older.
