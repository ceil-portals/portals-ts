// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The JSON packagers: a frame is the JSON text that the portals paradigm describes. `json` gives and takes that
// text as a string, `jsonBytes` as its UTF-8 bytes.

import type { Packager } from "../types.ts";

/** What JSON text holds, as plain data. `undefined` when the text cannot be had, or is not JSON. */
const parse = (text: () => string): unknown => {
  try {
    return JSON.parse(text());
  } catch {
    return undefined;
  }
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true }); // throws on bytes that are not UTF-8

/** Frames as JSON text. A payload of `undefined` is no payload: the text leaves the key out. `null` is a value of
 * its own (rule 9). */
export const json: Packager<string> = {
  pack: (frame) => JSON.stringify(frame),
  unpack: (text) => parse(() => text),
};

/** Frames as the UTF-8 bytes of the same text. */
export const jsonBytes: Packager<Uint8Array> = {
  pack: (frame) => encoder.encode(JSON.stringify(frame)),
  unpack: (bytes) => parse(() => decoder.decode(bytes)),
};
