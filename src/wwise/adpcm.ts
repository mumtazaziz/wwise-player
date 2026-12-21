/**
 * The two ADPCM codecs of Wwise. Both store blocks of 64 samples in 36 bytes per channel: a few
 * bytes of state, then 4 bits per sample. In a block, the channels come one after the other.
 */

export const ADPCM_BLOCK_SIZE = 36;
export const ADPCM_BLOCK_SAMPLES = 64;

/** Decodes the block at an offset to every `stride`-th item of the output, from `start`. */
type BlockDecoder = (
  data: DataView,
  offset: number,
  output: Int16Array,
  start: number,
  stride: number,
) => void;

const clamp16 = (value: number) => Math.max(-32768, Math.min(32767, value));

/** The code at a position, low half of each byte first. */
const readCode = (data: DataView, offset: number, index: number) =>
  (data.getUint8(offset + (index >> 1)) >> ((index & 1) * 4)) & 15;

// ---------------------------------------------------------------- PTADPCM

const PTADPCM_LEVELS = 12;
/** How much codes 0 to 7 subtract on level 1. Codes 15 to 8 add the same. Each level doubles it. */
const PTADPCM_STEPS = [28, 20, 14, 10, 7, 5, 3, 1];
/** The level after codes 0 to 7, and 15 to 8, on level 1. */
const PTADPCM_NEXT_LEVELS = [3, 3, 2, 2, 1, 1, 1, 0];

/** The same values as PtADPCM::DifferenceTbl of the runtime, by level * 16 + code. */
const PTADPCM_TABLE = Array.from({ length: PTADPCM_LEVELS * 16 }, (_, i) => {
  const level = i >> 4;
  const code = i & 15;
  const step = code < 8 ? code : 15 - code;
  const size = Math.floor(PTADPCM_STEPS[step]! * 2 ** (level - 1));
  return {
    difference: code < 8 ? -size : size,
    level: Math.max(0, Math.min(PTADPCM_LEVELS - 1, PTADPCM_NEXT_LEVELS[step]! + level - 1)),
  };
});

/** Predicts each sample on a line through the two before it. */
const decodePtadpcmBlock: BlockDecoder = (data, offset, output, start, stride) => {
  let previous = data.getInt16(offset, true);
  let current = data.getInt16(offset + 2, true);
  let level = Math.min(data.getUint8(offset + 4), PTADPCM_LEVELS - 1);
  output[start] = previous;
  output[start + stride] = current;
  for (let i = 2; i < ADPCM_BLOCK_SAMPLES; i++) {
    const entry = PTADPCM_TABLE[level * 16 + readCode(data, offset + 5, i - 2)]!;
    const next = clamp16(2 * current - previous + entry.difference);
    level = entry.level;
    previous = current;
    current = next;
    output[start + i * stride] = next;
  }
};

// ---------------------------------------------------------------- IMA

const IMA_STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73,
  80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494,
  544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499,
  2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487,
  12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
const IMA_NEXT_STEPS = [-1, -1, -1, -1, 2, 4, 6, 8];

const decodeImaBlock: BlockDecoder = (data, offset, output, start, stride) => {
  let sample = data.getInt16(offset, true);
  let step = Math.min(data.getUint8(offset + 2), IMA_STEPS.length - 1);
  output[start] = sample;
  for (let i = 1; i < ADPCM_BLOCK_SAMPLES; i++) {
    const code = readCode(data, offset + 4, i - 1);
    const size = Math.trunc((IMA_STEPS[step]! * (2 * (code & 7) + 1)) / 8);
    sample = clamp16(code & 8 ? sample - size : sample + size);
    step = Math.max(0, Math.min(IMA_STEPS.length - 1, step + IMA_NEXT_STEPS[code & 7]!));
    output[start + i * stride] = sample;
  }
};

// ---------------------------------------------------------------- Whole sounds

/**
 * Decodes all whole blocks to interleaved samples.
 *
 * @param frames How many samples per channel to keep: the last block is padded
 */
export function decodeAdpcm(
  codec: "ptadpcm" | "ima",
  data: DataView,
  channels: number,
  frames: number,
): Int16Array<ArrayBuffer> {
  const decodeBlock = codec === "ptadpcm" ? decodePtadpcmBlock : decodeImaBlock;
  const blocks = Math.floor(data.byteLength / (channels * ADPCM_BLOCK_SIZE));
  const output = new Int16Array(blocks * ADPCM_BLOCK_SAMPLES * channels);
  for (let i = 0; i < blocks * channels; i++) {
    const block = Math.floor(i / channels);
    const start = block * ADPCM_BLOCK_SAMPLES * channels + (i % channels);
    decodeBlock(data, i * ADPCM_BLOCK_SIZE, output, start, channels);
  }
  return output.subarray(0, frames * channels);
}
