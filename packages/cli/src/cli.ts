import { startDatasets } from './datasets-command.ts';

// The start of the bin. The program of `datasets` takes the place of this
// process, so it starts before the other commands load. Their dependencies
// import node:process, which opens stdout: Node makes a pipe that it opens
// non-blocking, and it would stay so for that program and for each one that
// writes to the pipe after it.
export async function cli(argv: readonly string[]): Promise<void> {
  const [command, ...args] = argv;
  if (command === 'datasets') {
    startDatasets(args);
    return;
  }
  const { runCommand } = await import('./commands.ts');
  await runCommand(argv);
}

if (import.meta.main) await cli(process.argv.slice(2));
