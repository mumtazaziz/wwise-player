import { Effect } from "effect";
import { expect, test } from "vite-plus/test";
import { openBank, openContainer, openPackage, describe } from "../src/wwise/container.ts";
import { getIds } from "../src/wwise/names.ts";
import { makeBank, makePackage, makeWem } from "./files.ts";

const first = makeWem({ tag: 0xfffe, blockAlign: 2, data: new Uint8Array(96000) });
const second = makeWem({ tag: 0xfffe, blockAlign: 2, data: new Uint8Array(10) });
const media = new Map([
  [11, first],
  [22, second],
]);

const readBytes = async (file: Blob) => new Uint8Array(await file.arrayBuffer());

test.each([true, false])("opens a bank (with expected sizes: %s)", async (expected) => {
  const { entries } = await Effect.runPromise(openBank(new Blob([makeBank(media, expected)])));
  expect(entries.map(({ id, type }) => [id, type])).toEqual([
    ["11", "sound"],
    ["22", "sound"],
  ]);
  expect(await readBytes(entries[0].file)).toEqual(first);
  expect(await readBytes(entries[1].file)).toEqual(second);
});

test("opens a bank without sounds", async () => {
  const bank = await Effect.runPromise(openBank(new Blob([makeBank(new Map(), true)])));
  expect(bank.entries).toEqual([]);
});

test("opens a package", async () => {
  const bank = makeBank(media, true);
  const file = new Blob([
    makePackage({
      banks: [{ id: 5, language: 0, data: bank }],
      sounds: [{ id: 6, language: 1, data: first }],
      externals: [{ id: 2n ** 64n - 1n, language: 0, data: second }],
    }),
  ]);
  const { entries } = await Effect.runPromise(openPackage(file));
  expect(entries.map(({ id, type, language }) => [id, type, language])).toEqual([
    ["5", "bank", ""],
    ["6", "sound", "english"],
    ["18446744073709551615", "sound", ""],
  ]);
  expect(await readBytes(entries[0].file)).toEqual(bank);
  expect(await readBytes(entries[1].file)).toEqual(first);
  expect(await readBytes(entries[2].file)).toEqual(second);
});

test("describes files", async () => {
  const run = (data: Uint8Array<ArrayBuffer>) => Effect.runPromise(describe(new Blob([data])));
  expect(await run(makeBank(media, true))).toEqual({ type: "bank", sounds: 2 });
  expect(await run(first)).toMatchObject({ type: "sound", codec: "PCM, 16-bit", duration: 1 });
  expect(await run(new TextEncoder().encode("MIDI...."))).toEqual({ type: "other", name: "MIDI" });
  expect(await run(new Uint8Array(0))).toEqual({ type: "other", name: "Empty" });
});

test("tells single sounds and other files from containers", async () => {
  expect(await Effect.runPromise(openContainer(new Blob([first])))).toBeNull();
  const error = await Effect.runPromise(Effect.flip(openContainer(new Blob(["Hello"]))));
  expect(error.message).toMatch(/not a Wwise file/);
});

test.each([8, 40, 60])("reports a package that is cut off after %i bytes", async (size) => {
  const file = makePackage({ sounds: [{ id: 6, language: 1, data: first }] }).slice(0, size);
  const error = await Effect.runPromise(Effect.flip(openPackage(new Blob([file]))));
  expect(error.message).toMatch(/ends before its header/);
});

test("hashes names like Wwise does", () => {
  // Every Wwise project has a bank with this name and ID
  expect(getIds("Init")).toContain("1355168291");
});
