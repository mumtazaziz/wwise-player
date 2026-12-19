import { expect, test } from "vite-plus/test";
import { asciiBytes, concat, readTag } from "../src/wwise/bytes.ts";
import { muxOgg } from "../src/wwise/ogg.ts";
import type { PacketSound, PcmSound, Sound } from "../src/wwise/sound.ts";
import { writeWav } from "../src/wwise/wav.ts";
import { clusterEnd, muxInit, packetAtTime } from "../src/wwise/webm.ts";
import { openWem, summarizeWem } from "../src/wwise/wem.ts";
import { makeOggPage, makeWem, pack } from "./files.ts";

function expectKind(sound: Sound, kind: "pcm"): PcmSound;
function expectKind(sound: Sound, kind: "packets"): PacketSound;
function expectKind(sound: Sound, kind: Sound["kind"]): Sound {
  expect(sound.kind).toBe(kind);
  return sound;
}

/** The samples after the header of the WAV file, which is 58 bytes for one or two channels. */
const toInt16 = async (sound: PcmSound) => [
  ...new Int16Array(await writeWav(sound).slice(58).arrayBuffer()),
];

test("keeps PCM samples as they are", async () => {
  const data = pack([2, 1], [2, -2], [2, 32767], [2, -32768]);
  const wem = makeWem({ tag: 0xfffe, channels: 2, blockAlign: 4, data });
  const sound = expectKind(openWem(wem.buffer), "pcm");
  expect(sound).toMatchObject({ codec: "pcm", totalSamples: 2, truncated: false });

  const wav = new DataView(await writeWav(sound).arrayBuffer());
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

  const wav = new DataView(await writeWav(sound).arrayBuffer());
  expect(wav.getUint16(32, true)).toBe(6);
  expect(wav.getUint16(34, true)).toBe(24);
  expect(new Uint8Array(wav.buffer, 58)).toEqual(data.subarray(0, 12));
});

test("names the speakers of surround PCM in the WAV header", async () => {
  const data = new Uint8Array(new Float32Array(6).fill(0.5).buffer);
  const wem = makeWem({ tag: 0xfffe, channels: 6, bits: 32, blockAlign: 24, data });
  const sound = expectKind(openWem(wem.buffer), "pcm");
  expect(sound).toMatchObject({ codec: "float", totalSamples: 1 });

  const wav = new DataView(await writeWav(sound).arrayBuffer());
  expect(wav.getUint16(20, true)).toBe(0xfffe);
  expect(wav.getUint32(40, true)).toBe(0x60f);
  expect(wav.getUint16(44, true)).toBe(3);
});

test("decodes PTADPCM", async () => {
  // Starts at 0 and 10 on level 1, then code 15 (+28) and code 0 (-112, now on level 3)
  const block = new Uint8Array(36).fill(0x77);
  block.set([0, 0, 10, 0, 1, 0x0f]);
  const extra = pack([4, 4]);
  const wem = makeWem({ tag: 0x8311, bits: 4, blockAlign: 36, extra, data: block });
  expect(await toInt16(expectKind(openWem(wem.buffer), "pcm"))).toEqual([0, 10, 48, -26]);
});

test("decodes IMA ADPCM", async () => {
  // Step 7: code 7 adds trunc(7 * 15 / 8) and goes to step 16, then code 8 subtracts 16 / 8
  const block = new Uint8Array(72);
  block.set([100, 0, 0, 0, 0x87]);
  block.set([0x9c, 0xff, 0, 0, 0x8f], 36);
  const wem = makeWem({ tag: 2, channels: 2, bits: 4, blockAlign: 72, data: block });
  const sound = expectKind(openWem(wem.buffer), "pcm");
  expect(sound.totalSamples).toBe(64);
  expect((await toInt16(sound)).slice(0, 6)).toEqual([100, -100, 113, -113, 111, -115]);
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
  expect(sound.packets.starts[packet] / 48000).toBeLessThanOrEqual(1);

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
