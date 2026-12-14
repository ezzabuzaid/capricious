# capricious

capricious evaluates retrieval systems. A root declares its test collections, its systems, its judges, its evaluations and its comparisons in files, and the `capricious` bin runs the stages that they need: the runs, the paid judge that grades the holes of the pool, the scores, the comparisons and their report pages. Each stage writes files that the next stage reads.

| Package                                       | What it holds                                                                                                                                                                                      |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@capricious/cli`](./packages/cli)           | The `capricious` bin, the declarations, their loaders, the stages and the config; `CollectionLoader` under the subpath `@capricious/cli/collection`                                                |
| [`@capricious/run`](./packages/run)           | `Runner`, which runs the systems on every query of a test collection and times each query, and `RunError`                                                                                          |
| [`@capricious/assessor`](./packages/assessor) | `RubricJudge` (UMBRELA's is `UmbrelaJudge`), `JudgmentsFile` and `HoleFilling`: the judge's rubric and grades, its grades as files, and the qrels filled with them on the collection's grade scale |
| [`@capricious/report`](./packages/report)     | `ReportPage`, the report page of a comparison: the verdicts, then each run's build, latency and throughput                                                                                         |

The words of these documents are in [GLOSSARY.md](./GLOSSARY.md). Start with the recipe [Declare an evaluation in folders](./docs/recipes/declare-an-evaluation-in-folders.md), then [Run a declared evaluation](./docs/recipes/run-a-declared-evaluation.md) and [Compare declared evaluations](./docs/recipes/compare-declared-evaluations.md). [A safety rule is a measure and its regression count](./docs/recipes/a-safety-rule-is-a-measure-and-its-regression-count.md) states a ship rule as a measure gated on the regressed count that compare prints. [Load declared evaluations](./docs/recipes/load-declared-evaluations.md) loads the declarations in a script, and [Export an evaluation's filled qrels](./docs/recipes/export-filled-qrels.md) prints the qrels that the scores use. The decisions are in [docs/adr](./docs/adr).

Each run writes two files under `runs/<collection>/`: `<system>.txt`, the TREC run that the scores read, and `<system>.json`, its speed record in ms (the build, the workers, the concurrency, the wall time and each query's time), which only the report reads ([ADR 0003](./docs/adr/0003-a-runs-speed-is-a-json-record-beside-its-trec-run-file.md)). `--workers <n>` answers a system's queries on n worker threads, each with its own system, for a system whose search holds a core ([ADR 0004](./docs/adr/0004-a-run-answers-its-queries-on-worker-threads-each-with-its-own-system.md)).

SciFact, the example of the docs, is this repo's example root in [`apps/scifact`](./apps/scifact). The agent-backlog root lives in the [agent-backlog repo](https://github.com/ezzabuzaid/agent-backlog), in `apps/eval`.

The commands are in [AGENTS.md](./AGENTS.md).
