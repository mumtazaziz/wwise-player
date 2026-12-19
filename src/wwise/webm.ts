/**
 * Writes the packets of a sound to WebM, a piece at a time.
 *
 * Ogg is not a registered format for Media Source Extensions, and Chromium rejects it there. WebM
 * is, and holds the same packets.
 */

import { asciiBytes, type Bytes, concat } from "./bytes.ts";
import type { SoundPieces } from "./pieces.ts";
import type { PacketSound } from "./sound.ts";

const EBML = {
  HEADER: 0x1a45dfa3,
  VERSION: 0x4286,
  READ_VERSION: 0x42f7,
  MAX_ID_LENGTH: 0x42f2,
  MAX_SIZE_LENGTH: 0x42f3,
  DOC_TYPE: 0x4282,
  DOC_TYPE_VERSION: 0x4287,
  DOC_TYPE_READ_VERSION: 0x4285,
  SEGMENT: 0x18538067,
  INFO: 0x1549a966,
  TIMESTAMP_SCALE: 0x2ad7b1,
  DURATION: 0x4489,
  MUXING_APP: 0x4d80,
  WRITING_APP: 0x5741,
  TRACKS: 0x1654ae6b,
  TRACK_ENTRY: 0xae,
  TRACK_NUMBER: 0xd7,
  TRACK_UID: 0x73c5,
  TRACK_TYPE: 0x83,
  FLAG_LACING: 0x9c,
  CODEC_ID: 0x86,
  CODEC_PRIVATE: 0x63a2,
  CODEC_DELAY: 0x56aa,
  SEEK_PRE_ROLL: 0x56bb,
  AUDIO: 0xe1,
  SAMPLING_FREQUENCY: 0xb5,
  CHANNELS: 0x9f,
  CLUSTER: 0x1f43b675,
  TIMESTAMP: 0xe7,
  SIMPLE_BLOCK: 0xa3,
  BLOCK_GROUP: 0xa0,
  BLOCK: 0xa1,
  BLOCK_DURATION: 0x9b,
  DISCARD_PADDING: 0x75a2,
};

const TRACK_TYPE_AUDIO = 2;
const KEYFRAME = 0x80;

/** Big-endian, in as few bytes as possible. */
function uintBytes(value: number): Bytes {
  const bytes = [];
  do {
    bytes.unshift(value % 256);
    value = Math.floor(value / 256);
  } while (value > 0);
  return Uint8Array.from(bytes);
}

function floatBytes(value: number): Bytes {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value);
  return bytes;
}

/** Signed and big-endian, in 4 bytes. */
function intBytes(value: number): Bytes {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value);
  return bytes;
}

/** Writes an EBML element. */
function element(id: number, ...payload: Bytes[]): Bytes {
  const size = payload.reduce((sum, part) => sum + part.length, 0);
  const sizeBytes = new Uint8Array(4); // Enough for 256 MiB
  new DataView(sizeBytes.buffer).setUint32(0, 0x10000000 + size);
  return concat([uintBytes(id), sizeBytes, ...payload]);
}

/** Sample position to WebM time, which this muxer keeps in milliseconds. */
function toMilliseconds(sound: PacketSound, sample: number): number {
  return Math.round((sample * 1000) / sound.format.sampleRate);
}

/**
 * When a packet's block is, in milliseconds.
 *
 * The first Vorbis packet produces nothing, so the first two both start at 0. Media Source
 * Extensions keep only one packet per timestamp, though, and the second can't be decoded without
 * the first. So the second is moved by the smallest step. Decoders count samples from the first
 * packet, so this doesn't change when the sound plays.
 */
function packetTime(sound: PacketSound, index: number): number {
  const time = toMilliseconds(sound, sound.packets.starts[index]);
  return sound.codec === "vorbis" && index === 1 ? time + 1 : time;
}

/** Everything before the first cluster. */
export function muxInit(sound: PacketSound): Bytes {
  const nanoseconds = (samples: number) => Math.round((samples * 1e9) / sound.format.sampleRate);
  const isOpus = sound.codec !== "vorbis";

  return concat([
    element(
      EBML.HEADER,
      element(EBML.VERSION, uintBytes(1)),
      element(EBML.READ_VERSION, uintBytes(1)),
      element(EBML.MAX_ID_LENGTH, uintBytes(4)),
      element(EBML.MAX_SIZE_LENGTH, uintBytes(8)),
      element(EBML.DOC_TYPE, asciiBytes("webm")),
      element(EBML.DOC_TYPE_VERSION, uintBytes(4)),
      element(EBML.DOC_TYPE_READ_VERSION, uintBytes(2)),
    ),
    uintBytes(EBML.SEGMENT),
    Uint8Array.of(0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff), // Unknown size: clusters follow as they are made
    element(
      EBML.INFO,
      element(EBML.TIMESTAMP_SCALE, uintBytes(1_000_000)),
      element(EBML.DURATION, floatBytes(sound.duration * 1000)),
      element(EBML.MUXING_APP, asciiBytes("wwise-player")),
      element(EBML.WRITING_APP, asciiBytes("wwise-player")),
    ),
    element(
      EBML.TRACKS,
      element(
        EBML.TRACK_ENTRY,
        element(EBML.TRACK_NUMBER, uintBytes(1)),
        element(EBML.TRACK_UID, uintBytes(1)),
        element(EBML.TRACK_TYPE, uintBytes(TRACK_TYPE_AUDIO)),
        element(EBML.FLAG_LACING, uintBytes(0)),
        element(EBML.CODEC_ID, asciiBytes(isOpus ? "A_OPUS" : "A_VORBIS")),
        element(EBML.CODEC_PRIVATE, sound.codecPrivate),
        ...(isOpus
          ? [
              element(EBML.CODEC_DELAY, uintBytes(nanoseconds(sound.codecDelay))),
              element(EBML.SEEK_PRE_ROLL, uintBytes(80_000_000)),
            ]
          : []),
        element(
          EBML.AUDIO,
          element(EBML.SAMPLING_FREQUENCY, floatBytes(sound.format.sampleRate)),
          element(EBML.CHANNELS, uintBytes(sound.format.channels)),
        ),
      ),
    ),
  ]);
}

/**
 * Where a cluster that starts at a packet should end: about a second later.
 *
 * @returns Index after the last packet
 */
export function clusterEnd(sound: PacketSound, first: number): number {
  const { starts, count } = sound.packets;
  let last = first + 1;
  while (last < count && starts[last] < starts[first] + sound.format.sampleRate) last++;
  return last;
}

/** Writes the packets from first to last - 1 as one cluster. */
export function muxCluster(sound: PacketSound, first: number, last: number): Bytes {
  const { count, end } = sound.packets;
  const clusterTime = packetTime(sound, first);
  const parts = [element(EBML.TIMESTAMP, uintBytes(clusterTime))];

  for (let i = first; i < last; i++) {
    const time = packetTime(sound, i);
    const relative = time - clusterTime;
    const packet = sound.getPacket(i);
    const excess = end - sound.codecDelay - sound.totalSamples;
    if (i === count - 1 && excess > 0) {
      // The last packet decodes to more samples than the sound has
      parts.push(
        element(
          EBML.BLOCK_GROUP,
          element(EBML.BLOCK, Uint8Array.of(0x81, relative >> 8, relative & 0xff, 0), packet),
          element(
            EBML.BLOCK_DURATION,
            uintBytes(Math.max(0, toMilliseconds(sound, end - excess) - time)),
          ),
          element(
            EBML.DISCARD_PADDING,
            intBytes(Math.round((excess * 1e9) / sound.format.sampleRate)),
          ),
        ),
      );
    } else {
      parts.push(
        element(
          EBML.SIMPLE_BLOCK,
          Uint8Array.of(0x81, relative >> 8, relative & 0xff, KEYFRAME),
          packet,
        ),
      );
    }
  }
  return element(EBML.CLUSTER, ...parts);
}

/** The packet to start from so that the sound is right at a given time. */
export function packetAtTime(sound: PacketSound, seconds: number): number {
  const sample = Math.max(0, seconds - sound.preRoll) * sound.format.sampleRate;
  const { starts } = sound.packets;
  let low = 0;
  let high = sound.packets.count - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= sample) low = middle;
    else high = middle - 1;
  }
  // The first two Vorbis packets both start at 0, and the second needs the first
  return low === 1 && starts[1] === 0 ? 0 : low;
}

/** Remuxes the packets for playback. Nothing is remuxed before it is needed. */
export function remuxToPieces(sound: PacketSound): SoundPieces {
  return {
    mimeType: sound.mimeType,
    frameCount: sound.packets.count,
    makeStart: () => muxInit(sound),
    getSegmentEnd: (first) => clusterEnd(sound, first),
    makeSegment: (first, last) => muxCluster(sound, first, last),
    getFrameAt: (seconds) => packetAtTime(sound, seconds),
  };
}
