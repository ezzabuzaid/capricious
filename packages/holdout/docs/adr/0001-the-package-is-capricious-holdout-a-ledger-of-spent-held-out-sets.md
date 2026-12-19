# The package is @capricious/holdout, a ledger of spent held-out sets

Status: Proposed 2026-12-19 (backlog #9422), for review; no code.

Decision-makers: Ezz, on the scope and the home (#9422, DECIDED 2026-12-19: "a package in capricious, a ledger of spent held-out sets", "Yes, paper first"); the paper's session, on the name, from the sources below.

Three repos hold one rule: a held-out set's first score that informs a decision spends it, and a later score on it is no longer an honest estimate. capricious enforces it in code (`SpentSplitError`, ADR 0007 of the repo). offers-evals holds it as a written step of `pass-bar.md` and a manual `spend-held-out`. ladder holds it as a `--confirm` flag that records nothing (`final` in `apps/rules/src/cli.ts`): in Ezz's example, rules changed while looking at test raise test precision from 40% to 48%, and nothing stops it. The Rule of Three counts knowledge, so this is strike 3 (#9422).

## Decision

1. **A package of its own in capricious: `@capricious/holdout`.** zukhruf never depends on capricious; ladder and offers-evals may. It needs nothing from `@zukhruf/evals`, so it does not wait on the move of evals (#9406). It is not part of `@capricious/stages`, the engine: ladder and offers-evals must not take the engine to use the ledger, and the ledger reads git, a dependency profile that evals' statistics do not have.
2. **The name is the textbook term.** "Holdout" is the term of the domain: the holdout method (Kohavi, "A Study of Cross-Validation and Bootstrap for Accuracy Estimation and Model Selection", IJCAI 1995), the reusable holdout (Dwork et al., _Science_ 349, 2015), DataRobot's `holdout` and `unlock_holdout()`. Go's standard library, `golang.org/x` and .NET's base class library have no such API. So the name follows the domain, not a standard library.
3. **The class names say what each value is.** `HeldOutSet` (the adjective form, as scikit-learn writes "held out"), `HoldoutUse`, `SpendRecord`, `HoldoutLedger`, `Spent`. "Ledger" and "spend" are this package's words, taken from accounting (Fowler, _Analysis Patterns_, 1997, "Account" and "Posting"): an append-only list of entries that are never rewritten. No name is plural except a collection.
4. **The scope is a ledger, use-once.** The leaders that enforce single use do it as the owner of the holdout: DataRobot's one-way unlock, Codabench's locked phase, Kaggle's final picks on the private board. Local eval libraries enforce nothing (MLflow, DVC, lm-eval-harness, OpenAI evals, HF evaluate). The package brings the owner's rule to a local repo, with git as the record.

## Considered Options

- **A reuse budget: Blum and Hardt's Ladder mechanism (arXiv 1502.04585) or Dwork et al.'s Thresholdout (arXiv 1506.02629).** Papers with no maintained code (0 implementations of Thresholdout found on grep.app, 2026-12-19). They serve a leaderboard of many submissions, not one ship-or-not decision under a rule stated before. Their guarantee assumes the analyst sees only the mechanism's answers, and ladder's test pages are in its repo.
- **A subpath of `@zukhruf/evals`.** It would serve all three repos today, but the ledger reads git and evals is pure statistics; and Ezz put the home in capricious.
- **Leave it per repo.** offers-evals keeps no code refusal, ladder writes a second copy of capricious's code with a copy ledger. The knowledge count is 3, so the Rule of Three says extract.
- **A name of a tool: `@capricious/unlock` (DataRobot) or `@capricious/final-submission` (Kaggle).** The Rule says name the concept, not its first tool.

## Consequences

- ladder and offers-evals take a dependency on `@capricious/holdout` and its closure (`@zukhruf/process`, `@zukhruf/fs`, `@zukhruf/errors`, `@zukhruf/async` for the clock type, `canonicalize`, `zod`), not on the engine.
- The words held-out set, item digest, use, spend and meet join the repo's glossary.

## Confirmation

- The package's README and `etc/holdout.api.md` (API Extractor) name only the classes of the API block.
- `npm view @capricious/holdout` before the first release shows the name is free.
