import { registerHooks } from 'node:module';

// A bin that a test starts loads this module with --import: each of its modules
// that imports node:fs/promises gets faulty-fs.ts in its place, so the bin
// meets the fault as one of its disk, and no test shares a process with it.
const faulty = new URL('./faulty-fs.ts', import.meta.url).href;

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === 'node:fs/promises' && context.parentURL !== faulty
      ? { url: faulty, shortCircuit: true }
      : next(specifier, context),
});
