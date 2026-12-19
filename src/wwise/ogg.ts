/*
 * Remuxes a sound to a whole Ogg file, without re-encoding. The packets and codec headers are
 * the same as in WebM (see webm.ts), so only the container is written here.
 */

import { asciiBytes, type Bytes } from "./bytes.ts";
import { OPUS_RATE } from "./opus.ts";
import type { PacketSound } from "./sound.ts";

/** Pages are closed once they hold this many bytes, like libogg's. */
const OGG_PAGE_SIZE = 4096;
/** A page can't have more segments than this. */
const OGG_MAX_SEGMENTS = 255;

const OGG_CONTINUED = 1;
const OGG_FIRST_PAGE = 2;
const OGG_LAST_PAGE = 4;

/** For Ogg's CRC-32, which starts at the highest bit: polynomial 0x04C11DB7. */
const OGG_CRC_TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let value = i << 24;
  for (let bit = 0; bit < 8; bit++) value = (value << 1) ^ (value < 0 ? 0x04c11db7 : 0);
  return value;
});

function oggChecksum(bytes: Bytes): number {
  let value = 0;
  for (let i = 0; i < bytes.length; i++)
    value = (value << 8) ^ OGG_CRC_TABLE[(value >>> 24) ^ bytes[i]];
  return value >>> 0;
}

/** Splits packets into pages. */
class OggWriter {
  readonly pages: Bytes[] = [];
  private readonly serial: number;
  private segments: Uint8Array[] = [];
  private size = 0;
  /** The granule position of the last packet that ends on this page, or -1 if none does. */
  private granule = -1;
  private continued = false;

  /** @param serial Identifies the stream */
  constructor(serial: number) {
    this.serial = serial;
  }

  /** @param granule Sample position at the end of the packet */
  addPacket(packet: Bytes, granule: number) {
    if (this.size >= OGG_PAGE_SIZE) this.endPage();
    // A packet ends with the first segment of less than 255 bytes, which can be empty
    for (let offset = 0; offset <= packet.length; offset += 255) {
      if (this.segments.length === OGG_MAX_SEGMENTS) {
        this.endPage();
        this.continued = offset > 0;
      }
      const segment = packet.subarray(offset, offset + 255);
      this.segments.push(segment);
      this.size += segment.length;
    }
    this.granule = granule;
  }

  endPage(isLast: boolean = false) {
    const headerSize = 27 + this.segments.length;
    const page = new Uint8Array(headerSize + this.size);
    const view = new DataView(page.buffer);
    page.set(asciiBytes("OggS"));
    page[5] =
      (this.continued ? OGG_CONTINUED : 0) |
      (this.pages.length === 0 ? OGG_FIRST_PAGE : 0) |
      (isLast ? OGG_LAST_PAGE : 0);
    view.setBigInt64(6, BigInt(this.granule), true);
    view.setUint32(14, this.serial, true);
    view.setUint32(18, this.pages.length, true);
    page[26] = this.segments.length;
    let offset = headerSize;
    for (const [i, segment] of this.segments.entries()) {
      page[27 + i] = segment.length;
      page.set(segment, offset);
      offset += segment.length;
    }
    view.setUint32(22, oggChecksum(page), true); // Over the page with 0 in this field
    this.pages.push(page);

    this.segments = [];
    this.size = 0;
    this.granule = -1;
    this.continued = false;
  }
}

function buildOpusTags(): Bytes {
  const vendor = asciiBytes("Remuxed from Wwise");
  const tags = new Uint8Array(8 + 4 + vendor.length + 4); // Ends with the number of comments: 0
  tags.set(asciiBytes("OpusTags"));
  new DataView(tags.buffer).setUint32(8, vendor.length, true);
  tags.set(vendor, 12);
  return tags;
}

/** Writes the whole sound. This reads every packet, so call it only when the file is wanted. */
export function muxOgg(sound: PacketSound): Blob {
  if (sound.ogg) return new Blob([sound.ogg], { type: "audio/ogg" });
  const { packets, codecDelay, totalSamples, vorbis } = sound;
  const writer = new OggWriter(Math.floor(Math.random() * 2 ** 32));

  // The first header has a page of its own, and so do the others together
  const [first, ...others] = vorbis
    ? [vorbis.identification, vorbis.comment, vorbis.setup]
    : [sound.codecPrivate, buildOpusTags()];
  writer.addPacket(first, 0);
  writer.endPage();
  for (const header of others) writer.addPacket(header, 0);
  writer.endPage();

  // The last position says where the sound ends, which is how Ogg trims the last packet
  const scale = vorbis ? 1 : OPUS_RATE / sound.format.sampleRate;
  const soundEnd = codecDelay + totalSamples;
  for (let i = 0; i < packets.count; i++) {
    const end = i + 1 < packets.count ? packets.starts[i + 1] : packets.end;
    writer.addPacket(sound.getPacket(i), Math.round(Math.min(end, soundEnd) * scale));
    if (end >= soundEnd) break;
    // The position of the first page says where the sound starts, and that of the last where it
    // ends. A short sound would fit on one page, and then players trim the wrong amount.
    if (i === 1) writer.endPage();
  }
  writer.endPage(true);
  return new Blob(writer.pages, { type: "audio/ogg" });
}
