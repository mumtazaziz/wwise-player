import type { Bytes } from "./bytes.ts";
import { WwiseError } from "./errors.ts";

/** Reads bits the way Vorbis packs them: lowest bit of each byte first. */
export class BitReader {
  readonly bytes: Uint8Array;
  position = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  /**
   * @param count At most 32
   * @returns Unsigned
   */
  read(count: number): number {
    if (this.position + count > this.bytes.length * 8)
      throw new WwiseError({ message: "The Vorbis setup packet ends too early." });
    let value = 0;
    for (let i = 0; i < count; i++, this.position++) {
      if ((this.bytes[this.position >> 3] >> (this.position & 7)) & 1) value += 2 ** i;
    }
    return value;
  }
}

export class BitWriter {
  readonly bytes: number[] = [];
  position = 0;

  /** @param count At most 32 */
  write(value: number, count: number) {
    for (let i = 0; i < count; i++, this.position++) {
      if ((this.position & 7) === 0) this.bytes.push(0);
      if (Math.floor(value / 2 ** i) % 2 === 1)
        this.bytes[this.position >> 3] |= 1 << (this.position & 7);
    }
  }

  finish(): Bytes {
    return new Uint8Array(this.bytes);
  }
}

/**
 * Copies a field from the WEM to the output, and returns it.
 *
 * @param outputCount If Xiph's field is wider
 */
export function copyBits(
  input: BitReader,
  output: BitWriter,
  count: number,
  outputCount: number = count,
): number {
  const value = input.read(count);
  output.write(value, outputCount);
  return value;
}

/** The number of bits needed to write a value, called ilog in the Vorbis specification. */
export function bitLength(value: number): number {
  return value > 0 ? 32 - Math.clz32(value) : 0;
}
