import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';

import { z } from 'zod';

const standIn = z.enum(['file', 'folder', 'pipe', 'dead link']);
export type StandIn = z.infer<typeof standIn>;

// Puts the entry at a path where nothing is.
export function put(kind: StandIn, at: string): void {
  switch (kind) {
    case 'file':
      writeFileSync(at, '');
      break;
    case 'folder':
      mkdirSync(at);
      break;
    case 'pipe':
      execFileSync('mkfifo', [at]);
      break;
    case 'dead link':
      symlinkSync(`${at}.nowhere`, at);
      break;
  }
}

// The entry is aside from the start, and something else is at its path. It comes
// back right after the list of the folder that the fault waits for, at that
// list's number.
const back = z.object({
  kind: z.literal('back'),
  standIn,
  list: z.int().positive(),
});

const turn = z.union([
  z.object({ kind: z.literal('gone') }),
  z.object({ kind: standIn }),
  z.object({
    kind: z.literal('error'),
    code: z.string(),
    // Whether the entry leaves its path at the same moment.
    isGone: z.boolean(),
  }),
  back,
]);
export type Turn = z.infer<typeof turn>;

// What a bin meets once at one path of the disk: the entry there turns into
// something else, or the call that opens it fails with a code. The path and the
// folder are the ends of absolute paths.
export const fault = z.object({
  path: z.string(),
  // The fault waits until this folder is listed.
  after: z.string().optional(),
  // Where the entry goes when it leaves its path.
  aside: z.string(),
  turns: turn,
});
export type Fault = z.infer<typeof fault>;

export const faultVariable = 'CAPRICIOUS_TEST_FAULT';

// The environment of a bin that meets the fault.
export function meeting(met: Fault): NodeJS.ProcessEnv {
  return {
    [faultVariable]: JSON.stringify(met),
    ...preloading('./fault.ts'),
  };
}

// The environment of a bin on a disk that lists each entry without its type.
export function untyped(): NodeJS.ProcessEnv {
  return preloading('./untyped-lists.ts');
}

function preloading(module: string): NodeJS.ProcessEnv {
  const preload = new URL(module, import.meta.url).href;
  return {
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${preload}`,
  };
}
