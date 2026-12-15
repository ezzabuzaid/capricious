# Copied code

This package keeps the copies below, each with its places, until the Rule of Three moves it.

**The text of a duration in a report table (source code).**

- Places: `duration` of `@zukhruf/evals`' `src/report/data-tables.ts` (zukhruf), which `Build`, `Latency` and `Throughput` use, and its copy `duration` in `src/resumed.ts` of this package (#8429 step 4, 2026-12-15).
- Same: `` ms < 1000 ? `${Number(ms.toPrecision(3))} ms` : `${(ms / 1000).toFixed(2)} s` ``, so a segment's build and wall time read as the whole runs' do in `Build` and `Throughput`.
- Changed: nothing. `@zukhruf/evals/report` exports no `duration`, and `Resumed` is a section of this package, not of `@zukhruf/evals`.
- A fix to one copy is made in both, and the commit names both files. A third place, or a report section of `@zukhruf/evals` for the segments of a resumed run, moves the copy away: `Resumed` then uses the section or an exported `duration`.
