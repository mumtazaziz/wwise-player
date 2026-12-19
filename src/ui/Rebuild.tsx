import { useAtomValue } from "@effect/atom-react";
import type { ReactNode } from "react";
import { progressAtom } from "../state.ts";
import { PACKED_CODEBOOK_COUNT } from "../wwise/codebooks.ts";
import type { PacketSound, Sound, VorbisRebuild } from "../wwise/sound.ts";
import { packetAtTime } from "../wwise/webm.ts";
import { formatNumber, formatSize } from "./format.ts";

/** Explains what it took to make the sound playable. */
export function Rebuild({ file, sound }: { file: Blob; sound: Sound }) {
  return (
    <details className="border-t border-line pt-4">
      <summary className="cursor-pointer text-lg font-semibold">What was rebuilt</summary>
      <div className="mt-2 space-y-3">
        <RebuildContent file={file} sound={sound} />
      </div>
    </details>
  );
}

function RebuildContent({ file, sound }: { file: Blob; sound: Sound }) {
  if (sound.kind === "pcm") {
    return <p>Only the header. The samples are copied as they are to a WAV file.</p>;
  }
  if (sound.kind === "adpcm") {
    return (
      <>
        <p>
          Nothing: browsers don&rsquo;t know this codec, so the sound is decoded while it plays.
          Each block has 64 samples per channel in 36 bytes. A block starts with its own state, so
          it can be decoded without the ones before it.
        </p>
        <p>
          Browsers can&rsquo;t stream plain samples in pieces, but they can stream FLAC. So the
          samples are put in FLAC frames, uncompressed.{" "}
          {sound.codec === "ptadpcm"
            ? "A download has the same samples in a WAV file."
            : "A download isn\u2019t decoded."}
        </p>
      </>
    );
  }
  if (sound.codec === "ogg-opus") {
    return (
      <p>
        Only the container. This WEM has a whole Ogg Opus file inside, but browsers can&rsquo;t
        stream Ogg in pieces. The Opus packets are copied as they are to WebM.{" "}
        {sound.ogg
          ? "Download as Ogg gives you the file from the WEM, unchanged."
          : "The file is cut off, so Download as Ogg makes a new one from what is there."}
      </p>
    );
  }
  if (!sound.vorbis) {
    return (
      <p>
        Only the container. The Opus packets are copied as they are. Their sizes come from the seek
        chunk, and the Opus header from the fmt chunk.
      </p>
    );
  }
  return (
    <>
      <p>
        The compressed audio in a WEM is ordinary Vorbis. Wwise only leaves out what its own decoder
        can work out, so this is put back.
      </p>
      <Headers vorbis={sound.vorbis} />
      <Codebooks vorbis={sound.vorbis} />
      <AudioPackets file={file} sound={sound} vorbis={sound.vorbis} />
    </>
  );
}

const Heading = ({ children }: { children: string }) => (
  <h3 className="mt-6 mb-1 font-semibold">{children}</h3>
);

function Headers({ vorbis }: { vorbis: VorbisRebuild }) {
  const { identification, comment, setup, packedSetupSize } = vorbis;
  const rows = [
    ["Identification", "In the fmt chunk", formatSize(identification.length)],
    ["Comment", "Not stored", formatSize(comment.length)],
    ["Setup", formatSize(packedSetupSize), formatSize(setup.length)],
  ];
  return (
    <>
      <Heading>Headers</Heading>
      <table className="w-full text-left">
        <thead>
          <tr className="text-quiet">
            {["Vorbis header", "In the WEM", "In the WebM"].map((name) => (
              <th key={name} scope="col" className="py-1.5 pr-3 font-normal">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, wem, webm]) => (
            <tr key={name} className="border-t border-line">
              <th scope="row" className="py-1.5 pr-3 font-normal">
                {name}
              </th>
              <td className="py-1.5 pr-3">{wem}</td>
              <td className="py-1.5">{webm}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function Codebooks({ vorbis: { codebooks } }: { vorbis: VorbisRebuild }) {
  const packedSize = codebooks.reduce((size, codebook) => size + codebook.packedSize, 0);
  return (
    <>
      <Heading>Codebooks</Heading>
      <p>
        This sound uses {codebooks.length} codebooks. The WEM names each one with a 10-bit number,
        and the runtime looks it up in its library of {PACKED_CODEBOOK_COUNT}. These take{" "}
        {formatSize(packedSize)} there:
      </p>
      <p className="font-mono text-sm text-quiet [word-spacing:0.4em]">
        {codebooks.map(({ index }) => index).join(" ")}
      </p>
    </>
  );
}

/** The last packet that starts before a time. */
function getPacketAt(sound: PacketSound, time: number): number {
  const { starts, count } = sound.packets;
  const sample = time * sound.format.sampleRate;
  let index = packetAtTime(sound, time);
  while (index + 1 < count && starts[index + 1] <= sample) index++;
  return index;
}

/** The bits in the order that Vorbis reads them. */
function readBits(bytes: Uint8Array, from: number, count: number): string {
  let text = "";
  for (let i = from; i < from + count && i < bytes.length * 8; i++)
    text += (bytes[i >> 3] >> (i & 7)) & 1;
  return text;
}

function AudioPackets({
  file,
  sound,
  vorbis: { modes, blockSizes },
}: {
  file: Blob;
  sound: PacketSound;
  vorbis: VorbisRebuild;
}) {
  const { position } = useAtomValue(progressAtom(file));
  const index = getPacketAt(sound, position);
  const { offsets, sizes, long } = sound.packets;
  const isLong = long[index] === 1;
  const wem = sound.source.subarray(offsets[index], offsets[index] + sizes[index]);
  const xiph = sound.getPacket(index);

  // Each field is one bit: Wwise never has more than two modes
  const fields: Array<[name: string, isAdded: boolean]> = [["packet type", true]];
  if (modes > 1) fields.push(["mode", false]);
  if (isLong) fields.push(["previous is long", true], ["next is long", true]);

  return (
    <>
      <Heading>Audio packets</Heading>
      <p>
        Each packet gets back the{" "}
        <mark className="rounded-sm bg-added px-1 text-inherit">highlighted</mark> bits, and the
        rest moves over to make room. Bits are shown in the order that Vorbis reads them.
      </p>
      <p className="tabular-nums">
        Packet {formatNumber(index)}, a {isLong ? "long" : "short"} block of{" "}
        {formatNumber(blockSizes[isLong ? 1 : 0])} samples
      </p>
      <div className="grid gap-x-3 gap-y-1 sm:grid-cols-[4rem_1fr] sm:gap-y-3">
        <span>WEM</span>
        <Bits>
          <BitField name="mode" bits={readBits(wem, 0, 1)} />
          <BitField name="audio" bits={`${readBits(wem, 1, 24)}…`} />
        </Bits>
        <span>WebM</span>
        <Bits>
          {fields.map(([name, isAdded], i) => (
            <BitField key={name} name={name} bits={readBits(xiph, i, 1)} isAdded={isAdded} />
          ))}
          <BitField name="audio" bits={`${readBits(xiph, fields.length, 24)}…`} />
        </Bits>
      </div>
    </>
  );
}

const Bits = ({ children }: { children: ReactNode }) => (
  <div className="flex min-w-0 gap-1 overflow-x-auto">{children}</div>
);

function BitField({
  name,
  bits,
  isAdded = false,
}: {
  name: string;
  bits: string;
  isAdded?: boolean;
}) {
  return (
    <span className="flex flex-none flex-col text-center last:text-left">
      <code
        className={`rounded-sm border px-2 py-0.5 text-sm ${isAdded ? "border-transparent bg-added" : "border-line bg-panel"}`}
      >
        {bits}
      </code>
      <small className="px-1 text-sm text-quiet">{name}</small>
    </span>
  );
}
