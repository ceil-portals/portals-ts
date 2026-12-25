// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The CBOR packager: a frame as the bytes that the portals library in C writes and reads, in the layout that
// the portals paradigm defines under "The frame as text and as bytes":
//
//   a connection frame         [0, from, to, sync, [entry, ...]]
//   the connection is over     [3, from, to, code, message?]
//   an entry that calls        [index, name, payload?]
//   an entry that replies      [index, reply, code, body?]
//
// Each entry is wrapped in a byte string, and so is a payload. An integer is written in the fewest bytes that hold it.
// In a reply, code 0 is a value and its body is the payload. Codes 1 to 5 are the errors, and the body is the message.
//
// `unpack` reads a frame as the C library reads it, and returns what it read under the keys of the frame in JSON, for
// the core to judge. Bytes that are not an array starting with an unsigned integer, with a `from` and a `to` as
// strings, are not a frame. An array that starts with a number other than 0 and 3 is a frame of another version (rule
// 20): it is returned as `{ from, to, v }`, where `v` is that number, and nothing after the ids is read. Outside a
// payload, a number written in 9 bytes and an indefinite-length item are not read, and items after the named ones are
// not read at all. A part that cannot be read is returned in a form that the core handles as it would handle the same
// problem in JSON text:
//
//   - a `sync` or a `queue` that cannot be read is `null`, and so is an entry whose index cannot be read;
//   - an entry that cannot be read in full keeps its index, and the index it replies to if that was read, with
//     `error: null` in place of the rest;
//   - a payload whose wrapper was read, but not the value in it, is `UNREADABLE`;
//   - in the ended frame, a code or a message that cannot be read is `null`;
//   - a code that has no name, such as 0 in the ended frame, is returned as its number.
//
// Strings are UTF-8. An invalid UTF-8 byte is read as U+FFFD, and a string with a lone surrogate cannot be packed.

import type { Core, Entry, Failure, Frame, Packager } from "../types.ts";
import { CODES, isNumber, isObject, LIMITS, UNREADABLE } from "../helpers.ts";

// The major types of the items that frames and payloads are made of, and the simple values among them.
const UINT = 0, NEGATIVE = 1, BYTES = 2, TEXT = 3, LIST = 4, MAP = 5, SIMPLE = 7;
const FALSE = 20, TRUE = 21, NULL = 22;
// The kind of frame, given by its first item.
const CONNECTION = 0, ENDED = 3;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true }); // keeps a string's first character, whatever it is

// ───────────────────────────────── pack ──────────────────────────────────────

/** Bytes being written: the first `at` of `bytes`, which is replaced by a longer array when it is full. */
type Writer = { bytes: Uint8Array; at: number };

/** Makes room for `count` more bytes. The array at least doubles, so that many small items copy it only a few times. */
const reserve = (out: Writer, count: number): void => {
  if (out.at + count <= out.bytes.length) return;
  const longer = new Uint8Array(Math.max(out.at + count, 2 * out.bytes.length));
  longer.set(out.bytes);
  out.bytes = longer;
};

/** Writes the head of an item: its major type, and an integer in the fewest bytes that hold it. */
const head = (out: Writer, major: number, n: number): void => {
  const [info, size] = n < 24 ? [n, 0] : n < 0x100 ? [24, 1] : n < 0x10000 ? [25, 2] : n < 0x100000000 ? [26, 4] : [27, 8];
  reserve(out, 1 + size);
  out.bytes[out.at++] = (major << 5) | info;
  for (let at = size - 1; at >= 0; at--) out.bytes[out.at++] = Math.floor(n / 256 ** at) % 256;
};

/** Writes a string or bytes: the head with the length, then the bytes. They are copied in one step, because a payload
 * may be almost as long as a frame, and a side packs it again each time it resends it. */
const put = (out: Writer, major: number, bytes: Uint8Array): void => {
  head(out, major, bytes.length);
  reserve(out, bytes.length);
  out.bytes.set(bytes, out.at);
  out.at += bytes.length;
};

/** Wraps everything that was written from `start` on in a byte string. The length of the head depends on the length of
 * the content, so the content is written first, and moved when the head is written in front of it. */
const wrap = (out: Writer, start: number): void => {
  const content = out.bytes.slice(start, out.at);
  out.at = start;
  put(out, BYTES, content);
};

/** Writes a string in UTF-8. A lone surrogate has no UTF-8 form, so a string that holds one cannot be packed. */
const text = (out: Writer, value: unknown): void => {
  if (typeof value !== "string" || /\p{Cs}/u.test(value)) throw new TypeError("the value must be a string without lone surrogates");
  put(out, TEXT, encoder.encode(value));
};

/** Writes a number of the frame: its sync, an index, or the index of the call that a reply is for. */
const whole = (out: Writer, value: unknown): void => {
  if (!isNumber(value, 0)) throw new TypeError("a frame number must be an integer from 0 to 4294967295");
  head(out, UINT, value);
};

/** Writes an error: the number of its code, then its message if it has one. */
const error = (out: Writer, { code, message }: Failure): void => {
  const number = CODES.indexOf(code) + 1;
  if (number === 0) throw new TypeError(`an error code must be one of ${CODES.join(", ")}`);
  head(out, UINT, number);
  if (message !== undefined) text(out, message);
};

/** Writes a payload: plain data, and bytes as a `Uint8Array`. An integer that JavaScript holds exactly is an integer
 * in CBOR too, and any other number is a 64-bit float. A key whose value is `undefined` has no value, and is omitted.
 * Anything else that is not plain data cannot be packed. */
const value = (out: Writer, data: unknown): void => {
  if (data === false || data === true || data === null) head(out, SIMPLE, data === false ? FALSE : data === true ? TRUE : NULL);
  else if (typeof data === "number" && Number.isSafeInteger(data)) head(out, data < 0 ? NEGATIVE : UINT, data < 0 ? -1 - data : data);
  else if (typeof data === "number") {
    reserve(out, 9);
    out.bytes[out.at] = (SIMPLE << 5) | 27;
    new DataView(out.bytes.buffer).setFloat64(out.at + 1, data);
    out.at += 9;
  } else if (typeof data === "string") text(out, data);
  else if (data instanceof Uint8Array) put(out, BYTES, data);
  else if (Array.isArray(data)) {
    head(out, LIST, data.length);
    for (const item of data) value(out, item);
  } else if (isObject(data)) {
    const pairs = Object.entries(data).filter(([, item]) => item !== undefined);
    head(out, MAP, pairs.length);
    for (const [key, item] of pairs) {
      text(out, key);
      value(out, item);
    }
  } else throw new TypeError(`a payload must be plain data, not ${typeof data}`);
};

/** Writes an entry, wrapped: [index, name, payload?] or [index, reply, code, body?]. */
const entry = (out: Writer, one: Entry): void => {
  const start = out.at;
  if ("error" in one) {
    head(out, LIST, one.error.message === undefined ? 3 : 4);
    whole(out, one.index);
    whole(out, one.reply);
    error(out, one.error);
    return wrap(out, start);
  }
  head(out, LIST, ("call" in one ? 2 : 3) + (one.payload === undefined ? 0 : 1));
  whole(out, one.index);
  if ("call" in one) text(out, one.call);
  else {
    whole(out, one.reply);
    head(out, UINT, 0); // a value
  }
  if (one.payload !== undefined) {
    const payload = out.at;
    value(out, one.payload);
    wrap(out, payload);
  }
  wrap(out, start);
};

/** Both frames begin with [which, from, to, ...]. */
const begin = (out: Writer, items: number, which: number, frame: Frame): void => {
  head(out, LIST, items);
  head(out, UINT, which);
  text(out, frame.from);
  text(out, frame.to);
};

const pack = (frame: Frame): Uint8Array => {
  const out: Writer = { bytes: new Uint8Array(64), at: 0 };
  if ("queue" in frame) {
    begin(out, 5, CONNECTION, frame);
    whole(out, frame.sync);
    head(out, LIST, frame.queue.length);
    for (const one of frame.queue) entry(out, one);
  } else {
    begin(out, frame.error.message === undefined ? 4 : 5, ENDED, frame);
    error(out, frame.error);
  }
  return out.bytes.slice(0, out.at);
};

// ───────────────────────────────── unpack ────────────────────────────────────

/** Bytes being read, an item at a time. `at` is -1 once something could not be read, and nothing more is read. */
type Reader = { bytes: Uint8Array; at: number };

/** Reads the next item's major type, its five low bits, and the number in its head, from up to 8 bytes after the
 * first. Returns `undefined` if the bytes end first, or if the head holds no number. */
const headOf = (r: Reader): { major: number; info: number; n: number } | undefined => {
  if (r.at < 0 || r.at >= r.bytes.length) return undefined;
  const first = r.bytes[r.at++], info = first & 31;
  const size = info < 24 ? 0 : info < 28 ? 2 ** (info - 24) : -1; // how many bytes follow the first
  if (size < 0 || r.at + size > r.bytes.length) return undefined;
  let n = info < 24 ? info : 0;
  for (let i = 0; i < size; i++) n = n * 256 + r.bytes[r.at++];
  return { major: first >> 5, info, n };
};

/** Reads the number in the head of the next item of a frame, if the item is of this major type: an integer, a
 * length, or how many items an array has. Returns `null` if it is not, or if the number takes 8 bytes, and then
 * nothing more is read. */
const read = (r: Reader, major: number): number | null => {
  const item = headOf(r);
  if (item?.major === major && item.info < 27) return item.n;
  r.at = -1;
  return null;
};

/** Returns the bytes that the next item of a frame holds, a string or bytes, without copying them, or `null` if the
 * item cannot be read. */
const span = (r: Reader, major: number): Uint8Array | null => {
  const length = read(r, major);
  if (length === null || r.at + length > r.bytes.length) {
    r.at = -1;
    return null;
  }
  r.at += length;
  return r.bytes.subarray(r.at - length, r.at);
};

const textOf = (r: Reader): string | null => {
  const bytes = span(r, TEXT);
  return bytes === null ? null : decoder.decode(bytes);
};

/** A code as its name. A code that has no name is returned as its number, and one that cannot be read as `null`. */
const nameOf = (code: number | null): unknown => (code === null ? null : (CODES[code - 1] ?? code));

/** A 16-bit float, from its bits: a sign bit, 5 exponent bits and 10 fraction bits. */
const half = (bits: number): number => {
  const exponent = (bits >> 10) & 31, fraction = bits & 1023;
  const magnitude = exponent === 0 ? fraction * 2 ** -24 : exponent === 31 ? (fraction === 0 ? Infinity : NaN) : (1024 + fraction) * 2 ** (exponent - 25);
  return bits & 0x8000 ? -magnitude : magnitude;
};

/** Reads the next item of a payload as plain data. An integer takes up to 9 bytes, and a float 16, 32 or 64 bits. It
 * throws on anything else: a tag, another simple value, an indefinite-length item, a map with a key that is not a
 * string, more than `levels` arrays and maps inside each other, or bytes that end too soon. */
const valueOf = (r: Reader, levels: number): unknown => {
  const item = headOf(r);
  if (!item) throw new TypeError("expected a definite-length item");
  const { major, info, n } = item;
  if (major === UINT) return n;
  if (major === NEGATIVE) return -1 - n;
  if (major === BYTES || major === TEXT) {
    const end = r.at + n;
    if (end > r.bytes.length) throw new TypeError("the bytes end inside an item");
    const bytes = r.bytes.subarray(r.at, end);
    r.at = end;
    // The bytes are copied. The `slice` of a Node `Buffer` copies nothing.
    return major === BYTES ? new Uint8Array(bytes) : decoder.decode(bytes);
  }
  if (levels < 1 && (major === LIST || major === MAP)) throw new TypeError("the payload is nested too deep");
  if (major === LIST) {
    const list: unknown[] = [];
    while (list.length < n) list.push(valueOf(r, levels - 1));
    return list;
  }
  if (major === MAP) {
    const pairs: [string, unknown][] = [];
    while (pairs.length < n) {
      const key = valueOf(r, levels - 1);
      if (typeof key !== "string") throw new TypeError("a map key must be a string");
      pairs.push([key, valueOf(r, levels - 1)]);
    }
    return Object.fromEntries(pairs); // a key such as "__proto__" becomes an ordinary own key
  }
  if (major !== SIMPLE) throw new TypeError("tags are not supported");
  if (info >= FALSE && info <= NULL) return [false, true, null][info - FALSE];
  // A float's bits are the bytes that the head was read from.
  const floats = new DataView(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength);
  if (info === 25) return half(n);
  if (info === 26) return floats.getFloat32(r.at - 4);
  if (info === 27) return floats.getFloat64(r.at - 8);
  throw new TypeError("a simple value must be false, true, null or a float");
};

/** Reads the payload wrapped in the next item: `{ payload }`, `{}` for a wrapper of zero bytes, which holds no
 * payload, or `null` if the item is not a wrapper. A wrapper holds one value, and nothing after it. */
const payloadOf = (r: Reader, depth: number): { payload?: unknown } | null => {
  const bytes = span(r, BYTES);
  if (bytes === null) return null;
  if (bytes.length === 0) return {};
  const inner: Reader = { bytes, at: 0 };
  try {
    const payload = valueOf(inner, depth);
    return { payload: inner.at === bytes.length ? payload : UNREADABLE };
  } catch {
    return { payload: UNREADABLE }; // not one of the kinds a payload is made of, or nested too deep
  }
};

/** Reads an entry from the bytes it was wrapped in. A call's second item is a string, and a reply's is not. Bytes that
 * follow the list are not items of it, so an item that the list does not have cannot be read. */
const entryOf = (bytes: Uint8Array, depth: number): unknown => {
  const r: Reader = { bytes, at: 0 };
  const items = read(r, LIST), index = read(r, UINT);
  if (!items || index === null) return null;
  if (items > 1 && r.at < bytes.length && bytes[r.at] >> 5 === TEXT) {
    const call = textOf(r), payload = items > 2 ? payloadOf(r, depth) : {};
    return call === null || payload === null ? { index, error: null } : { index, call, ...payload };
  }
  const reply = items > 1 ? read(r, UINT) : null;
  if (reply === null) return { index, error: null };
  const code = items > 2 ? read(r, UINT) : null;
  if (code === 0) {
    const payload = items > 3 ? payloadOf(r, depth) : {};
    return payload === null ? { index, reply, error: null } : { index, reply, ...payload };
  }
  const message = items > 3 ? textOf(r) : undefined;
  if (code === null || message === null) return { index, reply, error: null };
  return { index, reply, error: message === undefined ? { code: nameOf(code) } : { code: nameOf(code), message } };
};

/** Reads the entries of a connection frame: as many as it declares, for as long as its bytes last. An entry that is
 * not a byte string cannot be skipped over: it is `null`, and the last one read. */
const entriesOf = (r: Reader, count: number, depth: number): unknown[] => {
  const queue: unknown[] = [];
  while (queue.length < count && r.at >= 0 && r.at < r.bytes.length) {
    const bytes = span(r, BYTES);
    queue.push(bytes === null ? null : entryOf(bytes, depth));
  }
  return queue;
};

/** Reads a frame. The default limits apply without a core, and with a core whose state has none. */
const unpack = (bytes: Uint8Array, core?: Core): unknown => {
  if (!(bytes instanceof Uint8Array)) return undefined;
  const r: Reader = { bytes, at: 0 };
  const items = read(r, LIST), which = read(r, UINT), from = textOf(r), to = textOf(r);
  if (items === null || which === null || from === null || to === null || items < 3) return undefined;
  if (which !== CONNECTION && which !== ENDED) return { from, to, v: which }; // a frame of another version (rule 20)
  if (which === ENDED) {
    const error: { code?: unknown; message?: unknown } = {};
    if (items > 3) error.code = nameOf(read(r, UINT));
    if (items > 4) error.message = textOf(r);
    return { from, to, error };
  }
  const sync = items > 3 ? read(r, UINT) : null, count = items > 4 ? read(r, LIST) : null;
  const { depth } = core?.state().limits ?? LIMITS;
  return { from, to, sync, queue: count === null ? null : entriesOf(r, count, depth) };
};

/** Frames as the bytes of the portals library in C. */
export const cbor: Packager<Uint8Array> = { pack, unpack };
