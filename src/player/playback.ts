import { Effect } from "effect";
import { attempt, WwiseError } from "../wwise/errors.ts";
import { decodeToPieces } from "../wwise/mp4.ts";
import type { Sound } from "../wwise/sound.ts";
import { remuxToPieces } from "../wwise/webm.ts";
import { feed } from "./feed.ts";
import { addRange, type Range } from "./ranges.ts";
import { connectSpeakers } from "./surround.ts";

/** What has happened so far. Each change is a new object. */
export interface Progress {
  /** In seconds */
  readonly position: number;
  /** What the browser holds now, in seconds */
  readonly buffered: readonly Range[];
  /** The packets that have been remuxed at least once, by index. For ADPCM, the decoded frames. */
  readonly remuxed: readonly Range[];
  readonly error: WwiseError | null;
}

export const INITIAL_PROGRESS: Progress = { position: 0, buffered: [], remuxed: [], error: null };

const playWav = Effect.fnUntraced(function* (
  audio: HTMLAudioElement,
  wav: Effect.Effect<Blob, WwiseError>,
) {
  const file = yield* wav;
  const url = yield* Effect.acquireRelease(
    Effect.sync(() => URL.createObjectURL(file)),
    (url) => Effect.sync(() => URL.revokeObjectURL(url)),
  );
  audio.src = url;
  return yield* Effect.never;
});

const failure = (audio: HTMLAudioElement): Effect.Effect<never, WwiseError> =>
  Effect.callback((resume, signal) => {
    const onError = () => {
      const message =
        `This browser can't play this sound, but you can still download it. ${audio.error?.message ?? ""}`.trim();
      resume(new WwiseError({ message, cause: audio.error }));
    };
    audio.addEventListener("error", onError, { once: true, signal });
  });

/**
 * Makes an audio element that plays a sound until the scope closes.
 *
 * The element is always a new one: once it has been connected to an AudioContext, it can't be freed
 * from it.
 *
 * @param wav The sound as a WAV file. It is only used for PCM.
 */
export const openPlayback = Effect.fn("openPlayback")(function* (
  sound: Sound,
  wav: Effect.Effect<Blob, WwiseError>,
  onProgress: (progress: Progress) => void,
) {
  const audio = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const audio = document.createElement("audio");
      audio.controls = true;
      return audio;
    }),
    (audio) =>
      Effect.sync(() => {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      }),
  );

  if (sound.format.channels > 2) {
    const context = yield* Effect.acquireRelease(
      Effect.sync(() => new AudioContext()),
      (context) => Effect.promise(() => context.close()),
    );
    connectSpeakers(context, audio, sound);
    // Browsers only let an AudioContext start after the user has done something
    audio.addEventListener("play", () => void context.resume());
  }

  let progress = INITIAL_PROGRESS;
  const report = (change: Partial<Progress>) => {
    const { buffered } = audio;
    progress = {
      ...progress,
      position: audio.currentTime,
      buffered: Array.from({ length: buffered.length }, (_, i): Range => [
        buffered.start(i),
        buffered.end(i),
      ]),
      ...change,
    };
    onProgress(progress);
  };
  for (const type of ["timeupdate", "seeking"]) audio.addEventListener(type, () => report({}));

  const play =
    sound.kind === "pcm"
      ? playWav(audio, wav)
      : attempt(() =>
          sound.kind === "packets" ? remuxToPieces(sound) : decodeToPieces(sound),
        ).pipe(
          Effect.flatMap((pieces) =>
            feed(audio, pieces, sound.duration, {
              onAppend: (frames) => report({ remuxed: addRange(progress.remuxed, frames) }),
              onBuffer: () => report({}),
            }),
          ),
        );
  yield* play.pipe(
    Effect.raceFirst(failure(audio)),
    Effect.catchTag("WwiseError", (error) => Effect.sync(() => report({ error }))),
    Effect.scoped,
    Effect.forkScoped,
  );
  return audio;
});
