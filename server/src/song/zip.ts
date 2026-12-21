import { crc32, inflateRawSync } from "node:zlib";

export interface ZipEntry {
  name: string;
  data: Buffer;
}

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const END_RECORD_SIZE = 22;
const MAX_COMMENT = 0xffff;
const ZIP64_MARK = 0xffffffff;
const STORED = 0;
const DEFLATED = 8;
const ENCRYPTED_FLAG = 0x1;

interface DirectoryEntry {
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
  next: number;
}

function endOfDirectory(buffer: Buffer): number {
  const lowest = Math.max(0, buffer.length - END_RECORD_SIZE - MAX_COMMENT);
  for (let offset = buffer.length - END_RECORD_SIZE; offset >= lowest; offset -= 1) {
    if (buffer.readUInt32LE(offset) === END_OF_DIRECTORY) return offset;
  }
  throw new Error("The stems archive is not a ZIP file");
}

function directoryEntry(buffer: Buffer, offset: number): DirectoryEntry {
  if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== DIRECTORY_ENTRY) throw new Error("The stems archive has a damaged directory");
  const nameLength = buffer.readUInt16LE(offset + 28);
  const extraLength = buffer.readUInt16LE(offset + 30);
  const commentLength = buffer.readUInt16LE(offset + 32);
  return {
    flags: buffer.readUInt16LE(offset + 8),
    method: buffer.readUInt16LE(offset + 10),
    crc: buffer.readUInt32LE(offset + 16),
    compressedSize: buffer.readUInt32LE(offset + 20),
    size: buffer.readUInt32LE(offset + 24),
    localOffset: buffer.readUInt32LE(offset + 42),
    name: buffer.toString("utf8", offset + 46, offset + 46 + nameLength),
    next: offset + 46 + nameLength + extraLength + commentLength,
  };
}

function entryData(buffer: Buffer, entry: DirectoryEntry): Buffer {
  if (entry.compressedSize === ZIP64_MARK || entry.size === ZIP64_MARK || entry.localOffset === ZIP64_MARK) throw new Error(`${entry.name} needs ZIP64, which is not supported`);
  if ((entry.flags & ENCRYPTED_FLAG) !== 0) throw new Error(`${entry.name} is encrypted`);
  const local = entry.localOffset;
  if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== LOCAL_HEADER) throw new Error(`${entry.name} has a damaged header`);
  const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
  const end = start + entry.compressedSize;
  if (end > buffer.length) throw new Error(`${entry.name} is cut short`);
  const raw = buffer.subarray(start, end);
  if (entry.method !== STORED && entry.method !== DEFLATED) throw new Error(`${entry.name} uses compression method ${entry.method}, which is not supported`);
  const data = entry.method === STORED ? Buffer.from(raw) : inflateRawSync(raw);
  if (data.length !== entry.size) throw new Error(`${entry.name} has ${data.length} bytes, the archive says ${entry.size}`);
  if (crc32(data) !== entry.crc) throw new Error(`${entry.name} fails its checksum`);
  return data;
}

export function readZipEntries(buffer: Buffer): ZipEntry[] {
  const end = endOfDirectory(buffer);
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const entries: ZipEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    const entry = directoryEntry(buffer, offset);
    offset = entry.next;
    if (entry.name.endsWith("/")) continue;
    entries.push({ name: entry.name, data: entryData(buffer, entry) });
  }
  return entries;
}
