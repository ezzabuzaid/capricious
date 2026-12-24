/** The date, or the date with the first number from 2 that no frozen release has. */
export function nameRelease(date: string, frozen: readonly string[]): string {
  let name = date;
  for (let number = 2; frozen.includes(name); number += 1)
    name = `${date}.${number}`;
  return name;
}
