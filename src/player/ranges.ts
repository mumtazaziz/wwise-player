/** Start, and where the next thing starts. */
export type Range = readonly [start: number, end: number];

/** Adds a range to sorted ranges, and joins the ones that touch. */
export function addRange(ranges: readonly Range[], [start, end]: Range): readonly Range[] {
  const before = ranges.filter((range) => range[1] < start);
  const after = ranges.filter((range) => range[0] > end);
  const touching = ranges.slice(before.length, ranges.length - after.length);
  const joined: Range = [
    Math.min(start, ...touching.map((range) => range[0])),
    Math.max(end, ...touching.map((range) => range[1])),
  ];
  return [...before, joined, ...after];
}
