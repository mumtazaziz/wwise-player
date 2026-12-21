import { Effect } from "effect";

import { readRange, readTag } from "./bytes";
import { attempt, WwiseError } from "./errors";
import { summarizeWem, type WemSummary } from "./wem";

/**
 * A file inside a package or bank. Nothing of it has been read yet, and it is not even cut out of
 * its container until something asks for it: packages hold tens of thousands of files, and a
 * browser is slow to make that many slices of a file on disk.
 */
export class Entry {
  /** The runtime finds files by this number. For banks, it is the hash of their name. */
  readonly id: string;
  readonly type: "bank" | "sound";
  /** Empty if the file is the same in all languages */
  readonly language: string;
  /** In bytes */
  readonly size: number;
  readonly #container: Blob;
  readonly #offset: number;
  #file: Blob | null = null;

  constructor(
    fields: { id: string; type: Entry["type"]; language: string },
    container: Blob,
    offset: number,
    size: number,
  ) {
    this.id = fields.id;
    this.type = fields.type;
    this.language = fields.language;
    this.size = size;
    this.#container = container;
    this.#offset = offset;
  }

  /** Always the same Blob, so that what is kept for a file is found again. */
  get file(): Blob {
    this.#file ??= this.#container.slice(this.#offset, this.#offset + this.size);
    return this.#file;
  }
}

/** An opened package or bank. */
export interface Container {
  readonly type: "package" | "bank";
  readonly entries: readonly Entry[];
}

// ---------------------------------------------------------------- Packages

const PACKAGE_HEADER_SIZE = 28;

/** Reads the index of a file package (.pck). */
export const openPackage = Effect.fnUntraced(function* (file: Blob) {
  const start = yield* readRange(file, 0, PACKAGE_HEADER_SIZE);
  const headerSize = yield* attempt(() => {
    if (start.byteLength < PACKAGE_HEADER_SIZE)
      throw new WwiseError({ message: "This package ends before its header does." });
    if (start.getUint32(8, true) > 0xffff) {
      throw new WwiseError({
        message: "This is a big-endian package, from an older console. It is not supported.",
      });
    }
    return start.getUint32(4, true) + 8;
  });
  const header = yield* readRange(file, 0, headerSize);
  return yield* attempt((): Container => {
    if (header.byteLength < headerSize)
      throw new WwiseError({ message: "This package ends before its header does." });
    const languages = readLanguages(header, PACKAGE_HEADER_SIZE);
    const banks = PACKAGE_HEADER_SIZE + header.getUint32(12, true);
    const sounds = banks + header.getUint32(16, true);
    const externals = sounds + header.getUint32(20, true);
    return {
      type: "package",
      entries: [
        ...readFileTable(file, header, banks, "bank", languages),
        ...readFileTable(file, header, sounds, "sound", languages),
        ...readFileTable(file, header, externals, "sound", languages, true),
      ],
    };
  });
});

/** Reads the names of the languages, by ID. */
function readLanguages(header: DataView, start: number): Map<number, string> {
  const languages = new Map<number, string>();
  const count = header.getUint32(start, true);
  for (let i = 0; i < count; i++) {
    const entry = start + 4 + i * 8;
    const name = readName(header, start + header.getUint32(entry, true));
    languages.set(header.getUint32(entry + 4, true), name);
  }
  return languages;
}

/** Reads text up to a zero: in UTF-16 if it was made for Windows, otherwise in 8 bits. */
function readName(view: DataView, offset: number): string {
  const isWide = view.getUint8(offset) === 0 || view.getUint8(offset + 1) === 0;
  let name = "";
  for (let i = offset; ; i += isWide ? 2 : 1) {
    const unit = isWide ? view.getUint16(i, true) : view.getUint8(i);
    if (unit === 0) return name;
    name += String.fromCharCode(unit);
  }
}

/** @param hasLongIds External sources have 64-bit IDs */
function readFileTable(
  file: Blob,
  header: DataView,
  start: number,
  type: Entry["type"],
  languages: ReadonlyMap<number, string>,
  hasLongIds = false,
): Entry[] {
  const idSize = hasLongIds ? 8 : 4;
  const entrySize = idSize + 16;
  const count = header.getUint32(start, true);
  if (start + 4 + count * entrySize > header.byteLength)
    throw new WwiseError({ message: "The index of this package is damaged." });
  return Array.from({ length: count }, (_, i) => {
    const entry = start + 4 + i * entrySize;
    const id = hasLongIds ? header.getBigUint64(entry, true) : header.getUint32(entry, true);
    const fields = entry + idSize;
    const blockSize = header.getUint32(fields, true);
    const size = header.getUint32(fields + 4, true);
    const offset = header.getUint32(fields + 8, true) * blockSize;
    const language = header.getUint32(fields + 12, true);
    const name = language === 0 ? "" : (languages.get(language) ?? `Language ${language}`);
    return new Entry({ id: String(id), type, language: name }, file, offset, size);
  });
}

// ---------------------------------------------------------------- Banks

/** Reads the media index of a SoundBank (.bnk). Many banks have none, only events and settings. */
export const openBank = Effect.fnUntraced(function* (file: Blob) {
  let index: DataView | null = null;
  let offset = 0;
  while (offset + 8 <= file.size) {
    const chunk = yield* readRange(file, offset, 8);
    const id = readTag(chunk, 0);
    const size = chunk.getUint32(4, true);
    if (offset === 0 && id !== "BKHD")
      return yield* new WwiseError({ message: "This is not a SoundBank." });
    offset += 8;
    if (id === "DIDX") index = yield* readRange(file, offset, size);
    if (id === "DATA" && index) {
      const container: Container = {
        type: "bank",
        entries: readMediaIndex(index, file.slice(offset, offset + size)),
      };
      return container;
    }
    offset += size;
  }
  const empty: Container = { type: "bank", entries: [] };
  return empty;
});

function readMediaIndex(index: DataView, data: Blob): Entry[] {
  // Entries of older banks are shorter, and the version that tells can be scrambled by the game
  const entrySize = !isMediaIndex(index, 16) && isMediaIndex(index, 12) ? 12 : 16;
  return Array.from({ length: Math.floor(index.byteLength / entrySize) }, (_, i) => {
    const offset = index.getUint32(i * entrySize + 4, true);
    const size = index.getUint32(i * entrySize + 8, true);
    const id = String(index.getUint32(i * entrySize, true));
    return new Entry({ id, type: "sound", language: "" }, data, offset, size);
  });
}

/** Whether the index makes sense with this size of entry: the media follow each other. */
function isMediaIndex(index: DataView, entrySize: number): boolean {
  if (index.byteLength % entrySize !== 0) return false;
  let end = 0;
  for (let entry = 0; entry < index.byteLength; entry += entrySize) {
    const offset = index.getUint32(entry + 4, true);
    if (offset < end) return false;
    end = offset + index.getUint32(entry + 8, true);
  }
  return true;
}

// ---------------------------------------------------------------- Any file

/** What a list shows about an entry, after reading a little of it. */
export type Description =
  | { readonly type: "bank"; readonly sounds: number }
  | ({ readonly type: "sound" } & WemSummary)
  | { readonly type: "other"; readonly name: string };

/** Enough for the chunks before the audio, except for a long seek chunk. */
const HEAD_SIZE = 512;

const OTHER_MEDIA: Readonly<Record<string, string>> = {
  PLUG: "Plug-in data",
  MIDI: "MIDI",
  "": "Empty",
};

export const describe = Effect.fnUntraced(function* (file: Blob) {
  const head = yield* readRange(file, 0, HEAD_SIZE);
  const tag = readTag(head, 0);
  if (tag === "BKHD") {
    const bank = yield* openBank(file);
    return { type: "bank", sounds: bank.entries.length } as Description;
  }
  if (tag === "RIFF" || tag === "RIFX")
    return yield* attempt((): Description => ({ type: "sound", ...summarizeWem(head, file.size) }));
  return { type: "other", name: OTHER_MEDIA[tag] ?? "Unknown data" } as Description;
});

/** Opens a file as whatever it is. Returns null for a single sound. */
export const openContainer = Effect.fnUntraced(function* (file: Blob) {
  const head = yield* readRange(file, 0, 4);
  switch (readTag(head, 0)) {
    case "AKPK":
      return yield* openPackage(file);
    case "BKHD":
      return yield* openBank(file);
    case "RIFF":
    case "RIFX":
      return null;
    default:
      return yield* new WwiseError({
        message:
          "This is not a Wwise file. Choose a sound (.wem), SoundBank (.bnk) or package (.pck).",
      });
  }
});
