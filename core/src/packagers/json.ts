// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The JSON packagers: a frame is the JSON text that the portals paradigm describes. `json` returns and takes that
// text as a string, and `jsonBytes` as its UTF-8 bytes.

import type { Packager } from "../types.ts";
import { isObject, LIMITS, UNREADABLE } from "../helpers.ts";

/** An array or a map. */
const isContainer = (value: unknown): value is object => typeof value === "object" && value !== null;

/** Whether more than `depth` arrays and maps are inside each other in a payload. This reads the payload one level at a
 * time, down to the limit at most, so it does not recurse, and it reads no value twice. */
const isTooDeep = (payload: unknown, depth: number): boolean => {
  let containers: object[] = isContainer(payload) ? [payload] : [];
  for (let level = 1; level <= depth && containers.length > 0; level++) {
    const inner: object[] = [];
    for (const one of containers) for (const value of Array.isArray(one) ? one : Object.values(one)) if (isContainer(value)) inner.push(value);
    containers = inner;
  }
  return containers.length > 0;
};

/** An entry as the core reads it. A payload that is nested too deep is unreadable, as with `cbor`. */
const entryOf = (entry: unknown, depth: number): unknown => (isObject(entry) && isTooDeep(entry.payload, depth) ? { ...entry, payload: UNREADABLE } : entry);

/** Returns the frame that JSON text holds, as plain data, or `undefined` if the text cannot be obtained or is not
 * JSON. The default limits apply without a core, and with a core whose state has none. */
const parse = (text: () => string, { depth } = LIMITS): unknown => {
  try {
    const frame: unknown = JSON.parse(text());
    if (isObject(frame) && Array.isArray(frame.queue)) frame.queue = frame.queue.map((entry) => entryOf(entry, depth));
    return frame;
  } catch {
    return undefined;
  }
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true }); // throws on bytes that are not UTF-8

/** Frames as JSON text. A payload of `undefined` means no payload, and the text omits the key. `null` is a value in
 * its own right (rule 9). */
export const json: Packager<string> = {
  pack: (frame) => JSON.stringify(frame),
  unpack: (text, core) => parse(() => text, core?.state().limits),
};

/** Frames as the UTF-8 bytes of the same text. */
export const jsonBytes: Packager<Uint8Array> = {
  pack: (frame) => encoder.encode(JSON.stringify(frame)),
  unpack: (bytes, core) => parse(() => decoder.decode(bytes), core?.state().limits),
};
