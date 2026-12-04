// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The CBOR packager: a frame as the bytes that the portals library in C writes and reads, in the layout that
// the portals paradigm sets down under "The frame as text and as bytes":
//
//   a connection frame         [0, from, to, sync, [entry, ...]]
//   the connection is over     [3, from, to, code, message?]
//   an entry that calls        [index, name, payload?]
//   an entry that replies      [index, reply, code, body?]
//
// Each entry is wrapped as a byte string, and so is a payload. A whole number takes the fewest bytes that hold it. In
// a reply, code 0 is a value and its body is the payload. Codes 1 to 5 are the errors, and the body is the message.
//
// `unpack` reads a frame as the C library reads it, and gives what it read in the names of the frame in JSON, for the
// core to judge. Bytes that are not a list starting with 0 or 3, with a `from` and a `to` as text, are no frame.
// Outside a payload, a number of 9 bytes and an item that does not state its length are not read, and items after the
// ones named are not read at all. A part that cannot be read is given so that the core reads it as it reads the same
// break in JSON text:
//
//   - a `sync` or a `queue` that cannot be read is `null`, and so is an entry whose index cannot be read;
//   - an entry that cannot be read in full keeps its index, and the index it replies to when that was read, with
//     `error: null` in place of the rest;
//   - in the ended frame, a code or a message that cannot be read is `null`;
//   - a code that has no name, such as 0 in the ended frame, is given as its number.
//
// Text is UTF-8. A byte that begins no character is read as U+FFFD, and a text with half of a pair of surrogates
// cannot be packed.

import type { Entry, Failure, Frame, Packager } from "../types.ts";
import { CODES, isNumber, isObject } from "../helpers.ts";

// The major types of the items that frames and payloads are made of, and the simple values among them.
const UINT = 0, NEGATIVE = 1, BYTES = 2, TEXT = 3, LIST = 4, MAP = 5, SIMPLE = 7;
const FALSE = 20, TRUE = 21, NULL = 22;
// Which frame: its first item.
const CONNECTION = 0, ENDED = 3;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true }); // keeps a text's first character, whatever it is

// ───────────────────────────────── pack ──────────────────────────────────────

/** The head of an item: its major type, and a whole number in the fewest bytes that hold it. */
const head = (out: number[], major: number, n: number): void => {
  const [info, size] = n < 24 ? [n, 0] : n < 0x100 ? [24, 1] : n < 0x10000 ? [25, 2] : n < 0x100000000 ? [26, 4] : [27, 8];
  out.push((major << 5) | info);
  for (let at = size - 1; at >= 0; at--) out.push(Math.floor(n / 256 ** at) % 256);
};

/** A text or bytes: the head with the length, then the bytes. */
const put = (out: number[], major: number, bytes: ArrayLike<number>): void => {
  head(out, major, bytes.length);
  for (let at = 0; at < bytes.length; at++) out.push(bytes[at]);
};

/** A text, in UTF-8. Half of a pair of surrogates has no UTF-8, so a text that holds one cannot be packed. */
const text = (out: number[], value: unknown): void => {
  if (typeof value !== "string" || /\p{Cs}/u.test(value)) throw new TypeError("a text is a string of whole characters");
  put(out, TEXT, encoder.encode(value));
};

/** A number of the frame: its sync, an index, the index that a reply answers. */
const whole = (out: number[], value: unknown): void => {
  if (!isNumber(value, 0)) throw new TypeError("a number of a frame is whole, from 0 to 4294967295");
  head(out, UINT, value);
};

/** An error: the number of its code, then its message when it has one. */
const error = (out: number[], { code, message }: Failure): void => {
  const number = CODES.indexOf(code) + 1;
  if (number === 0) throw new TypeError(`the code of an error is one of ${CODES.join(", ")}`);
  head(out, UINT, number);
  if (message !== undefined) text(out, message);
};

/** A payload: plain data, and bytes as a `Uint8Array`. A whole number that JavaScript holds exactly is whole in CBOR
 * too, and any other number is a float of 64 bits. A key whose value is `undefined` has no value, and is left out.
 * Anything else that is not plain data cannot be packed. */
const value = (out: number[], data: unknown): void => {
  if (data === false || data === true || data === null) head(out, SIMPLE, data === false ? FALSE : data === true ? TRUE : NULL);
  else if (typeof data === "number" && Number.isSafeInteger(data)) head(out, data < 0 ? NEGATIVE : UINT, data < 0 ? -1 - data : data);
  else if (typeof data === "number") {
    const float = new DataView(new ArrayBuffer(8));
    float.setFloat64(0, data);
    out.push((SIMPLE << 5) | 27, ...new Uint8Array(float.buffer));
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
  } else throw new TypeError(`a payload is plain data, and ${typeof data} is not`);
};

/** An entry, bare: [index, name, payload?] or [index, reply, code, body?]. */
const entry = (one: Entry): number[] => {
  const out: number[] = [];
  if ("error" in one) {
    head(out, LIST, one.error.message === undefined ? 3 : 4);
    whole(out, one.index);
    whole(out, one.reply);
    error(out, one.error);
    return out;
  }
  head(out, LIST, ("call" in one ? 2 : 3) + (one.payload === undefined ? 0 : 1));
  whole(out, one.index);
  if ("call" in one) text(out, one.call);
  else {
    whole(out, one.reply);
    head(out, UINT, 0); // a value
  }
  if (one.payload !== undefined) {
    const payload: number[] = [];
    value(payload, one.payload);
    put(out, BYTES, payload);
  }
  return out;
};

/** Both frames begin [which, from, to, ...]. */
const begin = (out: number[], items: number, which: number, frame: Frame): void => {
  head(out, LIST, items);
  head(out, UINT, which);
  text(out, frame.from);
  text(out, frame.to);
};

const pack = (frame: Frame): Uint8Array => {
  const out: number[] = [];
  if ("queue" in frame) {
    begin(out, 5, CONNECTION, frame);
    whole(out, frame.sync);
    head(out, LIST, frame.queue.length);
    for (const one of frame.queue) put(out, BYTES, entry(one));
  } else {
    begin(out, frame.error.message === undefined ? 4 : 5, ENDED, frame);
    error(out, frame.error);
  }
  return new Uint8Array(out);
};

// ───────────────────────────────── unpack ────────────────────────────────────

/** Bytes being read, an item at a time. `at` is -1 once something could not be read, and nothing more is read. */
type Reader = { bytes: Uint8Array; at: number };

/** The next item's major type, its five low bits, and the number at its head, from up to 8 bytes after the first.
 * `undefined` when the bytes end first, or when the head states no number. */
const headOf = (r: Reader): { major: number; info: number; n: number } | undefined => {
  if (r.at < 0 || r.at >= r.bytes.length) return undefined;
  const first = r.bytes[r.at++], info = first & 31;
  const size = info < 24 ? 0 : info < 28 ? 2 ** (info - 24) : -1; // how many bytes follow the first
  if (size < 0 || r.at + size > r.bytes.length) return undefined;
  let n = info < 24 ? info : 0;
  for (let i = 0; i < size; i++) n = n * 256 + r.bytes[r.at++];
  return { major: first >> 5, info, n };
};

/** The number at the head of the next item of a frame, when the item is of this major type: a whole number, a
 * length, how many items a list has. `null` when it is not, or when the number takes 8 bytes: then nothing more is
 * read. */
const read = (r: Reader, major: number): number | null => {
  const item = headOf(r);
  if (item?.major === major && item.info < 27) return item.n;
  r.at = -1;
  return null;
};

/** The bytes that the next item of a frame holds, a text or bytes, where they are. `null` when it cannot be read. */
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

/** A code by its name. A code that has no name is given as its number, and one that cannot be read as `null`. */
const nameOf = (code: number | null): unknown => (code === null ? null : (CODES[code - 1] ?? code));

/** A float of 16 bits, from its bits: a sign, 5 bits of exponent, 10 of fraction. */
const half = (bits: number): number => {
  const exponent = (bits >> 10) & 31, fraction = bits & 1023;
  const magnitude = exponent === 0 ? fraction * 2 ** -24 : exponent === 31 ? (fraction === 0 ? Infinity : NaN) : (1024 + fraction) * 2 ** (exponent - 25);
  return bits & 0x8000 ? -magnitude : magnitude;
};

/** The next item of a payload, as plain data. A whole number takes up to 9 bytes, and a float 16, 32 or 64 bits. It
 * throws at anything else: a tag, another simple value, an item that does not state its length, a map with a key
 * that is not text, bytes that end too soon. */
const valueOf = (r: Reader): unknown => {
  const item = headOf(r);
  if (!item) throw new TypeError("no item that states its length");
  const { major, info, n } = item;
  if (major === UINT) return n;
  if (major === NEGATIVE) return -1 - n;
  if (major === BYTES || major === TEXT) {
    const end = r.at + n;
    if (end > r.bytes.length) throw new TypeError("the bytes end inside an item");
    const bytes = r.bytes.subarray(r.at, end);
    r.at = end;
    return major === BYTES ? bytes.slice() : decoder.decode(bytes);
  }
  if (major === LIST) {
    const list: unknown[] = [];
    while (list.length < n) list.push(valueOf(r));
    return list;
  }
  if (major === MAP) {
    const pairs: [string, unknown][] = [];
    while (pairs.length < n) {
      const key = valueOf(r);
      if (typeof key !== "string") throw new TypeError("a key of a map is text");
      pairs.push([key, valueOf(r)]);
    }
    return Object.fromEntries(pairs); // a key such as "__proto__" is a key of its own
  }
  if (major !== SIMPLE) throw new TypeError("a tag");
  if (info >= FALSE && info <= NULL) return [false, true, null][info - FALSE];
  // A float's bits are the bytes that the head was read from.
  const floats = new DataView(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength);
  if (info === 25) return half(n);
  if (info === 26) return floats.getFloat32(r.at - 4);
  if (info === 27) return floats.getFloat64(r.at - 8);
  throw new TypeError("a simple value that is not false, true, null or a float");
};

/** The payload wrapped in the next item: `{ payload }`, `{}` for a wrapper of no bytes, which holds no payload, and
 * `null` when it cannot be read. A wrapper holds one value, and nothing after it. */
const payloadOf = (r: Reader): { payload?: unknown } | null => {
  const bytes = span(r, BYTES);
  if (bytes === null) return null;
  if (bytes.length === 0) return {};
  const inner: Reader = { bytes, at: 0 };
  try {
    const payload = valueOf(inner);
    return inner.at === bytes.length ? { payload } : null;
  } catch {
    return null; // none of the kinds a payload is made of, or nested deeper than the stack goes
  }
};

/** An entry, from the bytes it was wrapped in. A call's second item is text, and a reply's is not. */
const entryOf = (bytes: Uint8Array): unknown => {
  const r: Reader = { bytes, at: 0 };
  const items = read(r, LIST), index = read(r, UINT);
  if (items === null || index === null) return null;
  if (r.at < bytes.length && bytes[r.at] >> 5 === TEXT) {
    const call = textOf(r), payload = items > 2 ? payloadOf(r) : {};
    return call === null || payload === null ? { index, error: null } : { index, call, ...payload };
  }
  const reply = read(r, UINT);
  if (reply === null) return { index, error: null };
  const code = read(r, UINT);
  if (code === 0) {
    const payload = items > 3 ? payloadOf(r) : {};
    return payload === null ? { index, reply, error: null } : { index, reply, ...payload };
  }
  const message = items > 3 ? textOf(r) : undefined;
  if (code === null || message === null) return { index, reply, error: null };
  return { index, reply, error: message === undefined ? { code: nameOf(code) } : { code: nameOf(code), message } };
};

/** The entries of a connection frame: as many as it says it carries, for as long as its bytes go on. An entry that is
 * not a byte string cannot be stepped over: it is `null`, and the last. */
const entriesOf = (r: Reader, count: number): unknown[] => {
  const queue: unknown[] = [];
  while (queue.length < count && r.at >= 0 && r.at < r.bytes.length) {
    const bytes = span(r, BYTES);
    queue.push(bytes === null ? null : entryOf(bytes));
  }
  return queue;
};

const unpack = (bytes: Uint8Array): unknown => {
  if (!(bytes instanceof Uint8Array)) return undefined;
  const r: Reader = { bytes, at: 0 };
  const items = read(r, LIST), which = read(r, UINT), from = textOf(r), to = textOf(r);
  if (items === null || which === null || from === null || to === null || items < 3 || (which !== CONNECTION && which !== ENDED)) return undefined;
  if (which === ENDED) {
    const error: { code?: unknown; message?: unknown } = {};
    if (items > 3) error.code = nameOf(read(r, UINT));
    if (items > 4) error.message = textOf(r);
    return { from, to, error };
  }
  const sync = read(r, UINT), count = items > 4 ? read(r, LIST) : null;
  return { from, to, sync, queue: count === null ? null : entriesOf(r, count) };
};

/** Frames as the bytes of the portals library in C. */
export const cbor: Packager<Uint8Array> = { pack, unpack };
