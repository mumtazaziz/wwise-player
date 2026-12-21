import { readFileSync } from "node:fs";

import { expect, test } from "vite-plus/test";

import { decodeAdpcm } from "../src/wwise/adpcm";
import { asciiBytes, concat, readTag } from "../src/wwise/bytes";
import { unpackCodebooks } from "../src/wwise/codebooks";
import { decodeToPieces } from "../src/wwise/mp4";
import { muxOgg } from "../src/wwise/ogg";
import type { AdpcmSound, PacketSound, PcmSound, Sound } from "../src/wwise/sound";
import { writeWav } from "../src/wwise/wav";
import { clusterEnd, muxInit, packetAtTime } from "../src/wwise/webm";
import { openWem, openWemFile, summarizeWem } from "../src/wwise/wem";
import { makeOggPage, makeWem, pack } from "./files";

function expectKind(sound: Sound, kind: "pcm"): PcmSound;
function expectKind(sound: Sound, kind: "adpcm"): AdpcmSound;
function expectKind(sound: Sound, kind: "packets"): PacketSound;
function expectKind(sound: Sound, kind: Sound["kind"]): Sound {
  expect(sound.kind).toBe(kind);
  return sound;
}

test("keeps PCM samples as they are", async () => {
  const data = pack([2, 1], [2, -2], [2, 32767], [2, -32768]);
  const wem = makeWem({ tag: 0xfffe, channels: 2, blockAlign: 4, data });
  const sound = expectKind(openWem(wem.buffer), "pcm");
  expect(sound).toMatchObject({ codec: "pcm", totalSamples: 2, truncated: false });

  const wav = new DataView(await writeWav(sound, new Blob([wem])).arrayBuffer());
  expect(wav.byteLength).toBe(58 + data.length);
  expect(wav.getUint32(4, true)).toBe(wav.byteLength - 8);
  expect(wav.getUint16(20, true)).toBe(1);
  expect(readTag(wav, 50)).toBe("data");
  expect(new Uint8Array(wav.buffer, 58)).toEqual(data);
});

test("keeps 24-bit PCM samples as they are", async () => {
  const data = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13);
  const wem = makeWem({ tag: 0xfffe, channels: 2, bits: 24, blockAlign: 6, data });
  const sound = expectKind(openWem(wem.buffer), "pcm");
  expect(sound).toMatchObject({ codec: "pcm24", totalSamples: 2 });

  const wav = new DataView(await writeWav(sound, new Blob([wem])).arrayBuffer());
  expect(wav.getUint16(32, true)).toBe(6);
  expect(wav.getUint16(34, true)).toBe(24);
  expect(new Uint8Array(wav.buffer, 58)).toEqual(data.subarray(0, 12));
});

test("names the speakers of surround PCM in the WAV header", async () => {
  const data = new Uint8Array(new Float32Array(6).fill(0.5).buffer);
  const wem = makeWem({ tag: 0xfffe, channels: 6, bits: 32, blockAlign: 24, data });
  const sound = expectKind(openWem(wem.buffer), "pcm");
  expect(sound).toMatchObject({ codec: "float", totalSamples: 1 });

  const wav = new DataView(await writeWav(sound, new Blob([wem])).arrayBuffer());
  expect(wav.getUint16(20, true)).toBe(0xfffe);
  expect(wav.getUint32(40, true)).toBe(0x60f);
  expect(wav.getUint16(44, true)).toBe(3);
});

/** A file that counts the bytes read from it. */
class CountingBlob extends Blob {
  read = 0;
  override slice(start?: number, end?: number, type?: string): Blob {
    const part = super.slice(start, end, type);
    const count = (size: number) => (this.read += size);
    return new (class extends Blob {
      override arrayBuffer() {
        count(part.size);
        return part.arrayBuffer();
      }
    })([part]);
  }
  override arrayBuffer() {
    this.read += this.size;
    return super.arrayBuffer();
  }
}

test("reads only the header of PCM, and slices the samples into the WAV file", async () => {
  const data = Uint8Array.from({ length: 300_000 }, (_, i) => i * 13);
  const wem = makeWem({ tag: 0xfffe, channels: 2, blockAlign: 4, data });
  const file = new CountingBlob([wem]);
  const sound = expectKind(await openWemFile(file), "pcm");
  expect(sound).toMatchObject({ totalSamples: 75_000, dataSize: data.length });
  expect(file.read).toBeLessThan(100_000);

  const wav = await writeWav(sound, file).arrayBuffer();
  expect(new Uint8Array(wav, 58)).toEqual(data);
});

test("slices whole samples of truncated PCM", async () => {
  const data = Uint8Array.from({ length: 4000 }, (_, i) => i);
  const wem = makeWem({ tag: 0xfffe, channels: 2, blockAlign: 4, data }).slice(0, -3);
  const file = new Blob([wem]);
  const sound = expectKind(await openWemFile(file), "pcm");
  expect(sound).toMatchObject({ truncated: true, totalSamples: 999 });
  const wav = new DataView(await writeWav(sound, file).arrayBuffer());
  expect(wav.byteLength).toBe(58 + 3996);
  expect(wav.getUint32(54, true)).toBe(3996);
});

test("unpacks the Vorbis codebooks", () => {
  const library = unpackCodebooks(
    readFileSync(new URL("../src/wwise/codebooks.bin", import.meta.url)),
  );
  expect(library).toHaveLength(598);
  expect(library.every((codebook) => codebook.length > 0)).toBe(true);
});

/** Decodes the whole sound through the pieces for playback, and takes the samples out of them. */
function decode(sound: AdpcmSound): number[] {
  const pieces = decodeToPieces(sound);
  const { channels } = sound.format;
  const samples: number[] = [];
  for (let first = 0; first < pieces.frameCount; first++) {
    const segment = pieces.makeSegment(first, first + 1);
    const count = Math.min(sound.totalSamples - first * 4096, 4096);
    // The frame ends with a checksum. Before that, each channel has a byte and its samples.
    const view = new DataView(segment.buffer, segment.length - 2 - channels * (1 + count * 2));
    for (let i = 0; i < count; i++) {
      for (let channel = 0; channel < channels; channel++)
        samples.push(view.getInt16(channel * (1 + count * 2) + 1 + i * 2));
    }
  }
  return samples;
}

/** The FLAC frame that stands alone in a segment. */
const getFrame = (segment: Uint8Array) => {
  const text = String.fromCharCode(...segment);
  return segment.subarray(text.indexOf("mdat") + 4);
};

test("decodes PTADPCM", async () => {
  // Starts at 0 and 10 on level 1, then code 15 (+28) and code 0 (-112, now on level 3)
  const block = new Uint8Array(36).fill(0x77);
  block.set([0, 0, 10, 0, 1, 0x0f]);
  const extra = pack([4, 4]);
  const wem = makeWem({ tag: 0x8311, bits: 4, blockAlign: 36, extra, data: block });
  const sound = expectKind(openWem(wem.buffer), "adpcm");
  expect(decode(sound)).toEqual([0, 10, 48, -26]);

  const wav = new DataView(await writeWav(sound, new Blob([wem])).arrayBuffer());
  expect(wav.getUint16(20, true)).toBe(1);
  expect(wav.getUint16(32, true)).toBe(2);
  expect(wav.getUint16(34, true)).toBe(16);
  expect(new Uint8Array(wav.buffer, 58)).toEqual(pack([2, 0], [2, 10], [2, 48], [2, -26]));
});

test("decodes IMA ADPCM", async () => {
  // Step 7: code 7 adds trunc(7 * 15 / 8) and goes to step 16, then code 8 subtracts 16 / 8
  const block = new Uint8Array(72);
  block.set([100, 0, 0, 0, 0x87]);
  block.set([0x9c, 0xff, 0, 0, 0x8f], 36);
  const wem = makeWem({ tag: 2, channels: 2, bits: 4, blockAlign: 72, data: block });
  const sound = expectKind(openWem(wem.buffer), "adpcm");
  expect(sound.totalSamples).toBe(64);
  expect(decode(sound).slice(0, 6)).toEqual([100, -100, 113, -113, 111, -115]);

  const wav = new DataView(await writeWav(sound, new Blob([wem])).arrayBuffer());
  expect(wav.getUint16(20, true)).toBe(0x69);
  expect(wav.getUint16(38, true)).toBe(64);
  expect(readTag(wav, 52)).toBe("data");
  // The first 4 bytes of each channel, then the next 4
  const start = pack([4, 100], [4, 0xff9c], [4, 0x87], [4, 0x8f]);
  expect(new Uint8Array(wav.buffer, 60, 16)).toEqual(start);
});

test("decodes ADPCM from any frame", () => {
  const blocks = 130; // Two FLAC frames, and a short one
  const data = Uint8Array.from({ length: blocks * 36 }, (_, i) => (i % 36 < 5 ? 0 : i * 7));
  const wem = makeWem({ tag: 0x8311, bits: 4, blockAlign: 36, data });
  const sound = expectKind(openWem(wem.buffer), "adpcm");
  const pieces = decodeToPieces(sound);
  expect(pieces.frameCount).toBe(3);
  expect(pieces.getFrameAt(0)).toBe(0);
  expect(pieces.getFrameAt(8192 / 48000)).toBe(2);
  expect(pieces.getSegmentEnd(0)).toBe(3);

  const samples = [...decodeAdpcm("ptadpcm", new DataView(data.buffer), 1, blocks * 64)];
  expect(decode(sound)).toEqual(samples);

  const frame = getFrame(pieces.makeSegment(2, 3));
  expect([...frame.subarray(0, 7)]).toEqual([0xff, 0xf8, 0x70, 0x08, 2, 0, 127]);
});

const PACKET_COUNT = 100;

function makeOpus() {
  const data = new Uint8Array(PACKET_COUNT * 10).fill(0xfc);
  return makeWem({
    tag: 0x3041,
    samplesPerBlock: 960,
    extra: pack([4, 95000], [4, PACKET_COUNT], [2, 312], [1, 1], [1, 0]),
    seek: pack(...Array.from({ length: PACKET_COUNT }, () => [2, 10] as const)),
    data,
  });
}

test("finds Opus packets and remuxes them", async () => {
  const sound = expectKind(openWem(makeOpus().buffer), "packets");
  expect(sound).toMatchObject({ codec: "opus", totalSamples: 95000, codecDelay: 312 });
  expect(sound.packets.count).toBe(PACKET_COUNT);
  expect(new DataView(muxInit(sound).buffer).getUint32(0)).toBe(0x1a45dfa3);
  expect(clusterEnd(sound, 0)).toBeGreaterThan(0);

  const packet = packetAtTime(sound, 1);
  expect(sound.packets.starts[packet]! / 48000).toBeLessThanOrEqual(1);

  const ogg = new DataView(await muxOgg(sound).arrayBuffer());
  expect(readTag(ogg, 0)).toBe("OggS");
  expect(readTag(ogg, 28)).toBe("Opus");
});

/** Three packets: 20 ms, then 60 ms over two pages, then 2 x 10 ms. */
function makeOggOpus(stated: number) {
  const head = concat([
    asciiBytes("OpusHead"),
    pack([1, 1], [1, 1], [2, 312], [4, 44100], [2, 0], [1, 0]),
  ]);
  const long = new Uint8Array(300).fill(0x18);
  const ogg = concat([
    makeOggPage(2, 0, [19], head),
    makeOggPage(0, 0, [8], asciiBytes("OpusTags")),
    makeOggPage(0, 960, [2, 255], concat([Uint8Array.of(0xf8, 1), long.subarray(0, 255)])),
    makeOggPage(5, 4400, [45, 3], concat([long.subarray(255), Uint8Array.of(0xf1, 2, 3)])),
  ]);
  const extra = pack([4, stated], [4, 0], [4, 0]);
  return { ogg, wem: makeWem({ tag: 0x3040, bits: 0, extra, data: ogg }) };
}

test("takes the packets out of an Ogg Opus file", async () => {
  const { ogg, wem } = makeOggOpus(4088);
  const sound = expectKind(openWem(wem.buffer), "packets");
  expect(sound).toMatchObject({ codec: "ogg-opus", totalSamples: 4088, codecDelay: 312 });
  expect([...sound.packets.sizes]).toEqual([2, 300, 3]);
  expect([...sound.packets.starts, sound.packets.end]).toEqual([0, 960, 3840, 4800]);
  expect(sound.getPacket(1)).toEqual(new Uint8Array(300).fill(0x18));
  expect(new Uint8Array(await muxOgg(sound).arrayBuffer())).toEqual(ogg);
});

test("uses the length in the Ogg file if the header has none", () => {
  expect(openWem(makeOggOpus(0).wem.buffer).totalSamples).toBe(4400 - 312);
});

test("opens an Ogg Opus file that was cut off", async () => {
  const { wem } = makeOggOpus(4088);
  const sound = expectKind(openWem(wem.slice(0, -2).buffer), "packets");
  expect(sound).toMatchObject({ truncated: true, totalSamples: 3840 - 312, ogg: null });
  expect(readTag(new DataView(await muxOgg(sound).arrayBuffer()), 0)).toBe("OggS");
});

test("opens what there is of a sound that was cut off", () => {
  const wem = makeOpus();
  const sound = openWem(wem.slice(0, wem.length - 505).buffer);
  expect(sound).toMatchObject({ truncated: true });
  expect(expectKind(sound, "packets").packets.count).toBe(49);
});

test("summarizes a sound from its start", () => {
  const wem = makeOpus();
  // The seek chunk goes past what was read
  const head = new DataView(wem.buffer, 0, 100);
  expect(summarizeWem(head, wem.length)).toEqual({
    codec: "Wwise Opus",
    channels: 1,
    duration: 95000 / 48000,
    truncated: false,
  });
  expect(summarizeWem(head, wem.length - 1).truncated).toBe(true);
});

test.each([
  ["no RIFF header", new Uint8Array(64), /not a WEM/],
  ["an unknown codec", makeWem({ tag: 0x1234, data: new Uint8Array(8) }), /0x1234/],
  ["no Ogg Opus", makeWem({ tag: 0x3040, data: new Uint8Array(8) }), /no Ogg Opus/],
  [
    "padded 24-bit PCM",
    makeWem({ tag: 0xfffe, bits: 24, blockAlign: 4, data: new Uint8Array(8) }),
    /padded/,
  ],
  ["no samples", makeWem({ tag: 0xfffe, data: new Uint8Array(0) }), /no complete piece/],
])("says what is wrong with %s", (_, file, message) => {
  expect(() => openWem(file.slice().buffer)).toThrow(message);
});
