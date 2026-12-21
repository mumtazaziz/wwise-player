import type { Bytes } from "./bytes";

/** The fields of the "fmt " chunk that all codecs have. */
export interface WemFormat {
  readonly tag: number;
  readonly channels: number;
  readonly sampleRate: number;
  readonly bitsPerSample: number;
  /** Samples per packet, for Opus only */
  readonly samplesPerBlock: number;
  /** 1 for speakers, 2 for ambisonics */
  readonly channelType: number;
  /** WAVE speaker bits, if channelType is 1 */
  readonly speakerMask: number;
}

/** A parsed RIFF file. The views share the buffer that was passed in. */
export interface WemFile {
  readonly format: WemFormat;
  /** The whole "fmt " chunk */
  readonly fmt: DataView<ArrayBuffer>;
  /** The "data" chunk, up to the end of the file */
  readonly data: Bytes;
  /** The "seek" chunk, which has the Opus packet sizes */
  readonly seek: DataView<ArrayBuffer> | null;
  /** The file ends before its data chunk does */
  readonly truncated: boolean;
}

interface SoundBase {
  readonly format: WemFormat;
  /** Per channel: what the header says, or what is there if the file is truncated */
  readonly totalSamples: number;
  /** In seconds */
  readonly duration: number;
  readonly truncated: boolean;
}

/** A sound that is stored as samples. */
export interface PcmSound extends SoundBase {
  readonly kind: "pcm";
  readonly codec: "pcm" | "pcm24" | "float";
  /**
   * Where the whole samples are in the WEM, in bytes. They are interleaved and little-endian. They
   * are not read here: a WAV file can take them straight from the WEM.
   */
  readonly dataStart: number;
  readonly dataSize: number;
}

/** A sound made of small blocks that can each be decoded on their own. See adpcm.ts. */
export interface AdpcmSound extends SoundBase {
  readonly kind: "adpcm";
  readonly codec: "ptadpcm" | "ima";
  /** The blocks, as they are in the file */
  readonly data: Bytes;
}

/** Where each packet is, and when it plays. All arrays have one item per packet. */
export interface PacketIndex {
  readonly count: number;
  /** From the start of the sound's `source` */
  readonly offsets: Uint32Array;
  readonly sizes: Uint32Array;
  /** First sample that the packet produces */
  readonly starts: Float64Array;
  /** Vorbis only: 1 for a long block */
  readonly long: Uint8Array;
  /** Sample after the last one */
  readonly end: number;
}

/** A codebook that a sound uses. */
export interface CodebookUse {
  /** In the runtime's library */
  readonly index: number;
  /** In bytes */
  readonly packedSize: number;
}

/** What was rebuilt, for showing to the user. */
export interface VorbisRebuild {
  readonly identification: Bytes;
  readonly comment: Bytes;
  readonly setup: Bytes;
  /** Size of the setup packet in the WEM */
  readonly packedSetupSize: number;
  readonly codebooks: readonly CodebookUse[];
  /** How many codebooks the runtime's library has */
  readonly librarySize: number;
  readonly modes: number;
  /** Short and long, in samples */
  readonly blockSizes: readonly [number, number];
}

/** A sound made of packets, which is ready to be remuxed. */
export interface PacketSound extends SoundBase {
  readonly kind: "packets";
  readonly codec: "vorbis" | "opus" | "ogg-opus";
  /** For MediaSource.addSourceBuffer */
  readonly mimeType: string;
  readonly packets: PacketIndex;
  /** What the packet offsets refer to: the data chunk, or the joined packets of an Ogg file */
  readonly source: Bytes;
  readonly codecPrivate: Bytes;
  /** Samples to drop at the start, for Opus */
  readonly codecDelay: number;
  /** Seconds to decode before a seek target */
  readonly preRoll: number;
  /** Returns the packet as WebM and Ogg need it */
  readonly getPacket: (index: number) => Bytes;
  readonly vorbis: VorbisRebuild | null;
  /** The Ogg file that the WEM already holds, if it is whole */
  readonly ogg: Bytes | null;
}

export type Sound = PcmSound | AdpcmSound | PacketSound;
