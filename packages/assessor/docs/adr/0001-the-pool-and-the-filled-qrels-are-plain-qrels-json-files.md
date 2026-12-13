# The pool and the filled qrels are plain qrels JSON files

Moved 2026-12-13 (#8014) from the retrieval-eval repo at a057a68, where it was recorded, with the packages of the framework: the package `retrieval-eval` is now `@capricious/cli`, its bin `retrieval-eval` is now `capricious`, and `@retrieval-eval/judge` is now `@capricious/assessor`. The commits, the backlog items and the `apps/` paths below are those of the retrieval-eval repo, where SciFact stays as a consumer of these packages. The commands below use the new name of the bin.

Status: accepted by Ezz on 2026-12-09 (#7696); an architect and a critic reviewed the plan before the code.

Changed 2026-12-10 (#7756 B4): no pool file and no filled qrels file is written any more. The SciFact scripts and their Nx targets are deleted; the `retrieval-eval` runner of [the repository's ADR 0002](../../../../docs/adr/0002-a-declared-evaluation-is-evaluations-and-comparisons-run-by-a-runner-that-only-orders-public-pieces.md) pools the runs inside its judge stages and fills the qrels in memory inside its judge and score stages (`packages/cli/src/stages.ts`). The provenance lives in the declared evaluation and in the lock, which fingerprints each stage's definition (the pool depth, the level, the collection's snapshot) and its files; the snapshot guard stays in `HoleFilling`. The copy ledger of the qrels JSON file reads and writes is deleted with both copies (#7739 closed). `QrelsJsonFile` stays the shape of a qrels JSON file for a hand script that keeps one.

Changed 2026-12-10 (#7767, #7815): the level is no longer the judge's: the collection declares its grade scale, and `HoleFilling.fill` puts each judge grade on it (51dfc87). `FilledPairs`, which counted only grade 1 as relevant and which no code called, is deleted (30acd8a). The text below is the decision as accepted.

Changed 2026-12-10 (#7501): `QrelsJsonFile` is deleted. The qrels JSON file is ranx's, read with `new JsonQrels().parse(text)` and written with `new JsonQrels().stringify(qrels)` of `@zukhruf/evals/ranking` (`Qrels.fromJson` and `qrels.toJson()` until #7893), and `HoleFilling.fill` returns that `Qrels`. The pool stays a map in memory, since a `Qrels` holds one query or more and a pool can hold none.

Changed 2026-12-11 (cbf2f7d): `HoleFilling.fill` returns `Filled`, `{ qrels, outside }`, not a bare `Qrels`. A judged pair whose query is not one of the collection's queries, or whose document is not in its corpus, is left out of `qrels` and listed in `outside` as an `OutsidePair` (`{ judgments, query, document }`); the stages that fill the qrels print one stderr line for each judgments file that holds such pairs (`filledCollection`, `packages/cli/src/stages.ts`). Before, such a query scored 0 for every run without notice. The filled qrels are still the `Qrels` above.

Each stage of the SciFact evaluation writes a file and the next stage reads it. The run files and the scores files are standard (a TREC run, trec_eval's `-q` output). Four were our own JSON: a qrels map wrapped in provenance fields. The pool was `{ snapshot, depth, runs, qrels }` (`PoolFile`), and the filled qrels were `{ snapshot, level, judgments, qrels }` (`QrelsFile`, `FilledQrels`). Their classes existed mostly to carry the wrapper: they turned the qrels `Map` into a JSON record and back, and copied the fields one by one. The question that opened the work was whether such read/write classes should be zod codecs.

## Decision

- **The filled qrels file is only the qrels map**, query → document → whole-number grade, the shape that `QrelsJsonFile` of `@retrieval-eval/collection` reads (ranx's qrels JSON). `score-filled` reads it with `QrelsJsonFile`, and ranx reads it as is. trec_eval reads only its own text qrels, not JSON.
- **The pool file is the same map with `-1` for a pair to grade.** trec_eval reads every negative qrels grade as in the pool, not judged (`form_res_rels.c`); ranx counts it as not relevant.
- **`QrelsJsonFile.write(qrels)` gives the file's text.** Like `read(text, problems)`, it does no I/O: a `CollectionFile`'s path is its path in a source. The host scripts read and write the disk.
- **The provenance lives in the Nx targets** of `apps/scifact/project.json`: the `pool` command names `--depth 10` and the run files, the `fill` command names `--level 2` and the judgments files, and each target's `inputs` list what it reads (#7699). `nx show project scifact` shows it.
- **The judgments files keep their own JSON and their `snapshot`**: a judgments file is the log of one judging (who graded, the failed pairs, the tokens and cost), which no standard file holds. The verdicts keep theirs too: no tool reads a comparison of two runs back.
- **No codec abstraction.** After this, two invented JSON files remain (judgments, verdicts), each with one reader and one writer and different knowledge. Zod stays the schema that checks each file when it is read.

## Consequences

- `PoolFile`, `QrelsFile` and `FilledQrels` are gone. `new Pool(qrels)` and `pool.select(which)` hold no snapshot, depth or runs; `HoleFilling.fill` returns `Qrels`, and `new FilledPairs(collection, qrels)` counts them.
- **A file read alone carries no provenance**, the price of a standard file: who made it is in the Nx target, not in the file.
- **The snapshot guard is kept where paid grades enter**: `HoleFilling` refuses judgments of another snapshot. For the pool and the filled qrels, every target lists the collection's pinned revision (`apps/scifact/src/scifact.ts`) among its inputs and depends on the stage whose file it reads, so a run through Nx makes them again first. A run that skips Nx's dependencies (`--exclude-task-dependencies`, or a script by hand) reads an old pool or filled file without a check; `judge-runs` then stamps its judgments with the snapshot of the collection it loaded. Accepted for the prototype: run the stages through Nx.
- **A pool given to `score-filled` is refused**: the two files now have one shape, so `score-runs.ts` refuses a negative grade, the check that `QrelsFile`'s schema gave before.
- The host code that reads a qrels JSON file (`judge-runs.ts`, `score-runs.ts`) and writes one (`pool-runs.ts`, `fill-runs.ts`) is in two places each, strike 2 under the Rule of Three: `apps/scifact/docs/copied-qrels-json-file-io.md` records the copies.
- Proof: `pool`, `fill` and every scored stage made again on real data gave byte-identical runs, scores, verdicts and reports, and the new pool and filled files are byte for byte the old files' `qrels` map.
