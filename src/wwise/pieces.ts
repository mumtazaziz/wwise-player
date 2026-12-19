import type { Bytes } from "./bytes.ts";

/**
 * A sound in a form that Media Source Extensions takes. After the start, the rest is made in
 * segments of about a second, when they are needed and from any frame.
 */
export interface SoundPieces {
  /** For MediaSource.addSourceBuffer */
  readonly mimeType: string;
  /** Packets, or blocks of samples */
  readonly frameCount: number;
  /** What comes before the first segment */
  readonly makeStart: () => Bytes;
  /** Where a segment that starts at a frame should end: the index after its last frame */
  readonly getSegmentEnd: (first: number) => number;
  /** Makes the segment with the frames from first to last - 1 */
  readonly makeSegment: (first: number, last: number) => Bytes;
  /** The frame to start from so that the sound is right at a time, in seconds */
  readonly getFrameAt: (seconds: number) => number;
}
