/**
 * What an audio file is and how long it lasts, read from its bytes (issue
 * #211, voice messages, ADR-136).
 *
 * A voice message is paid by the second, so its length is a limit that has
 * to hold before anything is sent: a browser's or Telegram's word for it is
 * a hint, the bytes are the answer wherever a container says it. Pure and
 * dependency free, so the API, the worker and the tests read the same
 * figures; nothing here decodes a sample.
 *
 * `null` means "the container does not say": an MP3 without a frame header
 * that can be read, an unknown format. The caller then falls back to the
 * declared length and the size limit.
 */

/** The containers a voice message may arrive in. */
export const AUDIO_FORMATS = ['ogg', 'webm', 'mp4', 'mp3', 'wav', 'flac', 'aac'] as const;
export type AudioFormat = (typeof AUDIO_FORMATS)[number];

/** The type a browser or a storage upload is told for each format. */
export const AUDIO_FORMAT_MIME_TYPES: Readonly<Record<AudioFormat, string>> = {
  ogg: 'audio/ogg',
  webm: 'audio/webm',
  mp4: 'audio/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  aac: 'audio/aac',
};

/** What a file picker offers for a voice message: the types, and the extensions a browser may not type. */
export const AUDIO_FILE_INPUT_ACCEPT = [
  'audio/*',
  '.ogg',
  '.oga',
  '.opus',
  '.webm',
  '.m4a',
  '.mp3',
  '.wav',
  '.flac',
  '.aac',
].join(',');

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  if (offset < 0 || offset + length > bytes.length) return '';
  let text = '';
  for (let index = offset; index < offset + length; index += 1) {
    text += String.fromCharCode(bytes[index] ?? 0);
  }
  return text;
}

function u16be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function u32be(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) * 0x1000000 +
    (bytes[offset + 1] ?? 0) * 0x10000 +
    (bytes[offset + 2] ?? 0) * 0x100 +
    (bytes[offset + 3] ?? 0)
  );
}

function u32le(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) +
    (bytes[offset + 1] ?? 0) * 0x100 +
    (bytes[offset + 2] ?? 0) * 0x10000 +
    (bytes[offset + 3] ?? 0) * 0x1000000
  );
}

function u64le(bytes: Uint8Array, offset: number): number {
  return u32le(bytes, offset) + u32le(bytes, offset + 4) * 0x1_0000_0000;
}

function u64be(bytes: Uint8Array, offset: number): number {
  return u32be(bytes, offset) * 0x1_0000_0000 + u32be(bytes, offset + 4);
}

/** Skips an ID3v2 tag at the start, which MP3 and some AAC files carry. */
function afterId3(bytes: Uint8Array): number {
  if (ascii(bytes, 0, 3) !== 'ID3' || bytes.length < 10) return 0;
  const size =
    ((bytes[6] ?? 0) & 0x7f) * 0x200000 +
    ((bytes[7] ?? 0) & 0x7f) * 0x4000 +
    ((bytes[8] ?? 0) & 0x7f) * 0x80 +
    ((bytes[9] ?? 0) & 0x7f);
  const footer = ((bytes[5] ?? 0) & 0x10) !== 0 ? 10 : 0;
  return 10 + size + footer;
}

/** The format of an audio file from its first bytes, or null for anything else. */
export function sniffAudioFormat(bytes: Uint8Array): AudioFormat | null {
  if (ascii(bytes, 0, 4) === 'OggS') return 'ogg';
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return 'webm';
  }
  if (ascii(bytes, 4, 4) === 'ftyp') return 'mp4';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return 'wav';
  if (ascii(bytes, 0, 4) === 'fLaC') return 'flac';
  const start = afterId3(bytes);
  const first = bytes[start];
  const second = bytes[start + 1];
  if (first === 0xff && second !== undefined && (second & 0xe0) === 0xe0) {
    const layer = (second >> 1) & 0x03;
    // ADTS (AAC) has layer 00 and a 12-bit sync; MPEG audio has a layer.
    if (layer === 0 && (second & 0xf0) === 0xf0) return 'aac';
    if (layer !== 0) return 'mp3';
  }
  // An ID3 tag in front of something that is not a frame is still an MP3
  // most of the time; the duration reader says null if it is not.
  if (start > 0) return 'mp3';
  return null;
}

// ---------------------------------------------------------------------------
// Durations
// ---------------------------------------------------------------------------

/** The clock an Ogg stream's granules count in, and the samples to skip, from its first packet. */
function oggClock(bytes: Uint8Array): { rate: number; preSkip: number } | null {
  const firstPacket = 27 + (bytes[26] ?? 0);
  if (ascii(bytes, firstPacket, 8) === 'OpusHead') {
    return {
      rate: 48_000,
      preSkip: (bytes[firstPacket + 10] ?? 0) | ((bytes[firstPacket + 11] ?? 0) << 8),
    };
  }
  if (bytes[firstPacket] === 0x01 && ascii(bytes, firstPacket + 1, 6) === 'vorbis') {
    return { rate: u32le(bytes, firstPacket + 12), preSkip: 0 };
  }
  if (ascii(bytes, firstPacket, 5) === '\x7fFLAC') {
    // FLAC in Ogg: STREAMINFO follows the 9-byte mapping header and "fLaC".
    return { rate: streamInfoRate(bytes, firstPacket + 13 + 4), preSkip: 0 };
  }
  return null;
}

/** The granule of the Ogg page at `offset`, or null when no packet ends on it (all ones). */
function oggGranule(bytes: Uint8Array, offset: number): number | null {
  for (let index = 6; index < 14; index += 1) {
    if (bytes[offset + index] !== 0xff) return u64le(bytes, offset + 6);
  }
  return null;
}

function isOggPage(bytes: Uint8Array, offset: number): boolean {
  return ascii(bytes, offset, 4) === 'OggS' && bytes[offset + 4] === 0;
}

function oggSeconds(bytes: Uint8Array): number | null {
  const clock = oggClock(bytes);
  if (clock === null || clock.rate <= 0) return null;
  // The last page's granule position is the stream's length in samples.
  for (let offset = bytes.length - 27; offset >= 0; offset -= 1) {
    if (!isOggPage(bytes, offset)) continue;
    const granule = oggGranule(bytes, offset);
    if (granule !== null) return Math.max(0, granule - clock.preSkip) / clock.rate;
  }
  return null;
}

function wavSeconds(bytes: Uint8Array): number | null {
  let offset = 12;
  let byteRate: number | null = null;
  while (offset + 8 <= bytes.length) {
    const id = ascii(bytes, offset, 4);
    const size = u32le(bytes, offset + 4);
    if (id === 'fmt ') byteRate = u32le(bytes, offset + 16);
    if (id === 'data') {
      if (byteRate === null || byteRate <= 0) return null;
      // A stream written while recording may name no size (0 or all ones).
      const available = bytes.length - offset - 8;
      const dataSize = size === 0 || size === 0xffffffff ? available : Math.min(size, available);
      return dataSize / byteRate;
    }
    offset += 8 + size + (size % 2);
  }
  return null;
}

function mp4Seconds(bytes: Uint8Array): number | null {
  const MOOV = 'moov';
  const find = (start: number, end: number, wanted: string): number | null => {
    let offset = start;
    while (offset + 8 <= end) {
      let size = u32be(bytes, offset);
      const type = ascii(bytes, offset + 4, 4);
      let header = 8;
      if (size === 1) {
        size = u64be(bytes, offset + 8);
        header = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < header) return null;
      if (type === wanted) return offset + header;
      offset += size;
    }
    return null;
  };
  const moov = find(0, bytes.length, MOOV);
  if (moov === null) return null;
  const moovSize = u32be(bytes, moov - 8);
  const moovEnd = moovSize > 8 ? Math.min(bytes.length, moov - 8 + moovSize) : bytes.length;
  const mvhd = find(moov, moovEnd, 'mvhd');
  if (mvhd === null) return null;
  const version = bytes[mvhd] ?? 0;
  const timescale = version === 1 ? u32be(bytes, mvhd + 20) : u32be(bytes, mvhd + 12);
  const duration = version === 1 ? u64be(bytes, mvhd + 24) : u32be(bytes, mvhd + 16);
  if (timescale <= 0) return null;
  return duration / timescale;
}

/** An EBML variable-length integer: its value and its length in bytes. */
function vint(
  bytes: Uint8Array,
  offset: number,
  keepMarker: boolean,
): { value: number; length: number; unknown: boolean } | null {
  const first = bytes[offset];
  if (first === undefined || first === 0) return null;
  let length = 1;
  let mask = 0x80;
  while ((first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (offset + length > bytes.length) return null;
  let value = keepMarker ? first : first & (mask - 1);
  let allOnes = (first & (mask - 1)) === mask - 1;
  for (let index = 1; index < length; index += 1) {
    const byte = bytes[offset + index] ?? 0;
    value = value * 256 + byte;
    if (byte !== 0xff) allOnes = false;
  }
  return { value, length, unknown: !keepMarker && allOnes };
}

const EBML = {
  segment: 0x18538067,
  cluster: 0x1f43b675,
  info: 0x1549a966,
  timecodeScale: 0x2ad7b1,
  duration: 0x4489,
  timecode: 0xe7,
  simpleBlock: 0xa3,
  blockGroup: 0xa0,
  block: 0xa1,
} as const;

function readUint(bytes: Uint8Array, offset: number, size: number): number {
  let value = 0;
  for (let index = 0; index < size; index += 1) value = value * 256 + (bytes[offset + index] ?? 0);
  return value;
}

function readFloat(bytes: Uint8Array, offset: number, size: number): number | null {
  if (offset + size > bytes.length) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, size);
  if (size === 4) return view.getFloat32(0);
  if (size === 8) return view.getFloat64(0);
  return null;
}

/** One EBML element's header: its id, where its body starts, and its size. */
interface EbmlElement {
  id: number;
  body: number;
  size: number;
  unknown: boolean;
}

function ebmlElement(bytes: Uint8Array, offset: number): EbmlElement | null {
  const id = vint(bytes, offset, true);
  if (id === null) return null;
  const size = vint(bytes, offset + id.length, false);
  if (size === null) return null;
  return {
    id: id.value,
    body: offset + id.length + size.length,
    size: size.value,
    unknown: size.unknown,
  };
}

/** The segment's Info: its clock and its declared length, when it names one. */
function webmInfo(
  bytes: Uint8Array,
  info: EbmlElement,
): { scale: number | null; declared: number | null } {
  let scale: number | null = null;
  let declared: number | null = null;
  let inner = info.body;
  const end = Math.min(bytes.length, info.body + info.size);
  while (inner < end) {
    const child = ebmlElement(bytes, inner);
    if (child === null) break;
    if (child.id === EBML.timecodeScale) scale = readUint(bytes, child.body, child.size);
    if (child.id === EBML.duration) declared = readFloat(bytes, child.body, child.size);
    inner = child.body + child.size;
  }
  return { scale, declared };
}

/** A block's time relative to its cluster, as the signed 16 bits after its track number. */
function blockOffset(bytes: Uint8Array, block: EbmlElement): number | null {
  const track = vint(bytes, block.body, false);
  if (track === null) return null;
  const raw = u16be(bytes, block.body + track.length);
  return raw >= 0x8000 ? raw - 0x10000 : raw;
}

const WEBM_ENTERED = new Set<number>([EBML.segment, EBML.cluster, EBML.blockGroup]);

/**
 * A WebM's length. A browser's recorder writes no Duration and sizes its
 * segment and clusters as "unknown", so the walk is flat: a segment, a
 * cluster or a block group is entered rather than skipped, and the last block
 * time seen is the length when the header names none.
 */
function webmSeconds(bytes: Uint8Array): number | null {
  let offset = 0;
  let scale = 1_000_000;
  let declared: number | null = null;
  let cluster = 0;
  let last: number | null = null;
  for (let steps = 0; offset < bytes.length && steps < 2_000_000; steps += 1) {
    const element = ebmlElement(bytes, offset);
    if (element === null) break;
    if (WEBM_ENTERED.has(element.id)) {
      offset = element.body;
      continue;
    }
    if (element.unknown) break;
    if (element.id === EBML.info) {
      const info = webmInfo(bytes, element);
      scale = info.scale ?? scale;
      declared = info.declared;
    } else if (element.id === EBML.timecode) {
      cluster = readUint(bytes, element.body, element.size);
    } else if (element.id === EBML.simpleBlock || element.id === EBML.block) {
      const relative = blockOffset(bytes, element);
      if (relative !== null) last = Math.max(last ?? cluster + relative, cluster + relative);
    }
    offset = element.body + element.size;
  }
  if (declared !== null && declared > 0) return (declared * scale) / 1e9;
  return last === null ? null : (last * scale) / 1e9;
}

/** The sample rate in a FLAC STREAMINFO block starting at `info`. */
function streamInfoRate(bytes: Uint8Array, info: number): number {
  return (
    ((bytes[info + 10] ?? 0) << 12) |
    ((bytes[info + 11] ?? 0) << 4) |
    ((bytes[info + 12] ?? 0) >> 4)
  );
}

function flacSeconds(bytes: Uint8Array): number | null {
  // STREAMINFO is always the first metadata block, after the marker and its header.
  const info = 8;
  const rate = streamInfoRate(bytes, info);
  const total = ((bytes[info + 13] ?? 0) & 0x0f) * 0x1_0000_0000 + u32be(bytes, info + 14);
  if (rate <= 0 || total <= 0) return null;
  return total / rate;
}

const MP3_BITRATES: Readonly<Record<'v1' | 'v2', readonly number[]>> = {
  v1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  v2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const MP3_RATES: Readonly<Record<number, readonly number[]>> = {
  3: [44_100, 48_000, 32_000],
  2: [22_050, 24_000, 16_000],
  0: [11_025, 12_000, 8_000],
};

/** The first MPEG audio frame after an ID3 tag, within the first 64 KiB. */
function firstMp3Frame(bytes: Uint8Array): number | null {
  const start = afterId3(bytes);
  for (let offset = start; offset + 4 <= bytes.length && offset < start + 64 * 1024; offset += 1) {
    if (bytes[offset] === 0xff && ((bytes[offset + 1] ?? 0) & 0xe0) === 0xe0) return offset;
  }
  return null;
}

interface Mp3Frame {
  bitrate: number;
  rate: number;
  samplesPerFrame: number;
  /** Where a Xing or Info header would start. */
  tagAt: number;
}

/** A Layer III frame header, or null for anything else. */
function mp3Frame(bytes: Uint8Array, offset: number): Mp3Frame | null {
  const header = bytes[offset + 1] ?? 0;
  const version = (header >> 3) & 0x03;
  const layer = (header >> 1) & 0x03;
  if (version === 1 || layer !== 1) return null;
  const third = bytes[offset + 2] ?? 0;
  const bitrate = MP3_BITRATES[version === 3 ? 'v1' : 'v2'][(third >> 4) & 0x0f] ?? 0;
  const rate = MP3_RATES[version]?.[(third >> 2) & 0x03] ?? 0;
  if (bitrate <= 0 || rate <= 0) return null;
  const mono = (bytes[offset + 3] ?? 0) >> 6 === 3;
  const sideInfo = version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17;
  return {
    bitrate,
    rate,
    samplesPerFrame: version === 3 ? 1152 : 576,
    tagAt: offset + 4 + sideInfo,
  };
}

/** The frame count a Xing or Info header names, or null. */
function xingFrames(bytes: Uint8Array, tagAt: number): number | null {
  const tag = ascii(bytes, tagAt, 4);
  if (tag !== 'Xing' && tag !== 'Info') return null;
  if ((u32be(bytes, tagAt + 4) & 0x01) === 0) return null;
  const frames = u32be(bytes, tagAt + 8);
  return frames > 0 ? frames : null;
}

/**
 * An MP3's length: the frame count of a Xing or Info header when the encoder
 * wrote one, otherwise the size over the first frame's bit rate, which is
 * exact for a constant rate and close enough for a limit otherwise.
 */
function mp3Seconds(bytes: Uint8Array): number | null {
  const offset = firstMp3Frame(bytes);
  if (offset === null) return null;
  const frame = mp3Frame(bytes, offset);
  if (frame === null) return null;
  const frames = xingFrames(bytes, frame.tagAt);
  if (frames !== null) return (frames * frame.samplesPerFrame) / frame.rate;
  return ((bytes.length - offset) * 8) / (frame.bitrate * 1000);
}

const ADTS_RATES = [
  96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8_000,
  7_350,
];

/** An ADTS stream's length: its frames counted, 1024 samples each. */
function aacSeconds(bytes: Uint8Array): number | null {
  let offset = afterId3(bytes);
  let frames = 0;
  let rate = 0;
  while (offset + 7 <= bytes.length) {
    if (bytes[offset] !== 0xff || ((bytes[offset + 1] ?? 0) & 0xf6) !== 0xf0) break;
    rate = ADTS_RATES[((bytes[offset + 2] ?? 0) >> 2) & 0x0f] ?? 0;
    const length =
      (((bytes[offset + 3] ?? 0) & 0x03) << 11) |
      ((bytes[offset + 4] ?? 0) << 3) |
      ((bytes[offset + 5] ?? 0) >> 5);
    if (length < 7) break;
    frames += 1;
    offset += length;
  }
  if (frames === 0 || rate <= 0) return null;
  return (frames * 1024) / rate;
}

/**
 * How many seconds an audio file lasts, read from its container, or null when
 * the container does not say. Never throws: a damaged file is `null`, and
 * the caller falls back to what it was told and to the size limit.
 */
export function measureAudioSeconds(bytes: Uint8Array, format: AudioFormat): number | null {
  try {
    const seconds = (() => {
      switch (format) {
        case 'ogg':
          return oggSeconds(bytes);
        case 'webm':
          return webmSeconds(bytes);
        case 'mp4':
          return mp4Seconds(bytes);
        case 'mp3':
          return mp3Seconds(bytes);
        case 'wav':
          return wavSeconds(bytes);
        case 'flac':
          return flacSeconds(bytes);
        case 'aac':
          return aacSeconds(bytes);
      }
    })();
    // Zero is what a cut-off file says about itself (its first page), never
    // what a voice message lasts; it counts as not knowing.
    return seconds === null || !Number.isFinite(seconds) || seconds <= 0 ? null : seconds;
  } catch {
    return null;
  }
}
