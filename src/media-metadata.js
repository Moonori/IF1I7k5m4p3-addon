// Probe-observed media metadata. HLS attributes and bounded MPEG-TS/H.264
// structures are parsed without external dependencies or media requests.

const LANGUAGE_INFO = {
  und: ['Unknown', ''],
  eng: ['English', 'en'], ara: ['Arabic', 'ar'], spa: ['Spanish', 'es'],
  deu: ['German', 'de'], fra: ['French', 'fr'], ita: ['Italian', 'it'],
  por: ['Portuguese', 'pt'], nld: ['Dutch', 'nl'], pol: ['Polish', 'pl'],
  tur: ['Turkish', 'tr'], rus: ['Russian', 'ru'], ukr: ['Ukrainian', 'uk'],
  swe: ['Swedish', 'se'], nor: ['Norwegian', 'no'], dan: ['Danish', 'dk'],
  fin: ['Finnish', 'fi'], ell: ['Greek', 'gr'], ron: ['Romanian', 'ro'],
  hun: ['Hungarian', 'hu'], ces: ['Czech', 'cz'], slk: ['Slovak', 'sk'],
  bul: ['Bulgarian', 'bg'], hrv: ['Croatian', 'hr'], srp: ['Serbian', 'rs'],
  slv: ['Slovenian', 'si'], lit: ['Lithuanian', 'lt'], lav: ['Latvian', 'lv'],
  est: ['Estonian', 'ee'], heb: ['Hebrew', 'il'], fas: ['Persian', 'fa'],
  urd: ['Urdu', 'ur'], hin: ['Hindi', 'hi'], ind: ['Indonesian', 'id'],
  msa: ['Malay', 'my'], fil: ['Filipino', 'ph'], tha: ['Thai', 'th'],
  vie: ['Vietnamese', 'vn'], zho: ['Chinese', 'cn'], jpn: ['Japanese', 'jp'],
  kor: ['Korean', 'kr'],
};

const LANGUAGE_ALIASES = {
  en: 'eng', ar: 'ara', es: 'spa', de: 'deu', fr: 'fra', it: 'ita',
  pt: 'por', nl: 'nld', pl: 'pol', tr: 'tur', ru: 'rus', uk: 'ukr',
  se: 'swe', no: 'nor', dk: 'dan', fi: 'fin', gr: 'ell', ro: 'ron',
  hu: 'hun', cz: 'ces', sk: 'slk', bg: 'bul', hr: 'hrv', rs: 'srp',
  si: 'slv', lt: 'lit', lv: 'lav', ee: 'est', il: 'heb', fa: 'fas',
  ur: 'urd', hi: 'hin', id: 'ind', my: 'msa', ph: 'fil', th: 'tha',
  vn: 'vie', cn: 'zho', jp: 'jpn', kr: 'kor',
  ger: 'deu', fre: 'fra', dut: 'nld', gre: 'ell', rum: 'ron',
  cze: 'ces', slo: 'slk', per: 'fas', may: 'msa', chi: 'zho',
  br: 'por', mx: 'spa', ca: 'eng', au: 'eng', nz: 'eng', ie: 'eng',
  za: 'eng', us: 'eng', gb: 'eng',
};

const FULL_LANGUAGE_NAMES = Object.fromEntries(
  Object.entries(LANGUAGE_INFO).map(([code, [name]]) => [name.toLowerCase(), code]),
);

export function normalizeLanguageCode(value) {
  const raw = String(value ?? '').trim().toLowerCase().replace(/^["']|["']$/g, '');
  if (!raw) return null;
  if (LANGUAGE_INFO[raw]) return raw;
  if (LANGUAGE_ALIASES[raw]) return LANGUAGE_ALIASES[raw];
  if (FULL_LANGUAGE_NAMES[raw]) return FULL_LANGUAGE_NAMES[raw];
  const base = raw.split(/[-_]/)[0];
  if (LANGUAGE_INFO[base]) return base;
  if (LANGUAGE_ALIASES[base]) return LANGUAGE_ALIASES[base];
  // A present but unrecognized audio code is undetermined, not evidence for
  // any preferred language (and certainly not evidence for English).
  return 'und';
}

export function languageDisplayName(code) {
  const normalized = normalizeLanguageCode(code);
  return normalized ? LANGUAGE_INFO[normalized]?.[0] ?? null : null;
}

function parseAttributes(line) {
  const text = line.slice(line.indexOf(':') + 1);
  const attributes = {};
  const pattern = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  for (const match of text.matchAll(pattern)) {
    attributes[match[1]] = match[3] ?? match[2];
  }
  return attributes;
}

function emptyMetadata() {
  return {
    width: null,
    height: null,
    languages: [],
    defaultLanguage: null,
    resolutionSource: null,
    languageSource: null,
  };
}

export function parseHlsMetadata(text) {
  const result = emptyMetadata();
  let bestPixels = 0;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (line.startsWith('#EXT-X-STREAM-INF')) {
      const resolution = parseAttributes(line).RESOLUTION;
      const match = /^(\d+)x(\d+)$/i.exec(resolution ?? '');
      if (!match) continue;
      const width = Number(match[1]);
      const height = Number(match[2]);
      const pixels = width * height;
      if (pixels > bestPixels) {
        bestPixels = pixels;
        result.width = width;
        result.height = height;
        result.resolutionSource = 'hls';
      }
    } else if (line.startsWith('#EXT-X-MEDIA')) {
      const attributes = parseAttributes(line);
      if (attributes.TYPE !== 'AUDIO') continue;
      const code = normalizeLanguageCode(attributes.LANGUAGE);
      if (!code) continue;
      if (!result.languages.includes(code)) result.languages.push(code);
      if (attributes.DEFAULT === 'YES') result.defaultLanguage = code;
      if (result.defaultLanguage === null) result.defaultLanguage = code;
      result.languageSource = 'hls';
    }
  }
  if (result.defaultLanguage === null) result.defaultLanguage = result.languages[0] ?? null;
  return result;
}

function packetPid(packet) {
  return ((packet[1] & 0x1f) << 8) | packet[2];
}

function payloadOffset(packet) {
  if (!(packet[3] & 0x20)) return 4;
  if (packet.length < 5) return null;
  const offset = 5 + packet[4];
  return offset <= packet.length ? offset : null;
}

function section(packet) {
  if (packet.length !== 188 || packet[0] !== 0x47) return null;
  const payloadStart = payloadOffset(packet);
  if (payloadStart === null) return null;
  const start = (packet[1] & 0x40) ? payloadStart + 1 : payloadStart;
  if (start + 3 > packet.length) return null;
  const sectionLength = ((packet[start + 1] & 0x0f) << 8) | packet[start + 2];
  const end = start + 3 + sectionLength;
  if (sectionLength < 4 || end > packet.length) return null;
  return { start, end, tableId: packet[start] };
}

function parsePmt(packet) {
  const sectionInfo = section(packet);
  if (!sectionInfo || sectionInfo.tableId !== 2) return null;
  if (sectionInfo.start + 12 > sectionInfo.end - 4) return null;
  const programInfoLength = ((packet[sectionInfo.start + 10] & 0x0f) << 8)
    | packet[sectionInfo.start + 11];
  let offset = sectionInfo.start + 12 + programInfoLength;
  let videoPid = null;
  const languages = [];
  while (offset + 5 <= sectionInfo.end - 4) {
    const streamType = packet[offset];
    const pid = ((packet[offset + 1] & 0x1f) << 8) | packet[offset + 2];
    const esInfoLength = ((packet[offset + 3] & 0x0f) << 8) | packet[offset + 4];
    const descriptorEnd = offset + 5 + esInfoLength;
    if (streamType === 0x1b && videoPid === null) videoPid = pid;
    if (descriptorEnd > sectionInfo.end - 4) break;
    for (let cursor = offset + 5; cursor + 2 <= descriptorEnd;) {
      const tag = packet[cursor];
      const length = packet[cursor + 1];
      if (cursor + 2 + length > descriptorEnd) break;
      if (tag === 0x0a && length >= 4) {
        const code = normalizeLanguageCode(packet.toString('ascii', cursor + 2, cursor + 5));
        if (code && !languages.includes(code)) languages.push(code);
      }
      cursor += 2 + length;
    }
    offset = descriptorEnd;
  }
  return { videoPid, languages };
}

function videoPes(buffer, videoPid) {
  const parts = [];
  let collecting = false;
  let size = 0;
  for (let offset = 0; offset + 188 <= buffer.length; offset += 188) {
    const packet = buffer.subarray(offset, offset + 188);
    if (packet[0] !== 0x47 || packetPid(packet) !== videoPid) continue;
    const startsPes = (packet[1] & 0x40) !== 0;
    const payloadOffsetForPacket = payloadOffset(packet);
    if (payloadOffsetForPacket === null) continue;
    if (startsPes) {
      if (collecting) break;
      if (packet[payloadOffsetForPacket] !== 0
        || packet[payloadOffsetForPacket + 1] !== 0
        || packet[payloadOffsetForPacket + 2] !== 1) continue;
      const streamId = packet[payloadOffsetForPacket + 3];
      if (streamId < 0xe0 || streamId > 0xef) continue;
      const headerLength = packet[payloadOffsetForPacket + 8];
      const payloadStart = payloadOffsetForPacket + 9 + headerLength;
      if (payloadStart > packet.length) return null;
      collecting = true;
      parts.push(packet.subarray(payloadStart));
    } else if (collecting) {
      parts.push(packet.subarray(payloadOffsetForPacket));
    }
    size = parts.reduce((total, part) => total + part.length, 0);
    if (size >= 64 * 1024 || (collecting && !startsPes && parts.length > 8)) break;
  }
  return parts.length ? Buffer.concat(parts) : null;
}

function rbspFromEbsp(data) {
  const out = [];
  let zeroes = 0;
  for (const byte of data) {
    if (zeroes >= 2 && byte === 3) {
      zeroes = 0;
      continue;
    }
    out.push(byte);
    zeroes = byte === 0 ? zeroes + 1 : 0;
  }
  return Buffer.from(out);
}

function spsNalFromPes(pes) {
  if (!pes) return null;
  for (let i = 0; i + 4 < pes.length; i += 1) {
    if (pes[i] !== 0 || pes[i + 1] !== 0) continue;
    let prefixLength = 0;
    if (pes[i + 2] === 1) prefixLength = 3;
    else if (pes[i + 2] === 0 && pes[i + 3] === 1) prefixLength = 4;
    if (!prefixLength) continue;
    const header = i + prefixLength;
    if (header >= pes.length) break;
    if ((pes[header] & 0x1f) === 7) return rbspFromEbsp(pes.subarray(header + 1));
    i = header;
  }
  return null;
}

class BitReader {
  constructor(buffer) {
    this.buffer = buffer;
    this.position = 0;
  }

  readBit() {
    if (this.position >= this.buffer.length * 8) throw new RangeError('SPS bit overrun');
    const bit = (this.buffer[this.position >> 3] >> (7 - (this.position & 7))) & 1;
    this.position += 1;
    return bit;
  }

  readBits(count) {
    if (count > 31) throw new RangeError('SPS field too wide');
    let value = 0;
    for (let i = 0; i < count; i += 1) value = (value << 1) | this.readBit();
    return value >>> 0;
  }

  readUe() {
    let zeroes = 0;
    while (this.readBit() === 0) {
      zeroes += 1;
      if (zeroes > 31) throw new RangeError('SPS Exp-Golomb overrun');
    }
    return ((1 << zeroes) - 1) + this.readBits(zeroes);
  }

  readSe() {
    const value = this.readUe();
    return value % 2 ? (value + 1) / 2 : -value / 2;
  }
}

function skipScalingList(reader, size) {
  let lastScale = 8;
  let nextScale = 8;
  for (let i = 0; i < size; i += 1) {
    if (nextScale !== 0) {
      const delta = reader.readSe();
      nextScale = (lastScale + delta + 256) % 256;
    }
    lastScale = nextScale === 0 ? lastScale : nextScale;
  }
}

function parseH264Sps(rbsp) {
  const reader = new BitReader(rbsp);
  const profileIdc = reader.readBits(8);
  reader.readBits(8);
  reader.readBits(8);
  reader.readUe();
  let chromaFormat = 1;
  let separateColourPlane = 0;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profileIdc)) {
    chromaFormat = reader.readUe();
    if (chromaFormat > 3) return null;
    if (chromaFormat === 3) separateColourPlane = reader.readBit();
    reader.readUe();
    reader.readUe();
    reader.readBit();
    if (reader.readBit()) {
      const count = chromaFormat === 3 ? 12 : 8;
      for (let i = 0; i < count; i += 1) {
        if (reader.readBit()) skipScalingList(reader, i < 6 ? 16 : 64);
      }
    }
  }
  reader.readUe();
  const picOrderCountType = reader.readUe();
  if (picOrderCountType === 0) reader.readUe();
  else if (picOrderCountType === 1) reader.readBit();
  reader.readUe();
  reader.readBit();
  const widthInMbs = reader.readUe() + 1;
  const heightInMapUnits = reader.readUe() + 1;
  const frameMbsOnly = reader.readBit();
  if (!frameMbsOnly) reader.readBit();
  reader.readBit();
  let left = 0;
  let right = 0;
  let top = 0;
  let bottom = 0;
  if (reader.readBit()) {
    left = reader.readUe();
    right = reader.readUe();
    top = reader.readUe();
    bottom = reader.readUe();
  }
  const monochrome = chromaFormat === 0 || separateColourPlane === 1;
  const cropUnitX = monochrome ? 1 : 2;
  const cropUnitY = chromaFormat === 1 && !separateColourPlane
    ? 2 * (2 - frameMbsOnly)
    : 2 - frameMbsOnly;
  const width = widthInMbs * 16 - (left + right) * cropUnitX;
  const height = heightInMapUnits * 16 * (2 - frameMbsOnly) - (top + bottom) * cropUnitY;
  if (width <= 0 || height <= 0 || width > 16384 || height > 16384) return null;
  return { width, height };
}

export function parseTsMetadata(buffer) {
  const result = emptyMetadata();
  if (!Buffer.isBuffer(buffer) || buffer.length < 188) return result;
  let videoPid = null;
  for (let offset = 0; offset + 188 <= buffer.length; offset += 188) {
    const packet = buffer.subarray(offset, offset + 188);
    if (packet[0] !== 0x47) continue;
    try {
      // The PMT directly identifies video/audio PIDs, so no PAT lookup is needed.
      const pmt = parsePmt(packet);
      if (!pmt) continue;
      videoPid = pmt.videoPid ?? videoPid;
      for (const code of pmt.languages) {
        if (!result.languages.includes(code)) result.languages.push(code);
      }
    } catch { /* malformed sections provide no evidence */ }
  }
  if (result.languages.length) {
    result.defaultLanguage = result.languages[0];
    result.languageSource = 'ts-pmt';
  }
  if (videoPid !== null) {
    try {
      const dimensions = parseH264Sps(spsNalFromPes(videoPes(buffer, videoPid)));
      if (dimensions) {
        result.width = dimensions.width;
        result.height = dimensions.height;
        result.resolutionSource = 'ts-h264';
      }
    } catch { /* unsupported or truncated SPS */ }
  }
  return result;
}
