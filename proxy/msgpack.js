'use strict';

class Incomplete extends Error {}

function encode(value) {
  const parts = [];
  write(value, parts);
  return Buffer.concat(parts);
}

function write(value, parts) {
  if (value === null || value === undefined) {
    parts.push(Buffer.from([0xc0]));
  } else if (typeof value === 'boolean') {
    parts.push(Buffer.from([value ? 0xc3 : 0xc2]));
  } else if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      const buf = Buffer.alloc(9);
      buf[0] = 0xcb;
      buf.writeDoubleBE(value, 1);
      parts.push(buf);
    } else if (value >= 0 && value < 128) {
      parts.push(Buffer.from([value]));
    } else if (value >= 0 && value <= 0xffffffff) {
      const buf = Buffer.alloc(5);
      buf[0] = 0xce;
      buf.writeUInt32BE(value, 1);
      parts.push(buf);
    } else {
      const buf = Buffer.alloc(9);
      buf[0] = 0xd3;
      buf.writeBigInt64BE(BigInt(value), 1);
      parts.push(buf);
    }
  } else if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    if (bytes.length < 32) parts.push(Buffer.from([0xa0 | bytes.length]));
    else if (bytes.length < 256) parts.push(Buffer.from([0xd9, bytes.length]));
    else if (bytes.length < 65536) parts.push(Buffer.from([0xda, bytes.length >> 8, bytes.length & 0xff]));
    else {
      const head = Buffer.alloc(5);
      head[0] = 0xdb;
      head.writeUInt32BE(bytes.length, 1);
      parts.push(head);
    }
    parts.push(bytes);
  } else if (Array.isArray(value)) {
    if (value.length < 16) parts.push(Buffer.from([0x90 | value.length]));
    else parts.push(Buffer.from([0xdc, value.length >> 8, value.length & 0xff]));
    for (const item of value) write(item, parts);
  } else {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined);
    if (keys.length < 16) parts.push(Buffer.from([0x80 | keys.length]));
    else parts.push(Buffer.from([0xde, keys.length >> 8, keys.length & 0xff]));
    for (const key of keys) {
      write(key, parts);
      write(value[key], parts);
    }
  }
}

/** Decodes one value from `buf` at `offset`. Throws `Incomplete` when `buf` ends early. */
function decode(buf, offset = 0) {
  const need = (count) => {
    if (offset + count > buf.length) throw new Incomplete();
  };
  const take = (count) => {
    need(count);
    const start = offset;
    offset += count;
    return start;
  };
  const readString = (length) => buf.toString('utf8', take(length), offset);
  const readArray = (length) => {
    const out = [];
    for (let i = 0; i < length; i++) out.push(next());
    return out;
  };
  const readMap = (length) => {
    const out = {};
    for (let i = 0; i < length; i++) {
      const key = next();
      out[key] = next();
    }
    return out;
  };
  const next = () => {
    const tag = buf[take(1)];
    if (tag < 0x80) return tag;
    if (tag >= 0xe0) return tag - 0x100;
    if (tag >= 0xa0 && tag <= 0xbf) return readString(tag & 0x1f);
    if (tag >= 0x90 && tag <= 0x9f) return readArray(tag & 0x0f);
    if (tag >= 0x80 && tag <= 0x8f) return readMap(tag & 0x0f);
    switch (tag) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xc4: { const n = buf[take(1)]; const s = take(n); return buf.subarray(s, offset); }
      case 0xc5: { const n = buf.readUInt16BE(take(2)); const s = take(n); return buf.subarray(s, offset); }
      case 0xc6: { const n = buf.readUInt32BE(take(4)); const s = take(n); return buf.subarray(s, offset); }
      case 0xca: return buf.readFloatBE(take(4));
      case 0xcb: return buf.readDoubleBE(take(8));
      case 0xcc: return buf[take(1)];
      case 0xcd: return buf.readUInt16BE(take(2));
      case 0xce: return buf.readUInt32BE(take(4));
      case 0xcf: return Number(buf.readBigUInt64BE(take(8)));
      case 0xd0: return buf.readInt8(take(1));
      case 0xd1: return buf.readInt16BE(take(2));
      case 0xd2: return buf.readInt32BE(take(4));
      case 0xd3: return Number(buf.readBigInt64BE(take(8)));
      case 0xd9: return readString(buf[take(1)]);
      case 0xda: return readString(buf.readUInt16BE(take(2)));
      case 0xdb: return readString(buf.readUInt32BE(take(4)));
      case 0xdc: return readArray(buf.readUInt16BE(take(2)));
      case 0xdd: return readArray(buf.readUInt32BE(take(4)));
      case 0xde: return readMap(buf.readUInt16BE(take(2)));
      case 0xdf: return readMap(buf.readUInt32BE(take(4)));
      default: throw new Error(`unsupported msgpack tag 0x${tag.toString(16)}`);
    }
  };
  const value = next();
  return { value, offset };
}

module.exports = { encode, decode, Incomplete };
