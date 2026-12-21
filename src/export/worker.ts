import { toWwiseError } from "../wwise/errors";
import { muxOgg } from "../wwise/ogg";
import { writeWav } from "../wwise/wav";
import { openWem } from "../wwise/wem";

/** What the worker answers: a file, or why it couldn't be made. */
export type ExportReply =
  | { readonly file: Blob; readonly error: null }
  | { readonly file: null; readonly error: string };

async function exportWem(wem: Blob): Promise<ExportReply> {
  try {
    const sound = openWem(await wem.arrayBuffer());
    return { file: sound.kind === "packets" ? muxOgg(sound) : writeWav(sound), error: null };
  } catch (cause) {
    // Only plain data gets through to the page, so not the error itself
    return { file: null, error: toWwiseError(cause).message };
  }
}

self.addEventListener("message", ({ data }: MessageEvent<Blob>) => {
  void exportWem(data).then((reply) => self.postMessage(reply));
});
