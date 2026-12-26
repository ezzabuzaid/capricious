# A builder describes one dataset, and each subset holds its own splits

Superseded in part on 2026-12-22 (#9393) for the releases and checks that a builder declares. It declares neither ([ADR 0009](./0009-build-makes-the-release-and-the-upload-freezes-it.md)).

Amended on 2026-12-22 (#9662): a kept query that no split takes is counted in the lock's funnel as `no_split`.

Superseded in part on 2026-12-26 (#11186) for the card and the output of point 1. `build` gets them, and the `releases` folder too ([ADR 0009](./0009-build-makes-the-release-and-the-upload-freezes-it.md)).

Status: Accepted 2026-12-22 (backlog #9609).

Decision-makers: Ezz (the owner), in the session bd8d860f. He was shown four changes to the API he accepted on 2026-12-18 and picked "All four". On the minimum he had asked "How this have to do anything with dataset sourcing?"

Three rulings no longer fit that API. One project publishes two datasets, search and duplicates (2026-12-21), and two builders would write tables of one name into one warehouse. The search dataset ships no qrels (2026-12-22, #9616), and `Subset` required them. Whether a split holds enough queries to tell two systems apart is a question of the evaluation, and `Split` required a minimum.

## Decision

1. A project declares one `DatasetBuilder` for each dataset, with its own releases, roles, checks, card and output. The tables a builder writes carry the dataset's name.
2. A builder takes no `Pipeline`. The project runs its pipeline once, and each builder reads the warehouse it filled.
3. A `Subset` holds its `splits`, one or more. Its `qrels` are optional.
4. A `Split` has no minimum. The lock counts the queries of each split of each subset, and the evaluation decides whether they are enough (#9348).

## Considered Options

- **One builder with several outputs.** TFDS has one builder for each dataset, and a Hugging Face repo has one card and one version, so a release of one dataset would be tied to the other's.
- **One list of splits for all subsets.** Hugging Face declares the splits of each config, and a small subset may have a test split only.
- **A minimum of zero, or an optional one.** It keeps a field that the dataset cannot fill: the number depends on the systems compared and on the difference that matters.

## Consequences

`Split`, `Subset` and `ReleaseLock` break; nothing outside the package used them. A build no longer refuses a small split. `DatasetBuilder` is not built (#9393), so points 1 and 2 are on paper, and how a builder's own tables join the project's elt run is probed there.
