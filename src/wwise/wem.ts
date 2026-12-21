import { ADPCM_BLOCK_SAMPLES, ADPCM_BLOCK_SIZE } from "./adpcm";
import { readTag } from "./bytes";
import { type CodebookLibrary, loadCodebooks } from "./codebooks";
import { WwiseError } from "./errors";
import { openOggOpus } from "./oggopus";
import { openOpus, OPUS_RATE } from "./opus";
import type { AdpcmSound, PcmSound, Sound, WemFile, WemFormat } from "./sound";
import { openVorbis } from "./vorbis";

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
export const isPlainPcm = (codec: Codec): codec is PcmSound["codec"] =>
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
function countSamples(
  format: WemFormat,
  codec: (PcmSound | AdpcmSound)["codec"],
  size: number,
): number {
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

/**
 * Enough to find the samples of PCM, even after a seek chunk. If the data chunk comes later, the
 * whole file is read instead.
 */
const PCM_HEAD_SIZE = 64 * 1024;

/** The codec, if the start of a file says it. */
function peekCodec(head: DataView<ArrayBuffer>): Codec | null {
  try {
    return getCodec(parseFormat(readChunks(head).fmt));
  } catch {
    return null; // Opening the whole file says what is wrong
  }
}

/**
 * Opens a sound in a file. Plain PCM needs only the header, because its samples are copied as they
 * are. Other codecs read the whole file, and Vorbis loads the codebooks too.
 */
export async function openWemFile(file: Blob): Promise<Sound> {
  const head = await file.slice(0, PCM_HEAD_SIZE).arrayBuffer();
  const codec = peekCodec(new DataView(head));
  if (codec !== null && isPlainPcm(codec)) return openParsed(head, file.size, null);
  const codebooks = codec === "vorbis" ? await loadCodebooks() : null;
  return openParsed(await file.arrayBuffer(), file.size, codebooks);
}

/**
 * Finds the packets of a sound and rebuilds its codec headers, or finds its samples.
 *
 * @param codebooks Needed for Vorbis
 */
export function openWem(buffer: ArrayBuffer, codebooks: CodebookLibrary | null = null): Sound {
  return openParsed(buffer, buffer.byteLength, codebooks);
}

/**
 * @param buffer The whole file, or for plain PCM at least its start up to the data chunk
 * @param fileSize Of the whole file
 */
function openParsed(
  buffer: ArrayBuffer,
  fileSize: number,
  codebooks: CodebookLibrary | null,
): Sound {
  const { fmt, seek, dataStart, dataSize } = readChunks(new DataView(buffer));
  const format = parseFormat(fmt);
  const available = Math.max(0, Math.min(dataSize, fileSize - dataStart));
  const file: WemFile = {
    format,
    fmt,
    seek,
    data: new Uint8Array(buffer, dataStart, Math.min(available, buffer.byteLength - dataStart)),
    truncated: available < dataSize,
  };

  const codec = getCodec(format);
  let sound: Sound;
  if (codec === "vorbis") {
    if (!codebooks) throw new WwiseError({ message: "The Vorbis codebooks are not loaded." });
    sound = openVorbis(file, codebooks);
  } else if (codec === "opus") sound = openOpus(file);
  else if (codec === "ogg-opus") sound = openOggOpus(file);
  else if (isPlainPcm(codec)) sound = openPcm(file, codec, dataStart, available);
  else sound = openAdpcm(file, codec);
  if (sound.totalSamples <= 0)
    throw new WwiseError({ message: "This WEM has no complete piece of audio." });
  return sound;
}

/** Takes the parts of a sound that all samples have. */
function getSampleBase(file: WemFile, codec: (PcmSound | AdpcmSound)["codec"], size: number) {
  const { format, fmt } = file;
  const present = countSamples(format, codec, size);
  const totalSamples = Math.min(getStatedSamples(fmt, codec) ?? Infinity, present);
  return {
    format,
    totalSamples,
    duration: totalSamples / format.sampleRate,
    truncated: file.truncated,
  };
}

/** @param available Bytes of samples in the file, which need not have been read */
function openPcm(
  file: WemFile,
  codec: PcmSound["codec"],
  dataStart: number,
  available: number,
): PcmSound {
  const { format, fmt } = file;
  const base = getSampleBase(file, codec, available);
  if (codec === "pcm24" && fmt.getUint16(12, true) !== format.channels * 3)
    throw new WwiseError({ message: "24-bit PCM with padded samples is not supported." });
  const dataSize = (base.totalSamples * format.channels * format.bitsPerSample) / 8;
  return { ...base, kind: "pcm", codec, dataStart, dataSize };
}

function openAdpcm(file: WemFile, codec: AdpcmSound["codec"]): AdpcmSound {
  const { format, fmt, data } = file;
  if (fmt.getUint16(12, true) !== format.channels * ADPCM_BLOCK_SIZE) {
    throw new WwiseError({
      message: "This WEM has an ADPCM block size that Wwise does not use.",
    });
  }
  return { ...getSampleBase(file, codec, data.length), kind: "adpcm", codec, data };
}
