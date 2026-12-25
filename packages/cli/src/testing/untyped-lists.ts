// A bin that a test starts loads this module with --import: the list of each
// folder gives its entries without their types, as readdir(3) allows a disk to.
// The change is below node:fs, so the bin meets what Node itself makes of such a
// list.
declare global {
  namespace NodeJS {
    interface Process {
      binding(name: 'fs'): {
        readdir: (...args: readonly unknown[]) => unknown;
      };
    }
  }
}

const unknownType = 0;

const disk = process.binding('fs');
disk.readdir = new Proxy(disk.readdir, {
  apply: async (list, self, args) => {
    const got: unknown = await Reflect.apply(list, self, args);
    // The names and, when the caller asked for them, the types.
    if (Array.isArray(got) && Array.isArray(got[1])) got[1].fill(unknownType);
    return got;
  },
});

export {};
