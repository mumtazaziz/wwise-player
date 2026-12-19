import { expect, test } from "vite-plus/test";
import { addRange, type Range } from "../src/player/ranges.ts";

test.each<[string, Range, Range[]]>([
  [
    "before",
    [0, 1],
    [
      [0, 1],
      [2, 4],
      [6, 8],
    ],
  ],
  [
    "between",
    [4.5, 5],
    [
      [2, 4],
      [4.5, 5],
      [6, 8],
    ],
  ],
  [
    "touching one",
    [4, 5],
    [
      [2, 5],
      [6, 8],
    ],
  ],
  ["touching both", [4, 6], [[2, 8]]],
  [
    "inside",
    [3, 4],
    [
      [2, 4],
      [6, 8],
    ],
  ],
  ["around", [1, 9], [[1, 9]]],
])("adds a range %s", (_, range, expected) => {
  expect(
    addRange(
      [
        [2, 4],
        [6, 8],
      ],
      range,
    ),
  ).toEqual(expected);
});
