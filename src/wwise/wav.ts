import { decodeAdpcm } from "./adpcm.ts";
import { asciiBytes, type Bytes } from "./bytes.ts";
import type { PcmSound } from "./sound.ts";

const FORMAT_PCM = 1;
const FORMAT_FLOAT = 3;
const FORMAT_EXTENSIBLE = 0xfffe;
/** The end of the GUIDs that stand for a format tag in an extensible header. */
const SUBFORMAT_TAIL = [0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71];

/** The samples of a sound as a WAV file has them. ADPCM is decoded for this, all at once. */
function getSamples({ codec, data, format, totalSamples }: PcmSound): Bytes {
  if (codec !== "ptadpcm" && codec !== "ima") return data;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const samples = decodeAdpcm(codec, view, format.channels, totalSamples);
  return new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
}

/**
 * Puts a standard WAVE header before the samples. They are the same as in the WEM, or what its
 * ADPCM decodes to. The speakers are in the same order too.
 */
export function writeWav(sound: PcmSound): Blob {
  const { format, totalSamples } = sound;
  const samples = getSamples(sound);
  const { channels, sampleRate } = format;
  const isFloat = sound.codec === "float";
  const bits = isFloat ? 32 : sound.codec === "pcm24" ? 24 : 16;
  const frameSize = (channels * bits) / 8;
  const tag = isFloat ? FORMAT_FLOAT : FORMAT_PCM;
  // With more than two channels, the header has to say which speakers they are for
  const isExtensible = channels > 2;
  const fmtSize = isExtensible ? 40 : 18;
  const headerSize = 12 + 8 + fmtSize + 12 + 8;

  const header = new Uint8Array(headerSize);
  const view = new DataView(header.buffer);
  const writeChunk = (offset: number, name: string, size: number) => {
    header.set(asciiBytes(name), offset);
    view.setUint32(offset + 4, size, true);
  };

  writeChunk(0, "RIFF", headerSize - 8 + samples.length);
  header.set(asciiBytes("WAVE"), 8);

  writeChunk(12, "fmt ", fmtSize);
  view.setUint16(20, isExtensible ? FORMAT_EXTENSIBLE : tag, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * frameSize, true);
  view.setUint16(32, frameSize, true);
  view.setUint16(34, bits, true);
  if (isExtensible) {
    view.setUint16(36, 22, true); // Size of the rest
    view.setUint16(38, bits, true);
    view.setUint32(40, format.channelType === 1 ? format.speakerMask : 0, true);
    view.setUint16(44, tag, true);
    header.set(SUBFORMAT_TAIL, 46);
  }

  const fact = 20 + fmtSize;
  writeChunk(fact, "fact", 4);
  view.setUint32(fact + 8, totalSamples, true);
  writeChunk(fact + 12, "data", samples.length);
  return new Blob([header, samples], { type: "audio/wav" });
}
