import { ADPCM_BLOCK_SAMPLES, ADPCM_BLOCK_SIZE, decodeAdpcm } from "./adpcm.ts";
import { readTag } from "./bytes.ts";
import { WwiseError } from "./errors.ts";
import { openOggOpus } from "./oggopus.ts";
import { openOpus, OPUS_RATE } from "./opus.ts";
import type { PcmSound, Sound, WemFile, WemFormat } from "./sound.ts";
import { openVorbis } from "./vorbis.ts";

type Codec = Sound["codec"];

export const CODEC_NAMES: Readonly<Record<Codec, string>> = {
  vorbis: "Wwise Vorbis",
  opus: "Wwise Opus",
  "ogg-opus": "Ogg Opus",
  pcm: "PCM, 16-bit",
  pcm24: "PCM, 24-bit",
  float: "PCM, 32-bit float",
  ptadpcm: "PTADPCM",
  ima: "IMA ADPCM",
};

/** Whether the samples are stored as they are. */
export const isPlainPcm = (codec: Codec): boolean =>
  codec === "pcm" || codec === "pcm24" || codec === "float";

/** An ordinary WAVE file has the speaker mask where a WEM has its channel configuration. */
const WAVE_EXTENSIBLE_SIZE = 40;

const OGG_OPUS_TAG = 0x3040;

function getCodec({ tag, bitsPerSample }: WemFormat): Codec {
  switch (tag) {
    case 0xffff:
      return "vorbis";
    case 0x3041:
      return "opus";
    case 0x8311:
      return "ptadpcm";
    case 0x0002:
      return "ima";
    case 0x0001:
    case 0x0003:
    case 0xfffe:
      if (bitsPerSample === 16) return "pcm";
      if (bitsPerSample === 24) return "pcm24";
      if (bitsPerSample === 32) return "float";
      throw new WwiseError({ message: `PCM with ${bitsPerSample} bits is not supported.` });
    case OGG_OPUS_TAG:
      return "ogg-opus";
    default:
      throw new WwiseError({
        message: `This WEM has an unknown codec (0x${tag.toString(16).toUpperCase()}).`,
      });
  }
}

interface RiffChunks {
  readonly fmt: DataView<ArrayBuffer>;
  readonly seek: DataView<ArrayBuffer> | null;
  readonly dataStart: number;
  readonly dataSize: number;
}

/** Finds the chunks of a WEM, up to the audio. The file itself may end before the audio does. */
function readChunks(view: DataView<ArrayBuffer>): RiffChunks {
  const type = readTag(view, 0);
  if (type === "RIFX") {
    throw new WwiseError({
      message: "This is a big-endian WEM (RIFX), from an older console. It is not supported.",
    });
  }
  if (type !== "RIFF" || readTag(view, 8) !== "WAVE")
    throw new WwiseError({ message: "This is not a WEM sound: it has no RIFF/WAVE header." });

  let fmt: DataView<ArrayBuffer> | null = null;
  let seek: DataView<ArrayBuffer> | null = null;
  let offset = 12;
  while (offset + 8 <= view.byteLength) {
    const id = readTag(view, offset);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (id === "data") {
      if (!fmt) throw new WwiseError({ message: "The fmt chunk is missing." });
      return { fmt, seek, dataStart: start, dataSize: size };
    }
    const available = Math.min(size, view.byteLength - start);
    if (id === "fmt ") fmt = new DataView(view.buffer, view.byteOffset + start, available);
    else if (id === "seek") seek = new DataView(view.buffer, view.byteOffset + start, available);
    offset = start + size + (size & 1);
  }
  throw new WwiseError({ message: "The data chunk is missing." });
}

function parseFormat(fmt: DataView): WemFormat {
  if (fmt.byteLength < 16) throw new WwiseError({ message: "The fmt chunk is too small." });
  const isWave = fmt.byteLength === WAVE_EXTENSIBLE_SIZE;
  const channelConfig = fmt.byteLength >= 24 ? fmt.getUint32(20, true) : 0;
  const tag = fmt.getUint16(0, true);
  const format: WemFormat = {
    tag,
    channels: fmt.getUint16(2, true),
    // The runtime also ignores the stated rate of Ogg Opus
    sampleRate: tag === OGG_OPUS_TAG ? OPUS_RATE : fmt.getUint32(4, true),
    bitsPerSample: fmt.getUint16(14, true),
    samplesPerBlock: fmt.byteLength >= 20 ? fmt.getUint16(18, true) : 0,
    channelType: isWave ? 1 : (channelConfig >>> 8) & 0xf,
    speakerMask: isWave ? channelConfig : channelConfig >>> 12,
  };
  if (format.channels === 0 || format.channels > 255 || format.sampleRate === 0)
    throw new WwiseError({ message: "The fmt chunk is damaged." });
  return format;
}

/** The length that the header states, or null if it has to be worked out from the size. */
function getStatedSamples(fmt: DataView, codec: Codec): number | null {
  if (isPlainPcm(codec) || fmt.byteLength < 28) return null;
  return fmt.getUint32(24, true) || null;
}

/** How many samples per channel there are in some bytes of PCM or ADPCM. */
function countSamples(format: WemFormat, codec: PcmSound["codec"], size: number): number {
  if (isPlainPcm(codec)) return Math.floor(size / ((format.channels * format.bitsPerSample) / 8));
  return Math.floor(size / (format.channels * ADPCM_BLOCK_SIZE)) * ADPCM_BLOCK_SAMPLES;
}

/** What a list shows about a sound. */
export interface WemSummary {
  readonly codec: string;
  readonly channels: number;
  /** In seconds, or null if the part that was read doesn't tell */
  readonly duration: number | null;
  /** Only the start of the sound is here: the rest is streamed from another file */
  readonly truncated: boolean;
}

/**
 * Reads just the header of a WEM.
 *
 * @param head The first part of the file
 * @param fileSize Of the whole file
 */
export function summarizeWem(head: DataView<ArrayBuffer>, fileSize: number): WemSummary {
  if (readTag(head, 0) !== "RIFF" || readTag(head, 12) !== "fmt ") readChunks(head); // Says what is wrong
  // The seek chunk can be longer than the part that was read, so this can't expect the data chunk
  const size = Math.min(head.getUint32(16, true), head.byteLength - 20);
  const fmt = new DataView(head.buffer, head.byteOffset + 20, size);
  const format = parseFormat(fmt);
  const codec = getCodec(format);
  let samples = getStatedSamples(fmt, codec);
  if (samples === null && codec !== "vorbis" && codec !== "opus" && codec !== "ogg-opus")
    samples = countSamples(format, codec, readChunks(head).dataSize);
  return {
    codec: CODEC_NAMES[codec],
    channels: format.channels,
    duration: samples === null ? null : samples / format.sampleRate,
    truncated: head.getUint32(4, true) + 8 > fileSize,
  };
}

/** Finds the packets of a sound and rebuilds its codec headers, or decodes it to samples. */
export function openWem(buffer: ArrayBuffer): Sound {
  const { fmt, seek, dataStart, dataSize } = readChunks(new DataView(buffer));
  const format = parseFormat(fmt);
  const available = Math.min(dataSize, buffer.byteLength - dataStart);
  const file: WemFile = {
    format,
    fmt,
    seek,
    data: new Uint8Array(buffer, dataStart, available),
    truncated: available < dataSize,
  };

  const codec = getCodec(format);
  const sound =
    codec === "vorbis"
      ? openVorbis(file)
      : codec === "opus"
        ? openOpus(file)
        : codec === "ogg-opus"
          ? openOggOpus(file)
          : openPcm(file, codec);
  if (sound.totalSamples <= 0)
    throw new WwiseError({ message: "This WEM has no complete piece of audio." });
  return sound;
}

function openPcm(file: WemFile, codec: PcmSound["codec"]): PcmSound {
  const { format, fmt, data } = file;
  const present = countSamples(format, codec, data.length);
  const totalSamples = Math.min(getStatedSamples(fmt, codec) ?? Infinity, present);
  const base = {
    kind: "pcm",
    codec,
    format,
    totalSamples,
    duration: totalSamples / format.sampleRate,
    truncated: file.truncated,
  } as const;

  const blockAlign = fmt.getUint16(12, true);
  if (codec !== "ptadpcm" && codec !== "ima") {
    if (codec === "pcm24" && blockAlign !== format.channels * 3)
      throw new WwiseError({ message: "24-bit PCM with padded samples is not supported." });
    const size = (totalSamples * format.channels * format.bitsPerSample) / 8;
    return { ...base, samples: data.subarray(0, size) };
  }
  if (blockAlign !== format.channels * ADPCM_BLOCK_SIZE)
    throw new WwiseError({ message: "This WEM has an ADPCM block size that Wwise does not use." });
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const samples = decodeAdpcm(codec, view, format.channels, totalSamples);
  return {
    ...base,
    samples: new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength),
  };
}
