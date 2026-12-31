# Build makes the release, and the upload freezes it

Amended on 2026-12-22 (#9662) for point 3. The lock also holds the hash of the card and what each subset declares, and `build` refuses a declaration that a frozen release rules out: a subset that is gone or renamed, answers that were added or dropped, and a feature with another type. A subset that disappeared took the sides of its queries with it, so a query could change its side with no error.

Superseded in part on 2026-12-23 for the options of the builder. `DatasetBuilder` has no `warehouse` option: it reads the warehouse from its gold views, each of which names its destination, and refuses views of two files.

Amended on 2026-12-24 for what freezes a release. Only the upload to Hugging Face freezes it. An upload to another server, where a draft is tried (agent-backlog's `npx nx run eval-dataset-builder:stage`), leaves no record, so the next build can use every query again. Ezz: "the whole point of this is to improve developer ergonomics and upload to huggingface once I am satisfied with dataset".

Superseded in part on 2026-12-26 (#11186) for point 1, "`build()` takes nothing". `build({ output, releases, card })` gets the paths of one build, and the constructor of `DatasetBuilder` no longer takes them: a dataset declares what it is, and where one build reads and writes is a fact of the run. It still takes no name and no date of a release. `name`, `repo` and the salt of the roles stay declared: a salt that followed the name would move queries that no release has frozen between `dev` and `test` when a dataset is renamed. Ezz approved it as point 6 of the design in #11186.

Amended on 2026-12-27 (#11454) for point 2. `capricious-datasets publish` starts the upload and writes the record, in place of a person ([ADR 0013](./0013-publish-uploads-a-draft-with-hf-and-writes-its-record.md)). A person still commits the record.

Superseded in part on 2026-12-31 (#12123) for point 4. The builder is no entry of the pipeline and brings no views: a file declares each view, and a dataset reads it ([ADR 0020](./0020-a-dataset-reads-views-and-owns-none.md)).

Status: Accepted 2026-12-22 (backlog #9393).

Decision-makers: Ezz (the owner), in the session 556e2131. To the question of how a dataset declares its releases he asked "what is a release and should not running the framework create the release by itself", and then picked "Yes, declare nothing". He saw the whole API in five parts and said "Go, build it".

The API that he accepted on 2026-12-18 had a list of `Release` objects, each with a name and a cut-off date, and `build({ release, clock })` named one. A caller could name a release that was already published, or declare two open ones, and only a run could refuse it. No code read the cut-off. A build must also read the newest data and not the data of the cut-off: when a check finds a fault, such as a wrong note in a ticket, the ticket is corrected after the cut-off, so a build that reads the cut-off could never pass.

## Decision

1. `build()` takes nothing and makes a draft named by the UTC date of the data it read, such as `2026-12-22`. The next build replaces it.
2. The upload freezes a draft. It leaves one record in git, in the folder that `releases` names: the commit on Hugging Face and the lock of the draft. `repo` names the Hugging Face repository.
3. A query of a frozen release keeps its text, side, group and answers for ever. A build gives a side only to a query that no frozen release holds.
4. The builder is one entry of the project's elt pipeline (a `CompositeDataset`, as elt's `Vectorizer`), and brings the views of its subsets with it.
5. The checks are built in. A project declares none.
6. The sides are computed in `build`, in memory, and are stored in the published files only.

## Considered Options

- **A list of published releases beside one open `Release`.** It removes the two mistakes, but a person still writes a name and a date that a run knows by itself.
- **A `DatasetCheck` type for a project's own checks.** The one check that a project had, "the answer changed after its question", fired for 41 of 41 pairs. The project cuts the closing notes from the corpus instead (#9549). A type with no user waits for one.
- **A warehouse table of the roles.** Probed on 2026-12-22: a query with two groups, one on each side, kept one role and hid the fault that the check looks for.
- **The Nx target `build`.** The pre-push hook runs the target `build` of every project, so each push would start a dataset run. The target is `draft`.

## Consequences

`Release`, `UnknownRelease` and `ReleaseClosed` are gone, and so are the parts of ADR 0003, 0004, 0005, 0006 and 0008 that name a declared release, a cut-off or a project's checks. Two builds give one digest only when no pipeline ran between them, since each run moves the as-of point. A mistake in a frozen release is corrected in the next one.
