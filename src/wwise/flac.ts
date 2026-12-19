/**
 * Writes samples as FLAC, without compressing them. FLAC allows that, so this needs no encoder: just
 * a header, the samples, and checksums.
 */

import type { Bytes } from "./bytes.ts";
import type { WemFormat } from "./sound.ts";

/** Samples per channel in each frame, except for the last one, which can be shorter. */
export const FLAC_FRAME_SAMPLES = 4096;
export const FLAC_MAX_CHANNELS = 8;

const BITS_PER_SAMPLE = 16;
/** A subframe with uncompressed samples. */
const VERBATIM = 1 << 1;

/** For checksums that start at the highest bit. */
const makeCrcTable = (bits: 8 | 16, polynomial: number) =>
  Uint16Array.from({ length: 256 }, (_, i) => {
    let value = i << (bits - 8);
    for (let bit = 0; bit < 8; bit++)
      value = (value << 1) ^ ((value >> (bits - 1)) & 1 ? polynomial : 0);
    return value & (2 ** bits - 1);
  });

const CRC8_TABLE = makeCrcTable(8, 0x07);
const CRC16_TABLE = makeCrcTable(16, 0x8005);

function crc8(bytes: Bytes): number {
  let value = 0;
  for (let i = 0; i < bytes.length; i++) value = CRC8_TABLE[value ^ bytes[i]];
  return value;
}

function crc16(bytes: Bytes): number {
  let value = 0;
  for (let i = 0; i < bytes.length; i++)
    value = ((value << 8) & 0xffff) ^ CRC16_TABLE[(value >> 8) ^ bytes[i]];
  return value;
}

/** Writes a number like UTF-8 writes a character, but up to 31 bits. */
function codedNumber(value: number): number[] {
  if (value < 0x80) return [value];
  const bytes: number[] = [];
  let firstBits = 6;
  while (value >= 2 ** firstBits) {
    bytes.unshift(0x80 | (value & 0x3f));
    value >>= 6;
    firstBits--;
  }
  return [((0xff << (firstBits + 1)) & 0xff) | value, ...bytes];
}

/** Writes the STREAMINFO block, which says what all frames have in common. */
export function makeStreamInfo({ channels, sampleRate }: WemFormat, totalSamples: number): Bytes {
  const info = new Uint8Array(34); // Ends with an MD5 of the samples: 0 if it is not known
  const view = new DataView(info.buffer);
  view.setUint16(0, FLAC_FRAME_SAMPLES);
  view.setUint16(2, FLAC_FRAME_SAMPLES);
  // 20 bits for the rate, 3 for the channels, 5 for the sample size, and 36 for the length
  view.setUint32(10, sampleRate * 2 ** 12 + ((channels - 1) << 9) + ((BITS_PER_SAMPLE - 1) << 4));
  view.setUint32(14, totalSamples);
  return info;
}

/**
 * @param samples Interleaved
 * @param index Of the frame in the sound
 */
export function makeFlacFrame(samples: Int16Array, channels: number, index: number): Bytes {
  const count = samples.length / channels;
  const header = Uint8Array.of(
    0xff,
    0xf8, // All frames have the same length
    0x70, // The length is at the end of the header, and the rate in STREAMINFO
    ((channels - 1) << 4) | (4 << 1), // 16 bits
    ...codedNumber(index),
    (count - 1) >> 8,
    (count - 1) & 0xff,
  );
  const frame = new Uint8Array(header.length + 1 + channels * (1 + count * 2) + 2);
  frame.set(header);
  frame[header.length] = crc8(header);
  let offset = header.length + 1;
  for (let channel = 0; channel < channels; channel++) {
    frame[offset++] = VERBATIM;
    for (let i = channel; i < samples.length; i += channels) {
      frame[offset++] = samples[i] >> 8;
      frame[offset++] = samples[i];
    }
  }
  const checksum = crc16(frame.subarray(0, offset));
  frame[offset] = checksum >> 8;
  frame[offset + 1] = checksum;
  return frame;
}
