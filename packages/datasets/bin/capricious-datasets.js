#!/usr/bin/env node
// A committed file, as packages/cli/bin/capricious.js is and for its reasons:
// git keeps its executable bit, and npm links it before dist exists.
import { cli } from '../dist/command/cli.js';

await cli(process.argv.slice(2));
