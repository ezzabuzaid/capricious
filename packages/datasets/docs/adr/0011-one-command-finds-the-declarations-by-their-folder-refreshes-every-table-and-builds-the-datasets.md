# One command finds the declarations by their folder, refreshes every table and builds the datasets

Status: Accepted 2026-12-26 (backlog #11186). Superseded in part on 2026-12-26 by [ADR 0012](./0012-stage-uploads-a-draft-to-a-trial-server-that-the-command-starts-itself.md): `stage` is a second verb. Amended on 2026-12-31 by [ADR 0018](./0018-a-battery-makes-a-view-for-a-place-of-the-core-and-the-core-knows-no-battery.md): the command refuses, after a refresh, each view or table that is read and that no file declares, so the hole that Consequences names is closed. Amended on 2026-12-31 by [ADR 0020](./0020-a-dataset-reads-views-and-owns-none.md) for point 3: the command checks every view of a dataset before a refresh, and not its groups alone.

Decision-makers: Ezz, who approved the design ("Build it as designed") on 2026-12-26, from a study of seven tools.

Two projects, agent-backlog's `apps/eval/dataset-builder` and semantic-layer's, each wrote `pipeline.ts`, `refresh.ts` and `draft.ts` by hand (135 and 70 lines), and the recipe wrote them a third time. The files said nothing about a dataset: they listed the declarations again, opened the warehouse, ran the pipeline and called `build`.

## Decision

1. **The bin is `capricious-datasets`, and `build [dataset...]` is its one verb.** It refreshes every table in one elt `Pipeline`, then builds each dataset. `--no-refresh` builds again from the same tables, which proves a digest (point 10).
2. **A declaration is found by its exact depth**: `src/bronze/*.ts`, `src/silver/*.ts` and `src/gold/*/*.ts`. Each such file default-exports what its layer holds. A deeper file is a helper and is never loaded. `src/gold/*.ts` is refused by name, with the place to move it to, since a dataset there would be left out in silence. A folder of gold that is a symbolic link is a folder too. The loader is that of `@capricious/declarations` ([ADR 0017](../../../../docs/adr/0017-the-dataset-framework-is-capricious-datasets-and-no-other-package-imports-it.md)).
3. **Every wrong file is named in one failure.** First each file that does not load or exports something else. When all load, each one that has the name of another, brings the view of another, writes another warehouse, or is a dataset whose groups are a view that no file declares. Nothing is refreshed then.
4. **The command keeps no order of its own.** It gives elt the files sorted by path, and elt puts each table after what it reads (elt ADR 0060).
5. **A failed refresh builds nothing**, a failed copy too: the derived tables can be complete over the old rows, and `build` would not see it. **A failed dataset does not stop the others.** Both exit 1, and a wrong command line exits 2. The exit code is 1 from the start until the work ended well, so a declaration that ends the process, or a reader that closes stdout, does not give 0.
6. **A name selects what is built, not what is refreshed.** elt's `run` refreshes all. (Amended on 2026-12-28, #10455: this point also said that `build` needs the whole warehouse complete. It needs only what the dataset reads, see [ADR 0004](./0004-a-build-reads-bronze-as-of-the-release-point-and-writes-a-release-lock.md). Point 5 stands.)
7. **There is no config file.** The output is `output/<dataset>`, the records are in `releases/<dataset>`, and the prose is `card.md` beside the dataset's file, as in all four real datasets. `--root` and `--env-file` are the only settings.
8. **There is no `--json`.** `release.lock.json` holds all that the command prints of a dataset, and more.
9. **The command ends the process.** When something is still open one second after the work, it names it on stderr and exits with the code of the work. After a Ctrl-C it waits for nothing.
10. **`--no-refresh` builds only from a whole refresh of the same sources.** A refresh that ended well writes `<warehouse>.refreshed.json`, with a hash of each `src/**/*.ts` as it was before the load, and the next refresh removes it before it starts. `--no-refresh` refuses when the file is not there, and when a hash differs, with the names of the files. `card.md` is not in it: a person edits the text and builds again.

## Considered Options

- **Skip a file that declares nothing**, as SQLMesh and Dagster do. A forgotten `export default` is then a dataset that is not built, and nothing says so. TensorFlow Datasets refuses the file.
- **A config file that names the folders**, as dbt has. Each value that it would hold is fixed or derived.
- **Two verbs, refresh and build.** dbt, TFDS, DVC, Bruin and Kedro have one verb for the whole graph. SQLMesh has two because it promotes environments.
- **Stop at the first failed dataset**, as DVC and Kedro do. The datasets do not read each other, so the rest is still right.
- **Load a `.env` without being told**, as dbt, SQLMesh and Dagster do. The `capricious` command has `--env-file`, and the file is not always in the project's folder.
- **A subcommand of `capricious`.** `@capricious/cli` would import this package, which ADR 0017 refuses.

## Consequences

- The command enters the root before it loads a declaration, since a `SQLiteDestination` resolves its path when it is constructed.
- The command closes the folder of the warehouse to mode 0700, because bronze can hold private rows. A warehouse needs a folder of its own, such as `output/`.
- `--no-refresh` does not see a change of a package, of an environment variable, or of a file that is no `.ts` file of `src`, nor another tool that writes the warehouse after the refresh.
- elt still refreshes a dataset that reads a derived table or view that no file declares any more, over the old one in the warehouse, and the command does not see it; only the groups of a dataset are checked.
- The number of rows of each table and view is no longer printed.
- A project that runs its TypeScript with a `--conditions` flag sets it in `NODE_OPTIONS`.
