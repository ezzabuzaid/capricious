# 5. Rules tag rows, and a blocking check stops the build before it writes

Superseded in part on 2026-12-22 for where the checks run. A check is an elt `View` of failing rows that `DatasetBuilder.build` reads before it writes the folder, not an elt `DatasetCheck` (#9250), so the first publish does not wait for elt. The answer-existed check is no longer a release check of its own: silver tags such a lookup `answer_missing` (#9578). Reason and probe: the ruling of 2026-12-22 in agent-backlog's docs/dataset-framework.md.

Superseded in part on 2026-12-22 (#9609) for one of the first blocking checks, "each split at or above its minimum": a split has no minimum ([ADR 0008](./0008-a-builder-describes-one-dataset-and-each-subset-holds-its-own-splits.md)).

Superseded in part on 2026-12-22 for the list of blocking checks. They are: no secret in the files, no query in two roles, no row missing or doubled, and no closed release whose published files differ from its lock. The judge-agreement bound is dropped, since judging belongs to the evaluation (ruling of 2026-12-22 in agent-backlog's docs/dataset-framework.md, #9349).

Superseded in part on 2026-12-22 (#9393) for who declares the checks. They are built into the builder, and a project declares none ([ADR 0009](./0009-build-makes-the-release-and-the-upload-freezes-it.md)).

Superseded in part on 2026-12-22 (#9662): beside the checks, `build` refuses a warehouse where a table of the pipeline is not current or has failed or pending inputs. A rule that failed on an input leaves no row, so no check on the rows can see it.

Superseded in part on 2026-12-23 for the lookup that silver tags `answer_missing`: silver has no lookups any more, since the search dataset ships no qrels. `silver_duplicate_pairs` still tags its rows with `kept` and `reason`.

Superseded in part on 2026-12-26 (#11186) for the column `kept`: the queries view gives `reason` alone. A query counts when its `reason` is NULL, and any text leaves it out under that reason; an empty text is refused, since it says nothing in the funnel. Two columns said one thing, so they could disagree: `kept` 1 with a reason published the query and ignored the reason, and `kept` 0 with no reason stopped the build. Measured on 2026-12-26 on the warehouses of agent-backlog and semantic-layer: in 22,268 rows of 7 queries views, `kept` never differed from `reason IS NULL`. The precedent is Databricks Auto Loader, which leaves `_rescued_data` and `_corrupt_record` NULL for a clean row and has pipelines test for NULL ([best practices](https://docs.databricks.com/aws/en/ingestion/cloud-object-storage/auto-loader/best-practices)). A `reason` column of our own is our step from it, not theirs.

Amended on 2026-12-30 (#12105): a second warning, `group-holds-most-queries`, and `build` returns the rows of each warning beside the lock, so the command prints the first five below its count ([ADR 0016](./0016-linked-groups-join-the-queries-that-share-a-source-directly-or-through-others.md)).

Amended on 2026-12-30 (#12055): one more blocking check, `subset-with-no-query`. It refuses a subset whose queries view keeps no row and that has no query in a frozen release. A split still has no minimum ([ADR 0008](./0008-a-builder-describes-one-dataset-and-each-subset-holds-its-own-splits.md)), and a kept query that no split takes is still counted as `no_split`.

Status: accepted, 2026-12-18 (Ezz ruled on the paper, #8990).

## Context

The old builders deleted rows (the shown rule dropped 1,028 picks from the published files) and kept no reason. datatrove (`filter_reason`), Dolma (attributes), Data-Juicer (stats, then filter), NeMo (identify, then remove) and SWE-rebench (`meta`) tag first and select later. dbt, Dagster, Soda and Pandera give a check a severity and keep its failing rows.

## Decision

A silver or gold rule writes `kept` and `reason` columns and never filters; gold views select `kept` rows; the lock's funnel counts the rest by reason. Checks are elt `DatasetCheck`s (#9250) with `severity: 'warn' | 'error'` and `blocking`; `build` runs them after the tables and before the folder, and a failed blocking error throws `ReleaseRefused` with each check's failing rows in its table. The first release's blocking checks: no query in two roles, the answer existed at query time, each split at or above its minimum, the judge-agreement bound, and a secret scan of the folder.

## Consequences

Every filter can be measured and undone by a rule version. The first publish waits for elt #9250 (already ruled, 2026-12-18).
