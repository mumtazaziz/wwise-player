import { ADPCM_BLOCK_SAMPLES, ADPCM_BLOCK_SIZE } from "./adpcm.ts";
import { asciiBytes, type Bytes, concat } from "./bytes.ts";
import type { AdpcmSound, PcmSound } from "./sound.ts";

const FORMAT_PCM = 1;
const FORMAT_FLOAT = 3;
const FORMAT_XBOX_IMA = 0x69;
const FORMAT_EXTENSIBLE = 0xfffe;
/** The end of the GUIDs that stand for a format tag in an extensible header. */
const SUBFORMAT_TAIL = [0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71];

function chunk(id: string, payload: Bytes): Bytes {
  const header = asciiBytes(`${id}\0\0\0\0`);
  new DataView(header.buffer).setUint32(4, payload.length, true);
  return concat([header, payload]);
}

/** Writes a "fmt " chunk up to the size of its extra fields, and leaves room for those. */
function makeFormat(
  sound: PcmSound | AdpcmSound,
  tag: number,
  bits: number,
  blockAlign: number,
  blockSamples: number,
  extraSize: number,
): DataView<ArrayBuffer> {
  const { channels, sampleRate } = sound.format;
  const view = new DataView(new ArrayBuffer(18 + extraSize));
  view.setUint16(0, tag, true);
  view.setUint16(2, channels, true);
  view.setUint32(4, sampleRate, true);
  view.setUint32(8, (sampleRate * blockAlign) / blockSamples, true);
  view.setUint16(12, blockAlign, true);
  view.setUint16(14, bits, true);
  view.setUint16(16, extraSize, true);
  return view;
}

function makePcmFormat(sound: PcmSound): DataView<ArrayBuffer> {
  const { channels, channelType, speakerMask, bitsPerSample: bits } = sound.format;
  const tag = sound.codec === "float" ? FORMAT_FLOAT : FORMAT_PCM;
  const blockAlign = (channels * bits) / 8;
  if (channels <= 2) return makeFormat(sound, tag, bits, blockAlign, 1, 0);
  // With more than two channels, the header has to say which speakers they are for
  const view = makeFormat(sound, FORMAT_EXTENSIBLE, bits, blockAlign, 1, 22);
  view.setUint16(18, bits, true);
  view.setUint32(20, channelType === 1 ? speakerMask : 0, true);
  view.setUint16(24, tag, true);
  for (const [i, byte] of SUBFORMAT_TAIL.entries()) view.setUint8(26 + i, byte);
  return view;
}

/**
 * Wwise's IMA blocks are those of the Xbox, with one difference: the channels of a block come one
 * after the other, and on the Xbox they take turns every 4 bytes.
 *
 * The ordinary IMA format (0x11) doesn't fit. Its blocks have 65 samples, and these have 64.
 */
function interleaveIma({ data, format }: AdpcmSound): Bytes {
  const { channels } = format;
  if (channels === 1) return data;
  const blockAlign = channels * ADPCM_BLOCK_SIZE;
  const output = new Uint8Array(data.length - (data.length % blockAlign));
  for (let i = 0; i < output.length; i++) {
    const inBlock = i % blockAlign;
    const word = inBlock >> 2;
    const channel = word % channels;
    const inChannel = Math.floor(word / channels) * 4 + (inBlock & 3);
    output[i] = data[i - inBlock + channel * ADPCM_BLOCK_SIZE + inChannel];
  }
  return output;
}

/**
 * Writes a WAVE file without decoding anything. Samples and PTADPCM are the same as in the WEM,
 * and IMA ADPCM is only put in another order. The speakers are in the same order too.
 */
export function writeWav(sound: PcmSound | AdpcmSound): Blob {
  let { data } = sound;
  const chunks: Bytes[] = [];
  if (sound.codec === "ptadpcm") {
    // No WAVE format is made for this codec. Players that know it expect the header of Wwise.
    const { buffer, byteOffset, byteLength } = sound.fmt;
    chunks.push(chunk("fmt ", new Uint8Array(buffer, byteOffset, byteLength)));
  } else {
    let format: DataView<ArrayBuffer>;
    if (sound.kind === "pcm") {
      format = makePcmFormat(sound);
    } else {
      const blockAlign = sound.format.channels * ADPCM_BLOCK_SIZE;
      format = makeFormat(sound, FORMAT_XBOX_IMA, 4, blockAlign, ADPCM_BLOCK_SAMPLES, 2);
      format.setUint16(18, ADPCM_BLOCK_SAMPLES, true);
      data = interleaveIma(sound);
    }
    const fact = new DataView(new ArrayBuffer(4));
    fact.setUint32(0, sound.totalSamples, true);
    chunks.push(chunk("fmt ", new Uint8Array(format.buffer)));
    chunks.push(chunk("fact", new Uint8Array(fact.buffer)));
  }

  const header = concat([asciiBytes("RIFF\0\0\0\0WAVE"), ...chunks, asciiBytes("data\0\0\0\0")]);
  const padding = data.length % 2;
  const view = new DataView(header.buffer);
  view.setUint32(4, header.length - 8 + data.length + padding, true);
  view.setUint32(header.length - 4, data.length, true);
  return new Blob([header, data, new Uint8Array(padding)], { type: "audio/wav" });
}
