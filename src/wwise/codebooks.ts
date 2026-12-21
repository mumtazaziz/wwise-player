/**
 * Loads the Vorbis codebooks that WEM files refer to by index instead of storing them. They are
 * those of aoTuV beta 6.03, in codebooks.bin, which scripts/make-codebooks.ts makes.
 *
 * aoTuV - Copyright (c) 2003-2011 Aoyumi
 * libvorbis - Copyright (c) 2002-2010 Xiph.org Foundation
 * Available under the BSD-style license in public/aotuv-license.txt.
 *
 * Only Vorbis needs them, so they are a file of their own: other sounds never load it, and the page
 * and the export worker share one download.
 */

import type { Bytes } from "./bytes";
import codebooksUrl from "./codebooks.bin?url";
import { WwiseError } from "./errors";

/** Each codebook in Wwise's compact form: see expandCodebook in vorbis.ts. */
export type CodebookLibrary = readonly Bytes[];

/**
 * Splits codebooks.bin: a little-endian u16 count, as many u16 sizes, then the codebooks
 * themselves.
 */
export function unpackCodebooks(bytes: Bytes): CodebookLibrary {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(0, true);
  let offset = 2 + count * 2;
  return Array.from({ length: count }, (_, i) => {
    const start = offset;
    offset += view.getUint16(2 + i * 2, true);
    return bytes.subarray(start, offset);
  });
}

let library: Promise<CodebookLibrary> | null = null;

/** Fetches the codebooks once. A failed fetch is tried again the next time. */
export function loadCodebooks(): Promise<CodebookLibrary> {
  library ??= fetch(codebooksUrl)
    .then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return unpackCodebooks(new Uint8Array(await response.arrayBuffer()));
    })
    .catch((cause: unknown) => {
      library = null;
      throw new WwiseError({
        message: `The Vorbis codebooks could not be loaded. ${String(cause)}`,
        cause,
      });
    });
  return library;
}
