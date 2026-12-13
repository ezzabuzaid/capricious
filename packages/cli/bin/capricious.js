#!/usr/bin/env node
// The bin is this committed file, as ESLint's bin/eslint.js and vitest's
// vitest.mjs are: git keeps its executable bit, so a build that writes dist
// again cannot take it away, and npm links it on a fresh clone before dist
// exists.
import { cli } from '../dist/cli.js';

await cli(process.argv.slice(2));
