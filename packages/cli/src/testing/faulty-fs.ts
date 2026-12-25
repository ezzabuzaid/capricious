import * as fs from 'node:fs';
import * as promises from 'node:fs/promises';
import { basename, join } from 'node:path';

import { fault, faultVariable, put } from './faults.ts';

export * from 'node:fs/promises';
export { default } from 'node:fs/promises';

const { path, after, aside, turns } = fault.parse(
  JSON.parse(process.env[faultVariable] ?? ''),
);

let state: 'waiting' | 'armed' | 'met' =
  after === undefined ? 'armed' : 'waiting';
let lists = 0;

const isAt = (called: unknown, at: string) =>
  String(called).replace(/\/$/, '').endsWith(`/${at}`);

// An entry turns right before the first call on its path, whichever it is, and
// an error comes from the first call that opens it.
function meet(called: unknown, isOpening: boolean): void {
  if (state !== 'armed' || !isAt(called, path)) return;
  if (turns.kind === 'error' && !isOpening) return;
  state = 'met';
  const at = String(called).replace(/\/$/, '');
  if (turns.kind !== 'error' || turns.isGone) fs.renameSync(at, aside);
  switch (turns.kind) {
    case 'gone':
    case 'back':
      break;
    case 'file':
    case 'folder':
    case 'pipe':
    case 'dead link':
      put(turns.kind, at);
      break;
    case 'error':
      throw Object.assign(new Error(`${turns.code}: a fault of the test`), {
        code: turns.code,
        syscall: 'open',
        path: at,
      });
  }
}

// The folder that the fault waits for was listed. An entry that comes back does
// so at once, as the bin may make no other call on its path.
function listed(folder: string): void {
  if (turns.kind !== 'back') {
    if (state === 'waiting') state = 'armed';
    return;
  }
  lists += 1;
  if (lists !== turns.list) return;
  const at = join(folder, basename(path));
  fs.rmSync(at, { recursive: true });
  fs.renameSync(aside, at);
}

type Call = (...args: never[]) => unknown;

const looking = {
  apply: async (call: Call, self: unknown, args: readonly unknown[]) => {
    meet(args[0], false);
    const got: unknown = await Reflect.apply(call, self, args);
    return got;
  },
};
const opening = {
  apply: async (call: Call, self: unknown, args: readonly unknown[]) => {
    meet(args[0], true);
    const got: unknown = await Reflect.apply(call, self, args);
    if (after !== undefined && isAt(args[0], after)) listed(String(args[0]));
    return got;
  },
};

export const access = new Proxy(promises.access, looking);
export const lstat = new Proxy(promises.lstat, looking);
export const stat = new Proxy(promises.stat, looking);
export const open = new Proxy(promises.open, opening);
export const readFile = new Proxy(promises.readFile, opening);
export const readdir = new Proxy(promises.readdir, opening);
