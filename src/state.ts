import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { exportWem } from "./export/export.ts";
import { INITIAL_PROGRESS, openPlayback, type Progress } from "./player/playback.ts";
import { download } from "./ui/download.ts";
import { describe, type Entry, openContainer } from "./wwise/container.ts";
import { attempt, toWwiseError } from "./wwise/errors.ts";
import { openWem } from "./wwise/wem.ts";

/** What the user is looking at. */
export interface Place {
  /** The file that was chosen */
  readonly file: File;
  /** The bank that was opened in it, if it is a package */
  readonly bank: Entry | null;
  /** The sound that was picked from the list, if it is a package or bank */
  readonly sound: Entry | null;
}

export const placeAtom = Atom.keepAlive(Atom.make<Place | null>(null));

/**
 * Makes one atom for each file. Atom.family is no good for this: it compares keys by their
 * properties, and a Blob has none, so it would take every file for the same one.
 */
function perFile<A extends object>(make: (file: Blob) => A): (file: Blob) => A {
  const atoms = new WeakMap<Blob, A>();
  return (file) => {
    let atom = atoms.get(file);
    if (!atom) atoms.set(file, (atom = make(file)));
    return atom;
  };
}

/** The package or bank in a file, or null if the file is a single sound. */
export const containerAtom = perFile((file) => Atom.make(openContainer(file)));

/** Read when a row comes into view, and kept for a while in case it comes back. */
export const descriptionAtom = perFile((file) =>
  Atom.make(describe(file)).pipe(Atom.setIdleTTL("1 minute")),
);

export const soundAtom = perFile((file) =>
  Atom.make(
    Effect.tryPromise({ try: () => file.arrayBuffer(), catch: toWwiseError }).pipe(
      Effect.flatMap((buffer) => attempt(() => openWem(buffer))),
    ),
  ),
);

/** The sound as an ordinary audio file: Ogg or WAV. */
const exportAtom = perFile((file) => Atom.make(exportWem(file)));

/** Saves the sound under a name, and shows how that went. */
export const downloadAtom = perFile((file) =>
  Atom.fn((name: string, get) =>
    Effect.map(get.result(exportAtom(file)), (exported) => download(exported, name)),
  ),
);

export const progressAtom = perFile(() => Atom.make<Progress>(INITIAL_PROGRESS));

/** The audio element that plays a file. Playback stops at once when nothing uses this any more. */
export const playbackAtom = perFile((file) =>
  Atom.make((get) =>
    Effect.gen(function* () {
      const sound = yield* get.result(soundAtom(file));
      const progress = progressAtom(file);
      get.set(progress, INITIAL_PROGRESS);
      // Playback needs the WAV file too, so keep it for a download
      if (sound.kind === "pcm") get.mount(exportAtom(file));
      const wav = get.resultOnce(exportAtom(file));
      return yield* openPlayback(sound, wav, (value) => get.set(progress, value));
    }),
  ).pipe(Atom.setIdleTTL(0)),
);

/** How a list was left, for when the user comes back to it from a bank. */
export interface ListState {
  readonly filter: string;
  /** In pixels */
  readonly scroll: number;
}

export const listAtom = perFile(() =>
  Atom.keepAlive(Atom.make<ListState>({ filter: "", scroll: 0 })),
);
