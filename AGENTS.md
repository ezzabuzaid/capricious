# Agents

Nx monorepo on npm workspaces. Runnable products are in `apps/`, shared modules in `packages/`, and repo tools in `tools/`.

## Commands

- Run each command through an Nx target, from the workspace root: `npx nx run <project>:<target>`.
- `npx nx run <project>:typecheck` runs `lint`, `format:check`, then `tsc`. Never run raw `tsc`.
- `npx nx run <project>:test` builds the project and its dependencies first: the tests of `cli` run the bin on a temporary root whose declarations import `@capricious/cli/collection`, which Node resolves to `dist`.
- The `capricious` bin of `packages/cli` runs outside Nx, on a root that declares evaluations, comparisons, decisions and checks; its example root is `apps/scifact` (SciFact, since 01091fd), which links the workspace's own `@capricious/*` packages. Built: `npx nx run cli:build`, then `npx capricious list --root <root>`. From the sources: `node --conditions=@capricious/source packages/cli/src/cli.ts list --root <root>`. The lock fingerprints the code that runs (`dist`, or `src` with the condition), so write a committed lock with the built bin.
- Never run `capricious judge` or `capricious judge-check`, or their targets `scifact:judge` and `scifact:judge-check`, without the user's go: each sends paid requests to the model. A budget is no go.
- One exception (Ezz 2026-12-31): `capricious judge` on a `dev` split needs no go when the judge's provider spends the Claude plan (`claudeCode` of `@deepagents/providers/claude-code`), since no request is billed. Read the count of `capricious plan` first. The go stays needed for `test`, for `judge-check`, and for a judge that is billed for each request.
- A judge or judge-check stage that sends 0 requests, run in no-send mode, needs no go: `capricious repro` runs one only when it would send none (Ezz 2026-12-16, #8387): `repro <stage>` refuses a judge stage that would send, and `repro` with no stage holds it and names it in its last line, `manual stages held: <stages>` (#8280).
- A check changes no file. `npx nx run <project>:format` writes the files.
- Read `npx nx show project <project> --json` before you say that a target exists. Most targets are inferred, so no file lists them.
- When Nx stops with an error that you do not expect, run it again with the output in a file: `NX_DAEMON=false npx nx … > log 2>&1; echo $?`.
