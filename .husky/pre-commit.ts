#!/usr/bin/env node
// .husky/pre-commit is a link to this file. Each step reads the staged commit
// and stages only what it wrote: Sync stages the files that nx sync updates,
// and Format refuses a staged file that is not formatted. The other steps
// refuse a Node or npm version written as a number, an .npmrc without the
// install policy, a package-lock.json that does not record each staged
// package.json, a lockfile that installs react, react-dom or zod twice, a
// package linked from another checkout (npm link), a package with an install
// script that allowScripts does not decide, a Dockerfile that installs
// without the lockfile, a package.json that breaks the lint, a workflow
// or action under .github that breaks the lint, and a markdown file that
// breaks it, such as a doc that cites this repo's code by line.
import {
  DependencyChecks,
  DockerfileInstallsFromLockfile,
  Format,
  InstallScriptsReviewed,
  LockfileSync,
  MarkdownChecks,
  NoNumericPins,
  NoOutsideLinks,
  NpmrcPolicy,
  OneRuntimeCopy,
  Sync,
  WorkflowChecks,
  preCommit,
} from '@zukhruf/git-hooks';

await preCommit([
  new Sync({ stage: ['**/tsconfig*.json', '**/styles.css'] }),
  new Format(),
  new NoNumericPins(),
  new NpmrcPolicy(),
  new LockfileSync(),
  new OneRuntimeCopy(),
  new NoOutsideLinks(),
  new InstallScriptsReviewed(),
  new DockerfileInstallsFromLockfile(),
  new DependencyChecks(),
  new WorkflowChecks(),
  new MarkdownChecks(),
]);
