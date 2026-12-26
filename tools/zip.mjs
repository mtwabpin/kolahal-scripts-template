// Writes and reads small zip files in memory, for pictures.mjs. No file is unpacked here: a reader gets names and bytes.
import { deflateRawSync, inflateRawSync } from 'node:zlib';

const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const UTF8 = 0x0800;
const DAY = 0x21; // 1 January 1980, the first day a zip can have: the same files always give the same zip

/** A zip of [files], a list of { name, bytes }. Each is packed, or stored where that is smaller. */
export function writeZip(files) {
  const parts = [];
  const list = [];
  let at = 0;
  for (const { name, bytes } of files) {
    const path = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(bytes);
    const smaller = packed.length < bytes.length;
    const data = smaller ? packed : bytes;
    // What the entry's own header and its line in the list at the end have in common.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(UTF8, 2);
    common.writeUInt16LE(smaller ? 8 : 0, 4);
    common.writeUInt16LE(DAY, 8);
    common.writeUInt32LE(crc32(bytes), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(bytes.length, 18);
    common.writeUInt16LE(path.length, 22);
    const local = Buffer.alloc(4);
    local.writeUInt32LE(LOCAL);
    parts.push(local, common, path, data);
    const central = Buffer.alloc(6);
    central.writeUInt32LE(CENTRAL);
    central.writeUInt16LE(20, 4);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(at, 10);
    list.push(central, common, rest, path);
    at += 30 + path.length + data.length;
  }
  const central = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, central, end]);
}

/**
 * The files of the zip [bytes], as { name: bytes }. It comes from outside: only the names in [names] are taken, each once
 * and of at most [most] bytes, whatever the zip says of them. Anything else in it throws an Error that says what.
 */
export function readZip(bytes, { names, most }) {
  const broken = () => new Error('the zip is damaged');
  let end = bytes.length - 22;
  while (end >= 0 && bytes.readUInt32LE(end) !== END) end--;
  if (end < 0) throw new Error('it isn\'t a zip');
  const count = bytes.readUInt16LE(end + 10);
  const files = {};
  try {
    let at = bytes.readUInt32LE(end + 16);
    for (let i = 0; i < count; i++) {
      if (bytes.readUInt32LE(at) !== CENTRAL) throw broken();
      const flags = bytes.readUInt16LE(at + 8);
      const method = bytes.readUInt16LE(at + 10);
      const crc = bytes.readUInt32LE(at + 16);
      const packed = bytes.readUInt32LE(at + 20);
      const length = bytes.readUInt16LE(at + 28);
      const local = bytes.readUInt32LE(at + 42);
      const name = bytes.toString('utf8', at + 46, at + 46 + length);
      at += 46 + length + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
      if (!names.includes(name)) throw new Error(`the zip has a file that doesn't belong there: ${JSON.stringify(name.slice(0, 80))}`);
      if (Object.hasOwn(files, name)) throw new Error(`the zip has ${name} twice`);
      if (flags & 1 || (method !== 0 && method !== 8)) throw new Error(`${name} is packed in a way this tool doesn't read`);
      if (bytes.readUInt32LE(local) !== LOCAL) throw broken();
      const from = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
      if (from + packed > bytes.length) throw broken();
      const data = bytes.subarray(from, from + packed);
      let file;
      try { file = method ? inflateRawSync(data, { maxOutputLength: most }) : Buffer.from(data); } catch (e) {
        if (e.code === 'ERR_BUFFER_TOO_LARGE') throw new Error(`${name} is larger than ${most / 1024} KB`);
        throw broken();
      }
      if (file.length > most) throw new Error(`${name} is larger than ${most / 1024} KB`);
      if (crc32(file) !== crc) throw broken();
      files[name] = file;
    }
  } catch (e) {
    // A place outside the file.
    throw e instanceof RangeError ? broken() : e;
  }
  return files;
}
