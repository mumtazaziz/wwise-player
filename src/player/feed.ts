import { Effect, Queue } from "effect";
import { attempt, WwiseError } from "../wwise/errors.ts";
import type { PacketSound } from "../wwise/sound.ts";
import { clusterEnd, muxCluster, muxInit, packetAtTime } from "../wwise/webm.ts";
import type { Range } from "./ranges.ts";

/** How far ahead of the playback position to remux, in seconds. */
const BUFFER_AHEAD = 20;
/** How much to keep behind the playback position, in seconds. */
const BUFFER_BEHIND = 20;

export interface FeedEvents {
  /** These packets have been remuxed. */
  readonly onRemux: (packets: Range) => void;
  /** The buffered range has changed. */
  readonly onBuffer: () => void;
}

/** Waits for one event. */
const waitFor = (target: EventTarget, type: string): Effect.Effect<void> =>
  Effect.callback((resume, signal) => {
    target.addEventListener(type, () => resume(Effect.void), { once: true, signal });
  });

/** Listens until the scope closes. */
const listen = (target: EventTarget, type: string, listener: () => void) =>
  Effect.acquireRelease(
    Effect.sync(() => target.addEventListener(type, listener)),
    () => Effect.sync(() => target.removeEventListener(type, listener)),
  );

/** Where the buffered range around the playback position ends, or null if there is none. */
function getBufferedEnd({ buffered, currentTime }: HTMLAudioElement): number | null {
  for (let i = 0; i < buffered.length; i++) {
    // The start of a file can be buffered a few milliseconds late
    if (buffered.start(i) <= currentTime + 0.1 && currentTime <= buffered.end(i))
      return buffered.end(i);
  }
  return null;
}

const isQuotaError = (error: WwiseError) =>
  error.cause instanceof DOMException && error.cause.name === "QuotaExceededError";

/**
 * Feeds an audio element through Media Source Extensions, and remuxes only what it needs. Runs
 * until it is interrupted, because the user can always seek back.
 *
 * The source buffer always holds one continuous range. Seeking outside it empties the buffer and
 * starts again from the packet at the new position.
 */
export const feed = Effect.fn("feed")(function* (
  audio: HTMLAudioElement,
  sound: PacketSound,
  events: FeedEvents,
) {
  if (!("MediaSource" in globalThis) || !MediaSource.isTypeSupported(sound.mimeType)) {
    return yield* new WwiseError({
      message: `This browser can't play ${sound.mimeType} through Media Source Extensions. You can still download the sound.`,
    });
  }

  // Playback wakes the loop up. One wake-up is enough, however many events there were.
  const wakeUps = yield* Queue.sliding<void>(1);
  const wakeUp = () => {
    Queue.offerUnsafe(wakeUps, undefined);
  };
  let restart = false;
  yield* listen(audio, "timeupdate", wakeUp);
  yield* listen(audio, "seeking", () => {
    if (getBufferedEnd(audio) === null) restart = true;
    wakeUp();
  });

  const mediaSource = new MediaSource();
  const url = yield* Effect.acquireRelease(
    Effect.sync(() => URL.createObjectURL(mediaSource)),
    (url) => Effect.sync(() => URL.revokeObjectURL(url)),
  );
  audio.src = url;
  yield* waitFor(mediaSource, "sourceopen");

  const buffer = yield* attempt(() => {
    const buffer = mediaSource.addSourceBuffer(sound.mimeType);
    mediaSource.duration = sound.duration;
    buffer.appendWindowEnd = sound.duration;
    return buffer;
  });
  /** Starts a change of the buffer, and waits until it is done. */
  const update = Effect.fnUntraced(function* (change: () => void) {
    yield* attempt(change);
    if (buffer.updating) yield* waitFor(buffer, "updateend");
    events.onBuffer();
  });

  yield* update(() => buffer.appendBuffer(muxInit(sound)));
  let nextPacket = 0;
  while (true) {
    // The element reports this error itself, and the buffer takes nothing more
    if (audio.error) return yield* Effect.never;

    if (restart) {
      restart = false;
      nextPacket = packetAtTime(sound, audio.currentTime);
      yield* update(() => buffer.remove(0, Infinity));
      continue;
    }

    const bufferedEnd = getBufferedEnd(audio);
    const isAhead = bufferedEnd !== null && bufferedEnd - audio.currentTime >= BUFFER_AHEAD;
    if (nextPacket >= sound.packets.count || isAhead) {
      if (nextPacket >= sound.packets.count && mediaSource.readyState === "open")
        yield* attempt(() => mediaSource.endOfStream());
      yield* Queue.take(wakeUps);
      continue;
    }

    const { buffered } = buffer;
    if (buffered.length > 0 && buffered.start(0) < audio.currentTime - BUFFER_BEHIND * 1.5) {
      const end = audio.currentTime - BUFFER_BEHIND;
      yield* update(() => buffer.remove(0, end));
      continue;
    }

    const end = clusterEnd(sound, nextPacket);
    const cluster = yield* attempt(() => muxCluster(sound, nextPacket, end));
    const isAppended = yield* update(() => buffer.appendBuffer(cluster)).pipe(
      Effect.as(true),
      // With a full buffer, wait for playback to move on
      Effect.catchIf(isQuotaError, () => Effect.as(Queue.take(wakeUps), false)),
    );
    if (isAppended) {
      events.onRemux([nextPacket, end]);
      nextPacket = end;
    }
  }
});
