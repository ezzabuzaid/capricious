# A host spends the set before it scores it

Status: Proposed 2026-12-19 (backlog #9422), for review; no code.

Decision-makers: the paper's session, from the leaders below; Ezz rules on it with the paper, since it changes when capricious spends a split (ADR 0007 point 7).

capricious writes its record after the confirm stage scores the split, so "a run that fails writes nothing, so it spends nothing" (ADR 0007 point 7). A run that prints its score and then fails, or a process killed after the score was shown, has looked at the held-out set and spent nothing. offers-evals' `held-out-run.ts` prints its scores as it goes, and ladder prints its curve.

## Decision

1. **The spend is the decision to look, so it comes first.** A host calls `ledger.spend(set, use)` before it loads or scores the held-out set. DataRobot's `unlock_holdout()` is called before any holdout score is shown, and cannot be undone; Kaggle's final submissions are chosen before the private board is shown; Codabench's lock refuses before a submission is scored.
2. **A failed run loses nothing.** A crash after the spend leaves a record of the same use; the next call resolves `repeated` and the host scores again ([ADR 0003](./0003-a-use-is-its-declaration-and-a-repeat-of-it-returns-the-first-record.md)). Only another declaration is refused.

## Considered Options

- **Spend after the score, as capricious does.** A score seen before a failure spends nothing, and the cost of the refusal comes after the expensive work (ADR 0007, "The refusal comes in the confirm stage", after the run stages).
- **Spend in two steps, open then close.** A record with a state field that changes would be rewritten, and an open record with no close is the same spend.

## Consequences

- capricious's confirm stage spends before it scores, and can call `spendsMeeting` while it plans, so `plan` can show a spent split and a refused confirmation runs no stage (since 2026-12-28 capricious does both from its own records). ADR 0007 points 7 and 8 change in their own amendment when capricious moves.
- A spend that the host never follows with a score is still a spend. That is the leaders' rule: an unlock is an unlock.

## Confirmation

- The tests of each host, when it moves: the record exists before the first score is computed (capricious: a confirm stage that fails after the spend leaves the record, and the next `confirm` with the same declaration scores; ladder: a second `final` with changed rules exits 1 before it loads `test`).
