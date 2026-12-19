import { Effect } from "effect";
import { toWwiseError, type WwiseError } from "./errors.ts";

/** Bytes that browser APIs accept: those never take shared memory. */
export type Bytes = Uint8Array<ArrayBuffer>;

/** Reads a part of a file, or less if the file ends first. */
export const readRange = (
  file: Blob,
  offset: number,
  size: number,
): Effect.Effect<DataView<ArrayBuffer>, WwiseError> =>
  Effect.tryPromise({
    try: async () => new DataView(await file.slice(offset, offset + size).arrayBuffer()),
    catch: toWwiseError,
  });

/** The four characters that name a file type or a chunk. */
export function readTag(view: DataView, offset: number): string {
  if (offset + 4 > view.byteLength) return "";
  return String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset, 4));
}

export function concat(parts: readonly Uint8Array[]): Bytes {
  const output = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

export function asciiBytes(text: string): Bytes {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}
