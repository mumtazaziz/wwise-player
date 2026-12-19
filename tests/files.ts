/** Makes small Wwise files, so that the tests need none from a real game. */

import { asciiBytes, type Bytes, concat } from "../src/wwise/bytes.ts";

type Field = readonly [size: 1 | 2 | 4 | 8, value: number | bigint];

/** Little-endian numbers, one after the other. */
export function pack(...fields: readonly Field[]): Bytes {
  return concat(
    fields.map(([size, value]) => {
      const bytes = new Uint8Array(8);
      new DataView(bytes.buffer).setBigUint64(0, BigInt.asUintN(64, BigInt(value)), true);
      return bytes.subarray(0, size);
    }),
  );
}

export function chunk(id: string, ...parts: readonly Uint8Array[]): Bytes {
  const payload = concat(parts);
  return concat([asciiBytes(id), pack([4, payload.length]), payload]);
}

export interface WemOptions {
  readonly tag: number;
  readonly channels?: number;
  readonly bits?: number;
  readonly blockAlign?: number;
  /** Goes after the first 24 bytes of the "fmt " chunk */
  readonly extra?: Uint8Array;
  readonly seek?: Uint8Array;
  readonly samplesPerBlock?: number;
  readonly data: Uint8Array;
}

export function makeWem(options: WemOptions): Bytes {
  const { tag, channels = 1, bits = 16, data, extra = new Uint8Array(0) } = options;
  const speakerMask = { 1: 0x4, 2: 0x3, 6: 0x60f }[channels] ?? 0;
  const fmt = concat([
    pack([2, tag], [2, channels], [4, 48000], [4, 0], [2, options.blockAlign ?? 0], [2, bits]),
    pack([2, 6 + extra.length], [2, options.samplesPerBlock ?? 0]),
    pack([4, channels | (1 << 8) | (speakerMask << 12)]),
    extra,
  ]);
  return chunk(
    "RIFF",
    asciiBytes("WAVE"),
    chunk("fmt ", fmt),
    ...(options.seek ? [chunk("seek", options.seek)] : []),
    chunk("data", data),
  );
}

/** @param expected Whether the index has the fourth field, which newer versions add */
export function makeBank(media: ReadonlyMap<number, Uint8Array>, expected: boolean): Bytes {
  let offset = 0;
  const index = [...media].map(([id, { length }]) => {
    const entry = pack([4, id], [4, offset], [4, length]);
    offset += length;
    return expected ? concat([entry, pack([4, length])]) : entry;
  });
  return concat([
    chunk("BKHD", new Uint8Array(24)),
    ...(media.size > 0 ? [chunk("DIDX", ...index), chunk("DATA", ...media.values())] : []),
    chunk("HIRC", new Uint8Array(4)),
  ]);
}

export interface PackedFile {
  readonly id: number | bigint;
  readonly language: number;
  readonly data: Uint8Array;
}

const BLOCK_SIZE = 16;

/** Language 1 is called "english". */
export function makePackage(tables: {
  readonly banks?: readonly PackedFile[];
  readonly sounds?: readonly PackedFile[];
  readonly externals?: readonly PackedFile[];
}): Bytes {
  const { banks = [], sounds = [], externals = [] } = tables;
  const name = concat(Array.from("english\0", (c) => pack([2, c.charCodeAt(0)])));
  const languages = concat([pack([4, 1], [4, 12], [4, 1]), name]);
  const getTableSize = (files: readonly PackedFile[], entrySize: number) =>
    4 + files.length * entrySize;
  const sizes = [getTableSize(banks, 20), getTableSize(sounds, 20), getTableSize(externals, 24)];
  const headerSize = 28 + languages.length + sizes.reduce((sum, size) => sum + size, 0);

  const payload: Uint8Array[] = [];
  let block = Math.ceil(headerSize / BLOCK_SIZE);
  payload.push(new Uint8Array(block * BLOCK_SIZE - headerSize));
  const makeTable = (files: readonly PackedFile[], idSize: 4 | 8) =>
    concat([
      pack([4, files.length]),
      ...files.map(({ id, language, data }) => {
        const start = block;
        const blocks = Math.ceil(data.length / BLOCK_SIZE);
        block += blocks;
        payload.push(data, new Uint8Array(blocks * BLOCK_SIZE - data.length));
        return pack([idSize, id], [4, BLOCK_SIZE], [4, data.length], [4, start], [4, language]);
      }),
    ]);

  return concat([
    asciiBytes("AKPK"),
    pack([4, headerSize - 8], [4, 1], [4, languages.length]),
    pack([4, sizes[0]], [4, sizes[1]], [4, sizes[2]]),
    languages,
    makeTable(banks, 4),
    makeTable(sounds, 4),
    makeTable(externals, 8),
    ...payload,
  ]);
}

/** Makes one page of an Ogg file. It has no checksum. */
export function makeOggPage(
  flags: number,
  granule: number,
  lacing: readonly number[],
  body: Uint8Array,
): Bytes {
  const header = pack([1, 0], [1, flags], [8, granule], [4, 7], [4, 0], [4, 0], [1, lacing.length]);
  return concat([asciiBytes("OggS"), header, Uint8Array.from(lacing), body]);
}
