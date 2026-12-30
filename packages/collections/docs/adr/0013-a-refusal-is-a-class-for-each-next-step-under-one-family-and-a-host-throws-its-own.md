# A refusal is a class for each next step under one family, and a host throws its own

Status: Accepted 2026-12-30 (backlog #12047).

Decision-makers: the session of #12047, by the error rules of `@zukhruf/errors`: a class with subclasses is an abstract family ([errors ADR 0005](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/errors/docs/adr/0005-a-class-with-subclasses-is-an-abstract-family-and-only-a-leaf-is-thrown.md)), and a class takes the facts and writes its message ([errors ADR 0008](https://github.com/JanuaryLabs/zukhruf/blob/main/packages/errors/docs/adr/0008-a-branded-class-has-a-constructor-that-takes-the-facts-and-writes-the-message.md)).

This package threw the `RefusedDataError` of `@zukhruf/evals` at 30 places, each with a finished message. A caller could tell a repeated row from a damaged Parquet file only by the text. In the next version of evals that class is an abstract family of evals' own situations, so no other package can throw it.

## Decision

1. **`RefusedCollectionError` is the family of what this package refuses**, and each class below it is one situation with one next step. Places with the same next step share a class: five of an empty id are an `EmptyIdError`, and three of columns from other files an `OtherColumnsError`. The messages stay as they were, but for one: a value that has no JSON prints on one line.
2. **What a reader of evals refuses stays its `RefusedDataError`**, since evals knows the next step. A refusal of qrels that names no file becomes a `RefusedQrelsError` with the name, and the refusal of evals is its `cause`. Before, the `cause` was that of the refusal, such as the `SyntaxError` of `JSON.parse`, which is now one step further down.
3. **A layout of a host throws a class of its own that `brandOperational` marks.** The family is closed: its `name` is the union of its classes, so a `switch` over it is exhaustive. A host that reads any layout asks `report(error).kind` of `@zukhruf/errors`, as the `CollectionLoader` of `@capricious/declarations` does ([root ADR 0012](../../../../docs/adr/0012-a-collection-loader-composes-its-file-system-its-layout-and-its-grades.md)).
4. **`EmptySliceError` stays outside the family**: an empty slice is a fact of the data, not a mistake ([ADR 0012](./0012-a-pair-slice-scores-a-run-as-if-each-document-outside-it-were-not-in-the-collection.md)).

## Consequences

- A host that caught `RefusedDataError` for every refused collection now names `RefusedCollectionError` too.
- `error.name` is the name of the class, so `String(error)` starts with it.
