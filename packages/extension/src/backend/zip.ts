import * as zlib from "node:zlib";

export const MAX_BYTES = 64 * 1024 * 1024;
export const MAX_ENTRIES = 2048;

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n >>> 0;
});

export function crc32(bytes: Buffer) {
  if (typeof zlib.crc32 === "function") return zlib.crc32(bytes);
  let c = 0xffffffff;
  for (const b of bytes) c = (c >>> 8) ^ crcTable[(c ^ b) & 255];
  return (c ^ 0xffffffff) >>> 0;
}

function check(test: unknown, message: string): asserts test {
  if (!test) throw Error("Invalid ZIP: " + message);
}

function safeName(name: string) {
  check(
    name.length &&
      Buffer.byteLength(name) <= 65535 &&
      !/[\\:\x00-\x1f]/u.test(name) &&
      name.split("/").every((part) => part && part !== ".." && part !== "."),
    "unsafe member name",
  );
}

export function writeZip(files: Map<string, Buffer>) {
  check(files.size <= MAX_ENTRIES, "too many members");
  const chunks: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  let total = 0;
  for (const [name, data] of files) {
    safeName(name);
    total += data.length;
    check(total <= MAX_BYTES, "portable size limit");
    const encoded = Buffer.from(name);
    const deflated = zlib.deflateRawSync(data, { level: 1 });
    const method = deflated.length < data.length ? 8 : 0;
    const packed = method ? deflated : data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(encoded.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    chunks.push(local, encoded, packed);
    directory.push(central, encoded);
    offset += local.length + encoded.length + packed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  check(offset + central.length + 22 <= MAX_BYTES, "compressed size limit");
  return Buffer.concat([...chunks, central, end]);
}
