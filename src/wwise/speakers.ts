import type { WemFormat } from "./sound.ts";

/** A speaker, and how loud it is in the left and right channel of a stereo mix. */
export type Speaker = readonly [name: string, left: number, right: number];

/**
 * The WAVE speakers in the order of their mask bits, with how loud each is in the left and right
 * channel of a stereo mix.
 */
const SPEAKERS: ReadonlyArray<Speaker> = [
  ["front left", 1, 0],
  ["front right", 0, 1],
  ["center", Math.SQRT1_2, Math.SQRT1_2],
  ["LFE", 0, 0],
  ["back left", Math.SQRT1_2, 0],
  ["back right", 0, Math.SQRT1_2],
  ["front left of center", 1, 0],
  ["front right of center", 0, 1],
  ["back center", 0.5, 0.5],
  ["side left", Math.SQRT1_2, 0],
  ["side right", 0, Math.SQRT1_2],
  ["top center", 0.5, 0.5],
  ["top front left", Math.SQRT1_2, 0],
  ["top front center", 0.5, 0.5],
  ["top front right", 0, Math.SQRT1_2],
  ["top back left", Math.SQRT1_2, 0],
  ["top back center", 0.5, 0.5],
  ["top back right", 0, Math.SQRT1_2],
];

/**
 * For each channel that a browser outputs, its index in the Vorbis packet. Vorbis decoders assume
 * that packets are in Vorbis order, and turn that into WAVE order.
 */
export const VORBIS_OUTPUT_ORDER: Readonly<Record<number, readonly number[]>> = {
  3: [0, 2, 1],
  5: [0, 2, 1, 3, 4],
  6: [0, 2, 1, 5, 3, 4],
  7: [0, 2, 1, 6, 5, 3, 4],
  8: [0, 2, 1, 7, 5, 6, 3, 4],
};

/** The speakers of a sound, in the order of its channels. */
export function getSpeakers(format: WemFormat): Array<Speaker> {
  if (format.channelType === 2) {
    // The first ambisonic channel is the whole sound without directions
    return Array.from({ length: format.channels }, (_, i) => [
      `ambisonic ${i}`,
      i === 0 ? 1 : 0,
      i === 0 ? 1 : 0,
    ]);
  }
  if (format.channels === 1) return [["mono", 1, 1]];
  const speakers = SPEAKERS.filter((_, bit) => (format.speakerMask >>> bit) & 1);
  if (speakers.length === format.channels) return speakers;
  return Array.from({ length: format.channels }, (_, i) => [`channel ${i + 1}`, 0.5, 0.5]);
}
