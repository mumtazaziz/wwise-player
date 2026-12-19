import { useAtom, useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type ReactNode, useCallback } from "react";
import { downloadAtom, playbackAtom, progressAtom, soundAtom } from "../state.ts";
import type { Sound } from "../wwise/sound.ts";
import { getSpeakers, VORBIS_OUTPUT_ORDER } from "../wwise/speakers.ts";
import { CODEC_NAMES } from "../wwise/wem.ts";
import { BufferStrip } from "./BufferStrip.tsx";
import { download } from "./download.ts";
import { formatNumber, formatTime } from "./format.ts";
import { Loaded, Message } from "./Message.tsx";
import { Rebuild } from "./Rebuild.tsx";

interface SoundProps {
  readonly file: Blob;
  readonly name: string;
  /** Whether it was picked from a package or bank. It then plays right away. */
  readonly isEntry?: boolean;
}

export function SoundView(props: SoundProps) {
  const result = useAtomValue(soundAtom(props.file));
  return (
    <section aria-label="Sound" className="min-w-0">
      <h2 className="mb-3 text-xl font-semibold wrap-anywhere">{props.name}</h2>
      <Loaded result={result}>{(sound) => <SoundDetails {...props} sound={sound} />}</Loaded>
    </section>
  );
}

function SoundDetails({ file, name, isEntry = false, sound }: SoundProps & { sound: Sound }) {
  const baseName = name.replace(/\.wem$/i, "");
  const format = sound.kind === "packets" ? "Ogg" : "WAV";
  const [exported, startExport] = useAtom(downloadAtom(file));
  return (
    <div className="space-y-5">
      {sound.truncated && (
        <Message>
          {isEntry
            ? "Only the start of this sound is stored here. Games stream the rest from another file with the same ID."
            : "This file ends before its audio does. What is there can be played."}
        </Message>
      )}
      <Player file={file} sound={sound} autoPlay={isEntry} />
      <div>
        <div className="flex flex-wrap gap-3">
          <Button
            isBusy={exported.waiting}
            onClick={() => startExport(`${baseName}.${format.toLowerCase()}`)}
          >
            Download as {format}
          </Button>
          {isEntry && <Button onClick={() => download(file, name)}>Download as WEM</Button>}
        </div>
        {AsyncResult.matchWithError(exported, {
          onInitial: () => null,
          onError: (error) => <Message isError>{error.message}</Message>,
          onDefect: (defect) => <Message isError>Something went wrong. {String(defect)}</Message>,
          onSuccess: () => null,
        })}
        <ExportNote sound={sound} />
      </div>
      <Facts file={file} sound={sound} />
      <Rebuild file={file} sound={sound} />
    </div>
  );
}

function Player({ file, sound, autoPlay }: { file: Blob; sound: Sound; autoPlay: boolean }) {
  const result = useAtomValue(playbackAtom(file));
  const { error } = useAtomValue(progressAtom(file));
  return (
    <Loaded result={result}>
      {(audio) => (
        <div className="space-y-4">
          <AudioElement audio={audio} autoPlay={autoPlay} />
          {error && <Message isError>{error.message}</Message>}
          {sound.kind === "packets" && <BufferStrip file={file} sound={sound} />}
        </div>
      )}
    </Loaded>
  );
}

/** Puts in the element that the playback made. React must not make one: see openPlayback. */
function AudioElement({ audio, autoPlay }: { audio: HTMLAudioElement; autoPlay: boolean }) {
  const ref = useCallback(
    (container: HTMLDivElement | null) => {
      if (!container) return;
      audio.className = "block w-full";
      audio.autoplay = autoPlay;
      container.replaceChildren(audio);
    },
    [audio, autoPlay],
  );
  return <div ref={ref} />;
}

interface ButtonProps {
  readonly onClick: () => void;
  /** Whether it is still at work, and takes no more clicks */
  readonly isBusy?: boolean;
  readonly children: ReactNode;
}

function Button({ onClick, isBusy = false, children }: ButtonProps) {
  return (
    <button
      type="button"
      className="cursor-pointer rounded-md border border-accent bg-panel px-4 py-2 font-semibold text-accent hover:bg-accent hover:text-page aria-disabled:cursor-progress aria-disabled:opacity-60"
      aria-disabled={isBusy}
      onClick={isBusy ? undefined : onClick}
    >
      {children}
    </button>
  );
}

function ExportNote({ sound }: { sound: Sound }) {
  let note: string | null = null;
  if (sound.codec === "ptadpcm") {
    note =
      "The WAV file keeps the PTADPCM, so most players can't open it. Only tools for game audio, " +
      "such as vgmstream, know this codec.";
  } else if (sound.codec === "ima") {
    note =
      "The WAV file keeps the IMA ADPCM, in the variant of the Xbox. Players based on FFmpeg can " +
      "open it, but many others can't.";
  } else if (sound.codec === "vorbis" && sound.format.channels in VORBIS_OUTPUT_ORDER) {
    const names = getSpeakers(sound.format).map(([name]) => name);
    note =
      "Other players will mix up the channels of this Ogg file, because Wwise does not use the " +
      "order of Vorbis and the export leaves them as they are. The order in the file is: " +
      `${names.join(", ")}.`;
  }
  return note && <p className="mt-2 text-sm text-quiet">{note}</p>;
}

function Facts({ file, sound }: { file: Blob; sound: Sound }) {
  const { format, duration, totalSamples } = sound;
  const speakers = getSpeakers(format)
    .map(([name]) => name)
    .join(", ");
  const facts: Array<[name: string, value: string]> = [
    ["Codec", CODEC_NAMES[sound.codec]],
    [
      "Channels",
      format.channels > 2 ? `${format.channels}, mixed to stereo (${speakers})` : speakers,
    ],
    ["Sample rate", `${formatNumber(format.sampleRate)} Hz`],
    ["Length", `${formatTime(duration)} (${formatNumber(totalSamples)} samples)`],
  ];
  if (sound.kind === "packets") {
    const { packets, codecDelay } = sound;
    const atEnd = packets.end - codecDelay - totalSamples;
    facts.push(
      ["Packets", formatNumber(packets.count)],
      [
        "Trimmed",
        `${formatNumber(codecDelay)} samples at the start, ${formatNumber(atEnd)} at the end`,
      ],
    );
  }
  facts.push(["Average bit rate", `${Math.round((file.size * 8) / duration / 1000)} kbit/s`]);

  return (
    <dl>
      {facts.map(([name, value]) => (
        <div key={name} className="grid border-t border-line py-1.5 sm:grid-cols-[9rem_1fr]">
          <dt className="text-quiet">{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
