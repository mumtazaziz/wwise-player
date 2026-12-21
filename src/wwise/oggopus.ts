/*
 * Reads the Opus of Wwise 2018 and 2019. Its data chunk is a whole Ogg Opus file, and the runtime
 * gives that to the opusfile library. MSE takes no Ogg, so the packets are taken out here.
 */

import { type Bytes, concat, readTag } from "./bytes";
import { WwiseError } from "./errors";
import { OPUS_RATE } from "./opus";
import type { PacketSound, WemFile } from "./sound";

const PAGE_HEADER_SIZE = 27;
const PAGE_CONTINUED = 1;

interface OggStream {
  readonly packets: readonly Bytes[];
  /** The position that the last page states, or -1 */
  readonly granule: number;
  /** From the first page to the end of the last whole one */
  readonly file: Bytes;
}

/** Collects the packets of the first stream in an Ogg file, as far as they are complete. */
function readOgg(data: Bytes): OggStream {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // Some games have data of their own before the first page
  let start = 0;
  while (start + PAGE_HEADER_SIZE <= data.length && readTag(view, start) !== "OggS") start++;

  const packets: Bytes[] = [];
  let pending: Bytes[] = [];
  /** The page starts in the middle of a packet, and the start of that is missing */
  let skipping = false;
  let serial: number | null = null;
  let granule = -1;
  let offset = start;
  while (offset + PAGE_HEADER_SIZE <= data.length && readTag(view, offset) === "OggS") {
    const lacing = data.subarray(
      offset + PAGE_HEADER_SIZE,
      offset + PAGE_HEADER_SIZE + data[offset + 26]!,
    );
    let position = offset + PAGE_HEADER_SIZE + data[offset + 26]!;
    const end = lacing.reduce((sum, size) => sum + size, position);
    const pageSerial = view.getUint32(offset + 14, true);
    serial ??= pageSerial;
    if (pageSerial === serial) {
      const isContinued = (data[offset + 5]! & PAGE_CONTINUED) !== 0;
      if (!isContinued) pending = [];
      skipping = isContinued && pending.length === 0;
      for (const size of lacing) {
        if (position + size > data.length) break;
        pending.push(data.subarray(position, position + size));
        position += size;
        if (size === 255) continue; // Goes on in the next segment
        if (!skipping) packets.push(concat(pending));
        pending = [];
        skipping = false;
      }
      if (skipping) pending = [];
      const pageGranule = Number(view.getBigInt64(offset + 6, true));
      if (end <= data.length && pageGranule >= 0) granule = pageGranule;
    }
    if (end > data.length) break;
    offset = end;
  }
  return { packets, granule, file: data.subarray(start, offset) };
}

/** Samples that a packet decodes to, from the first bytes (RFC 6716, section 3.1). */
export function getOpusDuration(packet: Uint8Array): number {
  if (packet.length === 0) return 0;
  const config = packet[0]! >> 3;
  const size = config & 3;
  let frame: number;
  if (config < 12) frame = [480, 960, 1920, 2880][size]!;
  else if (config < 16) frame = config & 1 ? 960 : 480;
  else frame = 120 << size;
  const code = packet[0]! & 3;
  if (code < 3) return frame * (code === 0 ? 1 : 2);
  return packet.length > 1 ? frame * (packet[1]! & 0x3f) : 0;
}

export function openOggOpus(file: WemFile): PacketSound {
  const { fmt, data, truncated } = file;
  const ogg = readOgg(data);
  const [head, , ...rest] = ogg.packets; // The second has the tags
  if (!head || head.length < 19 || readTag(new DataView(head.buffer), 0) !== "Opus")
    throw new WwiseError({ message: "This WEM has no Ogg Opus stream where it should be." });
  const audio = rest.filter((packet) => getOpusDuration(packet) > 0);

  const codecDelay = new DataView(head.buffer).getUint16(10, true);
  const starts = new Float64Array(audio.length + 1);
  for (const [i, packet] of audio.entries()) starts[i + 1] = starts[i]! + getOpusDuration(packet);

  const stated = fmt.byteLength >= 28 ? fmt.getUint32(24, true) : 0;
  const ending = ogg.granule > codecDelay ? ogg.granule - codecDelay : Infinity;
  const totalSamples = Math.min(stated || ending, Math.max(0, starts[audio.length]! - codecDelay));
  // Only the last packet can be trimmed, so leave out any that come after the end
  let count = audio.length;
  while (count > 1 && starts[count - 1]! >= codecDelay + totalSamples) count--;

  const used = audio.slice(0, count);
  const sizes = Uint32Array.from(used, (packet) => packet.length);
  const offsets = new Uint32Array(count);
  for (let i = 1; i < count; i++) offsets[i] = offsets[i - 1]! + sizes[i - 1]!;

  return {
    kind: "packets",
    codec: "ogg-opus",
    mimeType: 'audio/webm; codecs="opus"',
    format: { ...file.format, channels: head[9]! },
    totalSamples,
    duration: totalSamples / OPUS_RATE,
    packets: {
      count,
      offsets,
      sizes,
      starts: starts.subarray(0, count),
      long: new Uint8Array(0),
      end: starts[count]!,
    },
    source: concat(used),
    codecPrivate: head,
    codecDelay,
    preRoll: 0.08,
    getPacket: (index) => used[index]!,
    vorbis: null,
    ogg: truncated ? null : ogg.file,
    truncated,
  };
}
