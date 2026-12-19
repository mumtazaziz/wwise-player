/**
 * Decodes ADPCM a piece at a time, and writes it to fragmented MP4.
 *
 * Media Source Extensions take no plain samples in any container. But they take FLAC in MP4, which
 * can hold samples as they are.
 */

import { ADPCM_BLOCK_SAMPLES, ADPCM_BLOCK_SIZE, decodeAdpcm } from "./adpcm.ts";
import { asciiBytes, type Bytes, concat } from "./bytes.ts";
import { WwiseError } from "./errors.ts";
import { FLAC_FRAME_SAMPLES, FLAC_MAX_CHANNELS, makeFlacFrame, makeStreamInfo } from "./flac.ts";
import type { SoundPieces } from "./pieces.ts";
import type { AdpcmSound } from "./sound.ts";

const TRACK_ID = 1;
/** Leaves a picture as it is. Sounds have to have it too. */
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
const LANGUAGE_UNDETERMINED = 0x55c4;

const u16 = (...values: number[]): Bytes =>
  Uint8Array.from(values.flatMap((value) => [value >> 8, value & 0xff]));
const u32 = (...values: number[]): Bytes =>
  Uint8Array.from(values.flatMap((v) => [v >>> 24, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]));

function box(type: string, ...payload: Bytes[]): Bytes {
  const size = payload.reduce((sum, part) => sum + part.length, 8);
  return concat([u32(size), asciiBytes(type), ...payload]);
}

/** A box that starts with a version and flags. */
const fullBox = (type: string, version: number, flags: number, ...payload: Bytes[]) =>
  box(type, u32(version * 2 ** 24 + flags), ...payload);

function makeStart({ format, totalSamples }: AdpcmSound): Bytes {
  const { channels, sampleRate } = format;
  const streamInfo = makeStreamInfo(format, totalSamples);
  const sampleEntry = box(
    "fLaC",
    u16(0, 0, 0, 1), // Reserved, then the only data reference
    u32(0, 0),
    u16(channels, 16, 0, 0),
    u32(sampleRate < 0x10000 ? sampleRate * 0x10000 : 0), // Players take it from STREAMINFO
    fullBox("dfLa", 0, 0, u32(0x80000000 + streamInfo.length), streamInfo), // The last block, type 0
  );
  const sampleTable = box(
    "stbl",
    fullBox("stsd", 0, 0, u32(1), sampleEntry),
    // Empty, because the samples are in the fragments
    fullBox("stts", 0, 0, u32(0)),
    fullBox("stsc", 0, 0, u32(0)),
    fullBox("stsz", 0, 0, u32(0, 0)),
    fullBox("stco", 0, 0, u32(0)),
  );
  const media = box(
    "mdia",
    fullBox("mdhd", 0, 0, u32(0, 0, sampleRate, 0), u16(LANGUAGE_UNDETERMINED, 0)),
    fullBox("hdlr", 0, 0, u32(0), asciiBytes("soun"), u32(0, 0, 0), Uint8Array.of(0)),
    box(
      "minf",
      fullBox("smhd", 0, 0, u32(0)),
      box("dinf", fullBox("dref", 0, 0, u32(1), fullBox("url ", 0, 1))), // In this file
      sampleTable,
    ),
  );
  return concat([
    box("ftyp", asciiBytes("iso5"), u32(0), asciiBytes("iso5mp41")),
    box(
      "moov",
      fullBox(
        "mvhd",
        0,
        0,
        u32(0, 0, sampleRate, 0, 0x10000), // Times, rate and length, then the speed
        u16(0x100, 0), // Volume
        u32(0, 0, ...MATRIX, 0, 0, 0, 0, 0, 0, TRACK_ID + 1),
      ),
      box(
        "trak",
        fullBox(
          "tkhd",
          0,
          7, // Enabled, and used everywhere
          u32(0, 0, TRACK_ID, 0, 0, 0, 0),
          u16(0, 0, 0x100, 0),
          u32(...MATRIX, 0, 0),
        ),
        media,
      ),
      box("mvex", fullBox("trex", 0, 0, u32(TRACK_ID, 1, 0, 0, 0))),
    ),
  ]);
}

function makeSegment(sound: AdpcmSound, first: number, last: number): Bytes {
  const { codec, data, format, totalSamples } = sound;
  const { channels } = format;
  const start = first * FLAC_FRAME_SAMPLES;
  const count = Math.min(last * FLAC_FRAME_SAMPLES, totalSamples) - start;
  // Frames start with a block, because they have a whole number of them
  const blockAlign = channels * ADPCM_BLOCK_SIZE;
  const offset = (start / ADPCM_BLOCK_SAMPLES) * blockAlign;
  const size = Math.ceil(count / ADPCM_BLOCK_SAMPLES) * blockAlign;
  const blocks = new DataView(data.buffer, data.byteOffset + offset, size);
  const samples = decodeAdpcm(codec, blocks, channels, count);

  const frames: Bytes[] = [];
  const table: number[] = []; // Length and size of each frame
  for (let i = first; i < last; i++) {
    const from = (i - first) * FLAC_FRAME_SAMPLES * channels;
    const part = samples.subarray(from, from + FLAC_FRAME_SAMPLES * channels);
    const frame = makeFlacFrame(part, channels, i);
    frames.push(frame);
    table.push(part.length / channels, frame.length);
  }

  const makeFragment = (dataOffset: number) =>
    box(
      "moof",
      fullBox("mfhd", 0, 0, u32(first + 1)),
      box(
        "traf",
        fullBox("tfhd", 0, 0x20000, u32(TRACK_ID)), // Offsets count from the moof box
        fullBox("tfdt", 0, 0, u32(start)),
        // Has the data offset, and the length and size of each frame
        fullBox("trun", 0, 0x301, u32(frames.length, dataOffset, ...table)),
      ),
    );
  const fragment = makeFragment(makeFragment(0).length + 8);
  return concat([fragment, box("mdat", ...frames)]);
}

/** Decodes ADPCM for playback. Nothing is decoded before it is needed. */
export function decodeToPieces(sound: AdpcmSound): SoundPieces {
  const { channels, sampleRate } = sound.format;
  if (channels > FLAC_MAX_CHANNELS) {
    throw new WwiseError({
      message: `ADPCM with more than ${FLAC_MAX_CHANNELS} channels can't be played here, but you can still download it.`,
    });
  }
  const frameCount = Math.ceil(sound.totalSamples / FLAC_FRAME_SAMPLES);
  const segmentFrames = Math.ceil(sampleRate / FLAC_FRAME_SAMPLES);
  return {
    mimeType: 'audio/mp4; codecs="flac"',
    frameCount,
    makeStart: () => makeStart(sound),
    getSegmentEnd: (first) => Math.min(first + segmentFrames, frameCount),
    makeSegment: (first, last) => makeSegment(sound, first, last),
    getFrameAt: (seconds) =>
      Math.min(Math.floor((seconds * sampleRate) / FLAC_FRAME_SAMPLES), frameCount - 1),
  };
}
