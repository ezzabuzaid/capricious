# A subset declares the extra fields of its queries as features

Amended on 2026-12-22 (#9662): a frozen feature keeps its type, and `build` refuses another one.

Amended on 2026-12-27 (#10430) by [ADR 0014](./0014-a-corpus-declares-the-extra-columns-of-its-documents-once-for-the-subsets-that-share-it.md): a document has features too, which its corpus declares, and `build` refuses a view that lacks a column that it reads. A frozen feature keeps the spelling of its name too, and the name `__proto__` is refused.

Status: Accepted 2026-12-22 (backlog #9622).

Decision-makers: Ezz (the owner). He ruled that which searches count is a choice of the evaluation and not of the dataset, then picked "Add both" for the project and the automated mark of each search, and "Yes, build it" for this option.

A published query was `_id`, `text`, `at`, `release`, `role` and `group`, the same for every dataset. An evaluation that wants to filter or weigh queries can use only what the row says. In `agent-backlog-search`, one project gives 48% of the searches and 25 come from automated sessions, and no reader of the dataset could see either. A fact that a frozen release lacks can never be added to it.

## Decision

1. `Subset` takes `features`, a record of field name to type, as the `Features` of Hugging Face datasets is one of column name to column type. The types are `string` and `bool`, by the names that Hugging Face gives them.
2. The queries view gives one column for each feature, and the build publishes it beside the fields of the package.
3. Every feature can be null, which means "not known".
4. A frozen query keeps the values of its release. A feature that the release does not have is null for its queries.
5. The package gives a feature no meaning: it filters, groups and checks nothing by it.

## Considered Options

- **Leave the queries out in the dataset, with a reason.** A query that a frozen release lacks never comes back to it, and each evaluation wants another choice.
- **Publish every extra column of the view, with no declaration.** An elt `View` describes its columns in words and gives no type, and SQLite has no boolean, so `automated` would be the number 1. A split with no value would have no type at all.
- **One `metadata` column that holds JSON.** Hugging Face would show it as text, and a reader could not filter by it without parsing each row.

## Consequences

A subset without `features` publishes the same bytes as before. A further type is added when a dataset has a fact that needs it.
