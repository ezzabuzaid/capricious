# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it.

**The files of a Hugging Face repo at one commit (source code).**

- Places: `hfDownload` in `src/release/hf-download.ts`, its source `apps/eval/search/src/hf-download.ts` in agent-backlog, and the download inline in `apps/scifact/src/collections/scifact.ts` of this repo. agent-backlog deleted its `packages/datasets` on 2026-12-25 (#10139), so these three places are all.
- Same: `hf download <repo> --repo-type <type> --revision <commit> --format quiet`, an `ExitError` when it fails, and a `DirFileSystem` on the folder that it prints.
- Changed: this copy reads datasets only, takes the files that its globs name, gives `hf` the environment as it is, and ends the download when its signal does, for `publish`. agent-backlog's takes the Hub's URL and the type of the repo, and sends no token. SciFact's reads every file of one fixed commit.
- A fix to the same part is made in every place, and the commit names each file. Three places are strike 3, so the extraction is due: zukhruf #9363.

**The quiet end of a bin whose stdout is closed (source code).**

- Places: `endOfStdout` in `packages/cli/src/commands.ts`, the source, and its copy in `src/command/cli.ts` (#11186, 2026-12-26).
- Same: an `EPIPE` error of stdout ends the process with no text, and any other error of stdout is thrown.
- Changed: this copy ends with 1, as a build with a cut report is not said to be done. The source ends with the exit code that is set.
- A fix to one copy is made in both, and the commit names both files. A third bin moves it into one place.
