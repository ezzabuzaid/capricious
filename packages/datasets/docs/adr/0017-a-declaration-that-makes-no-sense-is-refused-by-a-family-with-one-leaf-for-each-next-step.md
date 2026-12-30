# 17. A declaration that makes no sense is refused by a family with one leaf for each next step

Status: accepted, 2026-12-30 (#12047, the rule is Ezz's: an error class names one situation with one next step and writes its own sentence). Superseded in part on 2026-12-31 by [ADR 0018](./0018-a-battery-makes-a-view-for-a-place-of-the-core-and-the-core-knows-no-battery.md): the family is for a declaration of the core, and a battery refuses with `TypeError` or `RangeError`.

## Context

`InvalidDeclaration` was one class that took a finished sentence, and 35 places threw it. A name with a wrong form, a view that lacks a column and a declaration that a frozen release rules out have different next steps, but code that caught the error had to read its text to tell them apart.

`@zukhruf/errors` calls a class with subclasses a family: it is abstract, and only a leaf is thrown.

## Decision

`InvalidDeclaration` is the family, and each of its leaves has one next step.

| Leaf                     | Next step                                        |
| ------------------------ | ------------------------------------------------ |
| `DeclaredNameError`      | write another name                               |
| `RepeatedNameError`      | rename or remove one of the two                  |
| `DeclaredValueError`     | write a value in the range                       |
| `MissingPartError`       | give the part                                    |
| `WrongPartError`         | write one of the class that the message names    |
| `TwoWarehousesError`     | put the views in one warehouse                   |
| `OutputFolderError`      | choose another output                            |
| `TwoCorporaError`        | declare one `Corpus`, and give it to each subset |
| `MissingColumnsError`    | add the columns to the view                      |
| `UnknownReleaseError`    | name a release that the dataset has              |
| `FrozenDeclarationError` | restore what the frozen release has              |

- **A leaf takes facts and writes the sentence.** Facts that go together are one variant of a union, so a blank name has no name to give.
- **The family and its leaves are in `src/invalid-declaration/`, one file for each.** The main entry exports them all.
- **The subpath `tool-calls` exports none.** It throws two of the leaves, which the main entry throws too, and a host of the subpath already imports the main entry for its `DatasetBuilder`.
- **`InvalidReleaseLock` and `WarehouseNotReady` stay one class each**, and take facts too. Each has one next step: take the file from git, and run the pipeline. One message of `WarehouseNotReady` can join two causes.

## Consequences

- `instanceof InvalidDeclaration` still catches each refusal, and every sentence is as before.
- `error.name` is the name of the leaf. Code that compared it with `'InvalidDeclaration'` compares the class.
- A new refusal joins a leaf only when its next step is the same. If not, it gets a leaf of its own.

## Rejected

- **One class with a field that says the kind.** The class would still stand for many next steps, and each kind has other facts.
- **One leaf for each place that throws.** A caller does the same for a wrong name of a split and of a subset, so 35 classes say no more than 11.
