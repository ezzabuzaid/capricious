const grace = 1000;

/**
 * Called before the work. The function that it returns is called after the
 * work, and ends a process that something still keeps alive, such as a server
 * or a pool that a declaration opened. The timer holds nothing open itself, so
 * a process with nothing left ends at once.
 */
export function watchForLeftovers(): () => void {
  // The first use opens stdout and stderr, which stay open to the end.
  process.stdout.write('');
  process.stderr.write('');
  const standard = process.getActiveResourcesInfo();
  return () => {
    setTimeout(() => {
      const left = process.getActiveResourcesInfo();
      for (const resource of standard) {
        const at = left.indexOf(resource);
        if (at !== -1) left.splice(at, 1);
      }
      const names =
        left.length === 0 ? 'a resource with no name' : left.join(', ');
      endProcess(
        `the work is done, and the process ends with this still open: ${names}`,
      );
    }, grace).unref();
  };
}

/**
 * Ends the process with its exit code, after the text is on stderr.
 * process.exit cuts a write to a pipe, so it waits for both streams.
 */
export function endProcess(text: string): void {
  process.stdout.write('', () => {
    process.stderr.write(`capricious-datasets: ${text}\n`, () =>
      process.exit(),
    );
  });
}
