import { brotliDecompressSync } from "node:zlib";

const SFNT_TRUETYPE = 0x00010000;
const SFNT_OPENTYPE = 0x4f54544f;
const SFNT_APPLE = 0x74727565;
const WOFF2 = 0x774f4632;
const WOFF2_HEADER_BYTES = 48;
const WOFF2_CMAP_INDEX = 0;
const WOFF2_GLYF_INDEX = 10;
const WOFF2_LOCA_INDEX = 11;
const WOFF2_ARBITRARY_TAG = 63;
const CMAP_TAG = 0x636d6170;

interface Cursor {
  offset: number;
}

interface Woff2Table {
  isCmap: boolean;
  length: number;
}

interface CmapSubtable {
  platform: number;
  encoding: number;
  offset: number;
}

function readBase128(data: Buffer, cursor: Cursor): number {
  let value = 0;
  for (let i = 0; i < 5; i += 1) {
    const byte = data.readUInt8(cursor.offset);
    cursor.offset += 1;
    if (i === 0 && byte === 0x80) throw new Error("WOFF2 length has a leading zero");
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return value;
  }
  throw new Error("WOFF2 length is longer than 5 bytes");
}

function isTransformed(index: number, version: number): boolean {
  return index === WOFF2_GLYF_INDEX || index === WOFF2_LOCA_INDEX ? version === 0 : version !== 0;
}

function woff2Table(data: Buffer, cursor: Cursor): Woff2Table {
  const flags = data.readUInt8(cursor.offset);
  cursor.offset += 1;
  const index = flags & 0x3f;
  const version = flags >> 6;
  let tag = index === WOFF2_CMAP_INDEX ? CMAP_TAG : 0;
  if (index === WOFF2_ARBITRARY_TAG) {
    tag = data.readUInt32BE(cursor.offset);
    cursor.offset += 4;
  }
  const origLength = readBase128(data, cursor);
  const length = isTransformed(index, version) ? readBase128(data, cursor) : origLength;
  return { isCmap: tag === CMAP_TAG, length };
}

function woff2Cmap(data: Buffer): Buffer {
  const flavor = data.readUInt32BE(4);
  if (flavor === 0x74746366) throw new Error("WOFF2 font collections are not supported");
  const numTables = data.readUInt16BE(12);
  const compressedLength = data.readUInt32BE(20);
  const cursor: Cursor = { offset: WOFF2_HEADER_BYTES };
  const tables = Array.from({ length: numTables }, () => woff2Table(data, cursor));
  const stream = brotliDecompressSync(data.subarray(cursor.offset, cursor.offset + compressedLength));
  let offset = 0;
  for (const table of tables) {
    if (table.isCmap) return stream.subarray(offset, offset + table.length);
    offset += table.length;
  }
  throw new Error("the font has no cmap table");
}

function sfntCmap(data: Buffer): Buffer {
  const numTables = data.readUInt16BE(4);
  for (let i = 0; i < numTables; i += 1) {
    const record = 12 + i * 16;
    if (data.readUInt32BE(record) !== CMAP_TAG) continue;
    const offset = data.readUInt32BE(record + 8);
    return data.subarray(offset, offset + data.readUInt32BE(record + 12));
  }
  throw new Error("the font has no cmap table");
}

function isUnicodeSubtable(subtable: CmapSubtable): boolean {
  return subtable.platform === 0 || (subtable.platform === 3 && (subtable.encoding === 1 || subtable.encoding === 10));
}

function cmapSubtables(cmap: Buffer): CmapSubtable[] {
  const count = cmap.readUInt16BE(2);
  return Array.from({ length: count }, (_, i) => ({
    platform: cmap.readUInt16BE(4 + i * 8),
    encoding: cmap.readUInt16BE(6 + i * 8),
    offset: cmap.readUInt32BE(8 + i * 8),
  }));
}

function format4Glyph(table: Buffer, segCount: number, segment: number, code: number): number {
  const start = table.readUInt16BE(16 + segCount * 2 + segment * 2);
  const delta = table.readInt16BE(16 + segCount * 4 + segment * 2);
  const rangeAt = 16 + segCount * 6 + segment * 2;
  const rangeOffset = table.readUInt16BE(rangeAt);
  if (rangeOffset === 0) return (code + delta) & 0xffff;
  const glyphAt = rangeAt + rangeOffset + (code - start) * 2;
  if (glyphAt + 2 > table.length) return 0;
  const glyph = table.readUInt16BE(glyphAt);
  return glyph === 0 ? 0 : (glyph + delta) & 0xffff;
}

function addFormat4(table: Buffer, into: Set<number>): void {
  const segCount = table.readUInt16BE(6) / 2;
  for (let segment = 0; segment < segCount; segment += 1) {
    const end = table.readUInt16BE(14 + segment * 2);
    const start = table.readUInt16BE(16 + segCount * 2 + segment * 2);
    for (let code = start; code <= end && code < 0xffff; code += 1) {
      if (format4Glyph(table, segCount, segment, code) !== 0) into.add(code);
    }
  }
}

function addFormat12(table: Buffer, into: Set<number>): void {
  const groups = table.readUInt32BE(12);
  for (let group = 0; group < groups; group += 1) {
    const at = 16 + group * 12;
    const start = table.readUInt32BE(at);
    const end = table.readUInt32BE(at + 4);
    const firstGlyph = table.readUInt32BE(at + 8);
    for (let code = start; code <= end; code += 1) {
      if (firstGlyph + (code - start) !== 0) into.add(code);
    }
  }
}

function addSubtable(cmap: Buffer, subtable: CmapSubtable, into: Set<number>): void {
  const table = cmap.subarray(subtable.offset);
  const format = table.readUInt16BE(0);
  if (format === 4) addFormat4(table, into);
  if (format === 12) addFormat12(table, into);
}

function fontCmap(data: Buffer): Buffer {
  const signature = data.readUInt32BE(0);
  if (signature === WOFF2) return woff2Cmap(data);
  if (signature === SFNT_TRUETYPE || signature === SFNT_OPENTYPE || signature === SFNT_APPLE) return sfntCmap(data);
  throw new Error("the file is not a TrueType, OpenType or WOFF2 font");
}

export function fontCodePoints(data: Buffer): Set<number> {
  const cmap = fontCmap(data);
  const codePoints = new Set<number>();
  for (const subtable of cmapSubtables(cmap).filter(isUnicodeSubtable)) addSubtable(cmap, subtable, codePoints);
  return codePoints;
}
