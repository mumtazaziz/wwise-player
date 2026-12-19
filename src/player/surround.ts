import type { Sound } from "../wwise/sound.ts";
import { getSpeakers, VORBIS_OUTPUT_ORDER } from "../wwise/speakers.ts";

/**
 * Mixes a surround sound to stereo.
 *
 * The browser can't be left to do this. Wwise keeps the channels of its Vorbis packets in WAVE
 * order, so a decoder that expects Vorbis order mixes them up: in 5.1, the right channel comes out
 * of the center speaker. The channels are renamed here to what they really are.
 */
export function connectSpeakers(
  context: AudioContext,
  audio: HTMLAudioElement,
  { codec, format }: Sound,
): void {
  const { channels } = format;
  const source = context.createMediaElementSource(audio);
  const splitter = context.createChannelSplitter(channels);
  const merger = context.createChannelMerger(2);
  const speakers = getSpeakers(format);
  const order = codec === "vorbis" ? VORBIS_OUTPUT_ORDER[channels] : undefined;

  source.connect(splitter);
  for (let output = 0; output < channels; output++) {
    const [, left, right] = speakers[order ? order[output] : output];
    for (const [side, volume] of [left, right].entries()) {
      if (volume > 0) {
        const gain = new GainNode(context, { gain: volume });
        splitter.connect(gain, output).connect(merger, 0, side);
      }
    }
  }
  merger.connect(context.destination);
}
