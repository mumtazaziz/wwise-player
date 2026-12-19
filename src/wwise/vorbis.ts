import { bitLength, BitReader, BitWriter, copyBits } from "./bits.ts";
import { type Bytes, concat } from "./bytes.ts";
import { PACKED_CODEBOOK_COUNT, PACKED_CODEBOOKS } from "./codebooks.ts";
import { WwiseError } from "./errors.ts";
import type { CodebookUse, PacketIndex, PacketSound, WemFile, WemFormat } from "./sound.ts";

const VORBIS_FORMAT_SIZE = 66;

/** Wwise's codebook library, unpacked on first use. */
let codebookLibrary: Bytes[] | null = null;

function getCodebookLibrary(): Bytes[] {
  if (!codebookLibrary) {
    const bytes = Uint8Array.from(atob(PACKED_CODEBOOKS), (c) => c.charCodeAt(0));
    const sizes = new DataView(bytes.buffer);
    let offset = PACKED_CODEBOOK_COUNT * 2;
    codebookLibrary = Array.from({ length: PACKED_CODEBOOK_COUNT }, (_, i) => {
      const start = offset;
      offset += sizes.getUint16(i * 2, true);
      return bytes.subarray(start, offset);
    });
  }
  return codebookLibrary;
}

/** The number of multiplicands in a lattice codebook: the largest r where r^dimensions <= entries. */
function latticeValueCount(entries: number, dimensions: number): number {
  let count = 0;
  while ((count + 1) ** dimensions <= entries) count++;
  return count;
}

/**
 * Writes a codebook in Xiph's form. The contents are the same: Wwise drops the sync pattern and
 * uses narrower fields.
 */
function expandCodebook(packed: Bytes, output: BitWriter) {
  const input = new BitReader(packed);
  output.write(0x564342, 24); // "BCV"
  const dimensions = copyBits(input, output, 4, 16);
  const entries = copyBits(input, output, 14, 24);

  const ordered = copyBits(input, output, 1);
  if (ordered) {
    copyBits(input, output, 5); // Length of the first codeword, minus 1
    for (let entry = 0; entry < entries;)
      entry += copyBits(input, output, bitLength(entries - entry));
  } else {
    const lengthBits = input.read(3); // Xiph always uses 5
    const sparse = copyBits(input, output, 1);
    for (let entry = 0; entry < entries; entry++) {
      if (!sparse || copyBits(input, output, 1)) copyBits(input, output, lengthBits, 5);
    }
  }

  const lookupType = copyBits(input, output, 1, 4);
  if (lookupType === 1) {
    copyBits(input, output, 32); // Minimum
    copyBits(input, output, 32); // Delta
    const valueBits = copyBits(input, output, 4) + 1;
    copyBits(input, output, 1); // Whether values are cumulative
    for (let i = latticeValueCount(entries, dimensions); i > 0; i--)
      copyBits(input, output, valueBits);
  }
}

/** Starts a Vorbis header packet. */
function startVorbisHeader(type: number): BitWriter {
  const output = new BitWriter();
  output.write(type, 8);
  for (const c of "vorbis") output.write(c.charCodeAt(0), 8);
  return output;
}

/** Wwise has no such packet: all of it comes from the fmt chunk. */
function buildIdentificationHeader(format: WemFormat, shortBits: number, longBits: number): Bytes {
  const output = startVorbisHeader(1);
  output.write(0, 32); // Version
  output.write(format.channels, 8);
  output.write(format.sampleRate, 32);
  output.write(0, 32); // Maximum bit rate: unknown
  output.write(0, 32); // Nominal
  output.write(0, 32); // Minimum
  output.write(shortBits, 4);
  output.write(longBits, 4);
  output.write(1, 1); // Framing
  return output.finish();
}

function buildCommentHeader(): Bytes {
  const vendor = "Remuxed from Wwise";
  const output = startVorbisHeader(3);
  output.write(vendor.length, 32);
  for (const c of vendor) output.write(c.charCodeAt(0), 8);
  output.write(0, 32); // No comments
  output.write(1, 1); // Framing
  return output.finish();
}

/** Rebuilds the setup header from the WEM's setup packet. */
function rebuildSetupHeader(
  packed: Bytes,
  channels: number,
): { setup: Bytes; codebooks: CodebookUse[]; modeLong: number[] } {
  const input = new BitReader(packed);
  const output = startVorbisHeader(5);
  const library = getCodebookLibrary();

  // Codebooks: 10-bit indices in the WEM, whole tables in Xiph's header
  const codebooks: CodebookUse[] = [];
  const codebookCount = copyBits(input, output, 8) + 1;
  for (let i = 0; i < codebookCount; i++) {
    const index = input.read(10);
    const codebook = library[index];
    if (!codebook)
      throw new WwiseError({ message: `Codebook ${index} is not in Wwise's library.` });
    expandCodebook(codebook, output);
    codebooks.push({ index, packedSize: codebook.length });
  }

  // Time domain transforms: an unused part of the Vorbis format
  output.write(0, 6);
  output.write(0, 16);

  // Floors: always type 1
  const floorCount = copyBits(input, output, 6) + 1;
  for (let i = 0; i < floorCount; i++) {
    output.write(1, 16);
    const partitionClasses: number[] = [];
    for (let n = copyBits(input, output, 5); n > 0; n--)
      partitionClasses.push(copyBits(input, output, 4));

    const classDimensions: number[] = [];
    for (let c = Math.max(-1, ...partitionClasses); c >= 0; c--) {
      classDimensions.push(copyBits(input, output, 3) + 1);
      const subclassBits = copyBits(input, output, 2);
      if (subclassBits > 0) copyBits(input, output, 8); // Master codebook
      for (let n = 2 ** subclassBits; n > 0; n--) copyBits(input, output, 8); // Codebook, plus 1
    }

    copyBits(input, output, 2); // Multiplier, minus 1
    const rangeBits = copyBits(input, output, 4);
    for (const partitionClass of partitionClasses) {
      for (let n = classDimensions[partitionClass]; n > 0; n--) copyBits(input, output, rangeBits);
    }
  }

  // Residues
  const residueCount = copyBits(input, output, 6) + 1;
  for (let i = 0; i < residueCount; i++) {
    copyBits(input, output, 2, 16); // Type
    copyBits(input, output, 24); // Begin
    copyBits(input, output, 24); // End
    copyBits(input, output, 24); // Partition size, minus 1
    const classifications = copyBits(input, output, 6) + 1;
    copyBits(input, output, 8); // Codebook of the classifications

    let books = 0;
    for (let n = 0; n < classifications; n++) {
      books += countBits(copyBits(input, output, 3));
      if (copyBits(input, output, 1)) books += countBits(copyBits(input, output, 5));
    }
    for (; books > 0; books--) copyBits(input, output, 8);
  }

  // Mappings: always type 0
  const mappingCount = copyBits(input, output, 6) + 1;
  const channelBits = bitLength(channels - 1);
  for (let i = 0; i < mappingCount; i++) {
    output.write(0, 16);
    const submaps = copyBits(input, output, 1) ? copyBits(input, output, 4) + 1 : 1;
    if (copyBits(input, output, 1)) {
      for (let steps = copyBits(input, output, 8) + 1; steps > 0; steps--) {
        copyBits(input, output, channelBits); // Magnitude channel
        copyBits(input, output, channelBits); // Angle channel
      }
    }
    if (copyBits(input, output, 2) !== 0)
      throw new WwiseError({ message: "The Vorbis setup packet is damaged." });
    if (submaps > 1) {
      for (let channel = 0; channel < channels; channel++) copyBits(input, output, 4);
    }
    for (let n = 0; n < submaps; n++) {
      copyBits(input, output, 8); // Unused
      copyBits(input, output, 8); // Floor
      copyBits(input, output, 8); // Residue
    }
  }

  // Modes: window and transform are always type 0
  const modeLong: number[] = [];
  const modeCount = copyBits(input, output, 6) + 1;
  for (let i = 0; i < modeCount; i++) {
    modeLong.push(copyBits(input, output, 1));
    output.write(0, 16);
    output.write(0, 16);
    copyBits(input, output, 8); // Mapping
  }
  if (modeCount > 2)
    throw new WwiseError({
      message: "This setup packet has more than 2 modes, which the Wwise runtime cannot use.",
    });

  output.write(1, 1); // Framing
  return { setup: output.finish(), codebooks, modeLong };
}

/** @returns How many bits are 1 */
function countBits(value: number): number {
  let count = 0;
  for (; value > 0; value >>= 1) count += value & 1;
  return count;
}

export function openVorbis(file: WemFile): PacketSound {
  const { format, fmt, data } = file;
  if (fmt.byteLength !== VORBIS_FORMAT_SIZE)
    throw new WwiseError({
      message: `This WEM has an old Vorbis header (${fmt.byteLength} bytes). Only the current one, of ${VORBIS_FORMAT_SIZE} bytes, is supported.`,
    });

  const statedSamples = fmt.getUint32(24, true);
  const seekTableSize = fmt.getUint32(40, true);
  const firstPacket = fmt.getUint32(44, true);
  const shortBits = fmt.getUint8(64);
  const longBits = fmt.getUint8(65);
  if (shortBits < 6 || longBits < shortBits || longBits > 13)
    throw new WwiseError({ message: "The Vorbis block sizes are not valid." });
  const blockSizes: readonly [number, number] = [2 ** shortBits, 2 ** longBits];

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const setupEnd =
    seekTableSize + 2 <= data.length
      ? seekTableSize + 2 + view.getUint16(seekTableSize, true)
      : Infinity;
  if (setupEnd > data.length)
    throw new WwiseError({ message: "The file ends before the Vorbis setup packet does." });
  const packedSetup = data.subarray(seekTableSize + 2, setupEnd);
  const { setup, codebooks, modeLong } = rebuildSetupHeader(packedSetup, format.channels);

  const packets = indexVorbisPackets(view, firstPacket, blockSizes, modeLong);
  const totalSamples = Math.min(statedSamples, packets.end);
  const identification = buildIdentificationHeader(format, shortBits, longBits);
  const comment = buildCommentHeader();

  return {
    kind: "packets",
    codec: "vorbis",
    mimeType: 'audio/webm; codecs="vorbis"',
    format,
    totalSamples,
    duration: totalSamples / format.sampleRate,
    packets,
    source: data,
    codecPrivate: laceVorbisHeaders(identification, comment, setup),
    codecDelay: 0,
    preRoll: blockSizes[1] / format.sampleRate,
    getPacket: (index) => rebuildVorbisPacket(data, packets, index, modeLong.length),
    vorbis: {
      identification,
      comment,
      setup,
      packedSetupSize: packedSetup.length,
      codebooks,
      modes: modeLong.length,
      blockSizes,
    },
    ogg: null,
    truncated: file.truncated,
  };
}

/**
 * Walks over the packets. Their times are not stored, but follow from the block sizes: a packet
 * completes the overlap between the middle of the block before it and the middle of its own.
 *
 * @param offset Of the first audio packet
 * @param modeLong Whether each mode uses long blocks
 */
function indexVorbisPackets(
  data: DataView,
  offset: number,
  blockSizes: readonly [number, number],
  modeLong: number[],
): PacketIndex {
  const offsets: number[] = [];
  const sizes: number[] = [];
  const starts: number[] = [];
  const long: number[] = [];
  let samples = 0;
  let previousBlock = 0;
  while (offset + 2 <= data.byteLength) {
    const size = data.getUint16(offset, true);
    const start = offset + 2;
    if (start + size > data.byteLength) break;
    if (size > 0) {
      const isLong = modeLong[data.getUint8(start) & 1] ?? 0;
      const block = blockSizes[isLong];
      offsets.push(start);
      sizes.push(size);
      starts.push(samples);
      long.push(isLong);
      if (previousBlock > 0) samples += (previousBlock + block) / 4;
      previousBlock = block;
    }
    offset = start + size;
  }
  return {
    count: offsets.length,
    offsets: Uint32Array.from(offsets),
    sizes: Uint32Array.from(sizes),
    starts: Float64Array.from(starts),
    long: Uint8Array.from(long),
    end: samples,
  };
}

/**
 * Puts back the bits that Wwise drops from the start of each packet:
 *
 * WEM    mode
 * Xiph   type (0), mode, and for long blocks: is the previous block long, is the next one long
 *
 * The rest of the packet is the same, but shifted by the bits that were added.
 */
function rebuildVorbisPacket(
  data: Bytes,
  packets: PacketIndex,
  index: number,
  modes: number,
): Bytes {
  const input = data.subarray(
    packets.offsets[index],
    packets.offsets[index] + packets.sizes[index],
  );

  let header = 0; // The type bit is 0
  let headerBits = 1;
  if (modes > 1)
    // Xiph leaves the mode out if there is just one; Wwise doesn't
    header |= (input[0] & 1) << headerBits++;
  if (packets.long[index]) {
    const previous = packets.long[Math.max(index - 1, 0)];
    const next = packets.long[Math.min(index + 1, packets.count - 1)];
    header |= previous << headerBits++;
    header |= next << headerBits++;
  }

  const shift = headerBits - 1;
  const output = new Uint8Array(input.length + (shift > 0 ? 1 : 0));
  let carry = 0;
  for (let i = 0; i < input.length; i++) {
    const bits = ((i === 0 ? input[0] & 0xfe : input[i]) << shift) | carry;
    output[i] = bits;
    carry = bits >> 8;
  }
  if (shift > 0) output[input.length] = carry;
  output[0] |= header;
  return output;
}

/** Joins the three Vorbis headers into the CodecPrivate of WebM, with Xiph lacing. */
function laceVorbisHeaders(identification: Bytes, comment: Bytes, setup: Bytes): Bytes {
  const lace = (size: number) => [
    ...Array.from({ length: Math.floor(size / 255) }, () => 255),
    size % 255,
  ];
  return concat([
    Uint8Array.of(2, ...lace(identification.length), ...lace(comment.length)),
    identification,
    comment,
    setup,
  ]);
}
