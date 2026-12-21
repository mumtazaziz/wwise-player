/**
 * Makes src/wwise/codebooks.bin from the source code of aoTuV, a variant of the Vorbis encoder.
 *
 * Wwise numbers the codebooks of aoTuV beta 6.03 in the order of three of its header files. To run
 * this, unpack https://ao-yumi.github.io/aotuv_web/source_code/libvorbis-aotuv_b6.03.tar.bz2
 * (SHA-256 95455420f07e4b3abdf32bda9f5921e9ed3f1afdc3739098dc090150a42fd7fd), then:
 *
 *     vpx scripts/make-codebooks.ts <the unpacked folder>
 *
 * The file is a little-endian u16 count of codebooks, then the u16 size of each, then the codebooks
 * themselves, each in Wwise's compact form: see unpackCodebooks in codebooks.ts. It is aoTuV's
 * code, under the license that this also copies to public/aotuv-license.txt.
 */
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { bitLength, BitWriter } from "../src/wwise/bits";
import type { Bytes } from "../src/wwise/bytes";

interface Codebook {
  readonly dimensions: number;
  readonly entries: number;
  /** In bits, of the codeword of each entry. 0 if the entry is unused */
  readonly lengths: readonly number[];
  readonly lookup: Lookup | null;
}

/** The vectors that the entries stand for. */
interface Lookup {
  /** In Vorbis's own 32-bit float format, like delta */
  readonly minimum: number;
  readonly delta: number;
  readonly valueBits: number;
  /** 0 or 1 */
  readonly cumulative: number;
  readonly values: readonly number[];
}

/** In Wwise's order. The fourth file, res_books_51.h, is for surround sound: Wwise leaves it out. */
const HEADERS = [
  "floor/floor_books.h",
  "uncoupled/res_books_uncoupled.h",
  "coupled/res_books_stereo.h",
];

/** Reads the static_codebook tables of a header, in order. */
function readCodebooks(source: string): Codebook[] {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const split = (list: string) =>
    list
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);

  const arrays = new Map<string, number[]>();
  for (const [, name = "", items = ""] of text.matchAll(
    /(?:long|char)\s+(\w+)\[\]\s*=\s*\{([^}]*)\}/g,
  ))
    arrays.set(name, split(items).map(Number));

  return Array.from(
    text.matchAll(/static_codebook\s+(\w+)\s*=\s*\{([^}]*)\}/g),
    ([, name, items = ""]) => {
      const fields = split(items).map((field) => field.replace(/^\([^)]*\)\s*/, "")); // Casts
      const number = (index: number) => Number(fields[index]);
      const entries = number(1);
      const lengths = arrays.get(fields[2] ?? "");
      const lookupType = number(3);
      const values = arrays.get(fields[8] ?? "");
      if (lengths?.length !== entries || lookupType > 1 || (lookupType === 1 && !values))
        throw new Error(`Cannot read the codebook ${name}.`);
      return {
        dimensions: number(0),
        entries,
        lengths,
        lookup:
          values && lookupType === 1
            ? {
                minimum: number(4),
                delta: number(5),
                valueBits: number(6),
                cumulative: number(7),
                values,
              }
            : null,
      };
    },
  );
}

/** Writes a codebook in Wwise's compact form: the reverse of expandCodebook in vorbis.ts. */
function packCodebook({ dimensions, entries, lengths, lookup }: Codebook): Bytes {
  const output = new BitWriter();
  output.write(dimensions, 4);
  output.write(entries, 14);

  const ordered = lengths.every(
    (length, i) => length > 0 && (i === 0 || length >= lengths[i - 1]!),
  );
  output.write(Number(ordered), 1);
  if (ordered) {
    // How many codewords there are of each length
    const [shortest = 0] = lengths;
    output.write(shortest - 1, 5);
    let entry = 0;
    for (let length = shortest; entry < entries; length++) {
      const count = lengths.filter((other) => other === length).length;
      output.write(count, bitLength(entries - entry));
      entry += count;
    }
  } else {
    const lengthBits = bitLength(Math.max(...lengths));
    const sparse = lengths.includes(0);
    output.write(lengthBits, 3);
    output.write(Number(sparse), 1);
    for (const length of lengths) {
      if (sparse) output.write(Number(length > 0), 1);
      if (length > 0) output.write(length - 1, lengthBits);
    }
  }

  output.write(Number(lookup !== null), 1);
  if (lookup) {
    output.write(lookup.minimum >>> 0, 32);
    output.write(lookup.delta >>> 0, 32);
    output.write(lookup.valueBits - 1, 4);
    output.write(lookup.cumulative, 1);
    for (const value of lookup.values) output.write(value, lookup.valueBits);
  }
  return output.finish();
}

const folder = process.argv[2];
if (!folder) throw new Error("Give the folder of the aoTuV source code.");

const codebooks = HEADERS.flatMap((header) =>
  readCodebooks(readFileSync(join(folder, "lib/books", header), "utf8")),
).map(packCodebook);
const head = Buffer.alloc(2 + codebooks.length * 2);
head.writeUInt16LE(codebooks.length, 0);
codebooks.forEach((codebook, i) => head.writeUInt16LE(codebook.length, 2 + i * 2));
writeFileSync(
  join(import.meta.dirname, "../src/wwise/codebooks.bin"),
  Buffer.concat([head, ...codebooks]),
);
copyFileSync(join(folder, "COPYING"), join(import.meta.dirname, "../public/aotuv-license.txt"));
console.log(`Wrote ${codebooks.length} codebooks.`);
