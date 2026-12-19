// Minimal MessagePack encoder for Hyperliquid L1 action hashing.
//
// Hyperliquid hashes the msgpack encoding of the action object, so key order
// and integer width matter: the server re-encodes the action it receives and
// recovers the signer from the hash. This encoder covers exactly the value
// kinds an order action contains (map, array, string, bool, integer, null)
// and refuses anything else instead of guessing an encoding.
//
// Integers use the smallest canonical width, matching Python's msgpack
// packb(..., use_bin_type=True) as used by Hyperliquid's official SDK.

const textEncoder = new TextEncoder();

/**
 * Encode a value as MessagePack bytes.
 * @param {null|boolean|number|bigint|string|Array|object} value
 * @returns {Uint8Array}
 */
export function encodeMsgpack(value) {
  const chunks = [];
  encodeInto(value, chunks);
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function bytes(...nums) {
  return Uint8Array.from(nums);
}

function encodeInto(value, chunks) {
  if (value === null || value === undefined) {
    if (value === undefined) throw new TypeError("msgpack: undefined is not encodable");
    chunks.push(bytes(0xc0));
    return;
  }
  if (value === false) return void chunks.push(bytes(0xc2));
  if (value === true) return void chunks.push(bytes(0xc3));
  if (typeof value === "bigint") return void chunks.push(encodeInt(value));
  if (typeof value === "number") {
    if (!Number.isInteger(value)) {
      // Order actions carry prices/sizes as strings. A float here means a
      // caller bug; failing loudly beats hashing a wrong encoding.
      throw new TypeError(`msgpack: non-integer number ${value} is not supported`);
    }
    return void chunks.push(encodeInt(BigInt(value)));
  }
  if (typeof value === "string") return void chunks.push(encodeString(value));
  if (Array.isArray(value)) {
    chunks.push(encodeArrayHeader(value.length));
    for (const item of value) encodeInto(item, chunks);
    return;
  }
  if (typeof value === "object") {
    // Object.entries preserves insertion order for string keys, which is the
    // order Hyperliquid expects (type, orders, grouping / a, b, p, s, r, t).
    const entries = Object.entries(value);
    chunks.push(encodeMapHeader(entries.length));
    for (const [k, v] of entries) {
      chunks.push(encodeString(k));
      encodeInto(v, chunks);
    }
    return;
  }
  throw new TypeError(`msgpack: unsupported type ${typeof value}`);
}

function encodeInt(v) {
  if (v >= 0n) {
    if (v < 0x80n) return bytes(Number(v));
    if (v <= 0xffn) return bytes(0xcc, Number(v));
    if (v <= 0xffffn) return u16(0xcd, Number(v));
    if (v <= 0xffffffffn) return u32(0xce, Number(v));
    return u64(0xcf, v);
  }
  if (v >= -32n) return bytes(Number(v) & 0xff);
  if (v >= -128n) return bytes(0xd0, Number(v) & 0xff);
  if (v >= -32768n) return u16(0xd1, Number(v) & 0xffff);
  if (v >= -2147483648n) return u32(0xd2, Number(v) >>> 0);
  return u64(0xd3, v & 0xffffffffffffffffn);
}

function u16(marker, v) {
  return bytes(marker, (v >> 8) & 0xff, v & 0xff);
}

function u32(marker, v) {
  return bytes(marker, (v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
}

function u64(marker, v) {
  const out = new Uint8Array(9);
  out[0] = marker;
  let rest = v;
  for (let i = 8; i >= 1; i--) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

function encodeString(s) {
  const body = textEncoder.encode(s);
  const len = body.length;
  let header;
  if (len < 32) header = bytes(0xa0 | len);
  else if (len <= 0xff) header = bytes(0xd9, len);
  else if (len <= 0xffff) header = u16(0xda, len);
  else header = u32(0xdb, len);
  const out = new Uint8Array(header.length + len);
  out.set(header, 0);
  out.set(body, header.length);
  return out;
}

function encodeArrayHeader(len) {
  if (len < 16) return bytes(0x90 | len);
  if (len <= 0xffff) return u16(0xdc, len);
  return u32(0xdd, len);
}

function encodeMapHeader(len) {
  if (len < 16) return bytes(0x80 | len);
  if (len <= 0xffff) return u16(0xde, len);
  return u32(0xdf, len);
}

/** Hex string (no 0x) for a byte array; used in tests and debug logs. */
export function bytesToHex(b) {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
