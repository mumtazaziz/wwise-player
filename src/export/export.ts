import { Effect } from "effect";
import { WwiseError } from "../wwise/errors.ts";
import type { ExportReply } from "./worker.ts";

const makeWorker = Effect.acquireRelease(
  Effect.sync(() => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })),
  (worker) => Effect.sync(() => worker.terminate()),
);

/**
 * Makes an Ogg file from a WEM that has packets, and a WAV file from any other.
 *
 * This goes through the whole sound, which would freeze the page for a moment if the sound is long.
 * So it runs in a worker, which is stopped if the effect is interrupted. The files are passed as
 * Blobs, so that their contents aren't copied.
 */
export const exportWem = Effect.fn("exportWem")(function* (wem: Blob) {
  const worker = yield* makeWorker;
  return yield* Effect.callback<Blob, WwiseError>((resume) => {
    worker.addEventListener("message", ({ data }: MessageEvent<ExportReply>) => {
      resume(
        data.file
          ? Effect.succeed(data.file)
          : Effect.fail(new WwiseError({ message: data.error ?? "" })),
      );
    });
    worker.addEventListener("error", (cause) => {
      const message = `This sound could not be converted. ${cause.message ?? ""}`.trim();
      resume(Effect.fail(new WwiseError({ message, cause })));
    });
    worker.postMessage(wem);
  });
}, Effect.scoped);
