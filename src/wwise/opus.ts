import { asciiBytes, type Bytes } from "./bytes.ts";
import { WwiseError } from "./errors.ts";
import type { PacketSound, WemFile, WemFormat } from "./sound.ts";

/** Opus always decodes to 48 kHz. */
export const OPUS_RATE = 48000;

const OPUS_FORMAT_SIZE = 36;

/** Coupled streams and channel mapping of mapping family 1, by channel count. */
const OPUS_SURROUND: Readonly<Record<number, { coupled: number; mapping: number[] }>> = {
  3: { coupled: 1, mapping: [0, 2, 1] },
  4: { coupled: 2, mapping: [0, 1, 2, 3] },
  5: { coupled: 2, mapping: [0, 4, 1, 2, 3] },
  6: { coupled: 2, mapping: [0, 4, 1, 2, 3, 5] },
  8: { coupled: 3, mapping: [0, 6, 1, 2, 3, 4, 5, 7] },
};

/** Opus packets are stored as they are. Only their sizes and the OpusHead are elsewhere. */
export function openOpus(file: WemFile): PacketSound {
  const { format, fmt, seek, data } = file;
  if (fmt.byteLength < OPUS_FORMAT_SIZE || format.samplesPerBlock === 0)
    throw new WwiseError({ message: "The Opus fmt chunk is not valid." });
  if (!seek)
    throw new WwiseError({
      message: "The seek chunk is missing, so the Opus packets cannot be told apart.",
    });

  const statedSamples = fmt.getUint32(24, true);
  const statedPackets = fmt.getUint32(28, true);
  const codecDelay = fmt.getUint16(32, true);
  const mappingFamily = fmt.getUint8(35);

  const limit = Math.min(statedPackets, seek.byteLength >> 1);
  const offsets = new Uint32Array(limit);
  const sizes = new Uint32Array(limit);
  const starts = new Float64Array(limit);
  let count = 0;
  for (let offset = 0; count < limit; count++) {
    const size = seek.getUint16(count * 2, true);
    if (offset + size > data.length) break;
    offsets[count] = offset;
    sizes[count] = size;
    starts[count] = count * format.samplesPerBlock;
    offset += size;
  }
  const end = count * format.samplesPerBlock;
  const totalSamples = Math.min(statedSamples, Math.max(0, end - codecDelay));

  return {
    kind: "packets",
    codec: "opus",
    mimeType: 'audio/webm; codecs="opus"',
    format,
    totalSamples,
    duration: totalSamples / format.sampleRate,
    packets: {
      count,
      offsets: offsets.subarray(0, count),
      sizes: sizes.subarray(0, count),
      starts: starts.subarray(0, count),
      long: new Uint8Array(0),
      end,
    },
    source: data,
    codecPrivate: buildOpusHead(format, codecDelay, mappingFamily),
    codecDelay,
    preRoll: 0.08,
    getPacket: (index) => data.subarray(offsets[index], offsets[index] + sizes[index]),
    vorbis: null,
    ogg: null,
    truncated: file.truncated,
  };
}

function buildOpusHead(format: WemFormat, codecDelay: number, mappingFamily: number): Bytes {
  const { channels } = format;
  const head = new Uint8Array(mappingFamily === 0 ? 19 : 21 + channels);
  const view = new DataView(head.buffer);
  head.set(asciiBytes("OpusHead"));
  head[8] = 1; // Version
  head[9] = channels;
  view.setUint16(10, codecDelay, true);
  view.setUint32(12, format.sampleRate, true);
  head[18] = mappingFamily;
  if (mappingFamily !== 0) {
    const surround =
      mappingFamily === 1
        ? OPUS_SURROUND[channels]
        : { coupled: 0, mapping: [...Array(channels).keys()] };
    if (!surround)
      throw new WwiseError({
        message: `Opus surround with ${channels} channels is not supported.`,
      });
    head[19] = channels - surround.coupled;
    head[20] = surround.coupled;
    head.set(surround.mapping, 21);
  }
  return head;
}
