// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// What the two fuzz tests share, `mutated.ts` and `sequences.ts`: numbers from a seed, the paradigm's test cases as the
// data of each packager, the mutations that turn this data into data that is almost a frame, and how the tests report.
//
// The test cases are the paradigm's `examples.json`, in the folder that `PARADIGM` points to, or else in the paradigm's
// repository next to this one. FUZZ_TIMES=100 makes each of the two tests run 100 times as many inputs.

import { cbor, json, jsonBytes, type Packager } from "../../src/index.ts";
import { check, finish, keep } from "./harness.ts";

declare const process: {
  env: { [name: string]: string | undefined };
  getBuiltinModule(name: "node:fs"): { readFileSync(path: string, encoding: "utf8"): string };
  getBuiltinModule(name: "node:util"): { isDeepStrictEqual(one: unknown, other: unknown): boolean };
};
declare const setImmediate: (run: () => void) => unknown;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** By how much FUZZ_TIMES multiplies the number of inputs. */
export const times = Number(process.env.FUZZ_TIMES ?? 1);

/** Whether two values are the same plain data. `NaN` is the same as `NaN`. */
export const { isDeepStrictEqual: same } = process.getBuiltinModule("node:util");

/** Waits until every microtask has run. A core sends its frames in one. */
export const turn = (): Promise<void> => new Promise((done) => void setImmediate(done));

/** Returns an integer from 0 to `below` - 1. */
export type Draw = (below: number) => number;

/** A generator of integers. The same seed always gives the same sequence. */
export const seeded = (seed: number): Draw => (below) => {
  seed = (seed + 0x6d2b79f5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
};

export const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
export const bytesOf = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));

// ── reporting ─────────────────────────────────────────────────────────────────

/** A packager's data as a failed check prints it: JSON text in quotes, and bytes in hex. */
export const shown = (data: unknown): string => (data instanceof Uint8Array ? hexOf(data) : JSON.stringify(data));

/** Records a frame that a core sent, if FRAMES_OUT is set. A long run sends millions of them. */
export const keepFrame = (frame: unknown): void => {
  if (process.env.FRAMES_OUT) keep(JSON.stringify(frame));
};

/** One check on all the inputs of a run: its name, how often it failed, and with what it failed first. */
export type Tally = { name: string; times: number; first: string };
export const tallyOf = (name: string): Tally => ({ name, times: 0, first: "" });
export const fail = (tally: Tally, what: string): void => {
  if (tally.times++ === 0) tally.first = what;
};
export const checkTally = ({ name, times, first }: Tally): void => check(times === 0 ? name : `${name}: ${times} times wrong, first ${first}`, times === 0);

/** Checks that a run reached each of these outcomes at least ten times. A run that misses one proves little. */
export const checkReached = (name: string, reached: { [outcome: string]: number }): void => {
  const missed = Object.keys(reached).filter((outcome) => reached[outcome] < 10);
  check(missed.length === 0 ? name : `${name}, except: ${missed.join(", ")}`, missed.length === 0);
};

// ── the mutations ─────────────────────────────────────────────────────────────

/** Returns a mutated copy of the bytes. `other` is the data of another test case. */
type Mutation = (bytes: Uint8Array, draw: Draw, other: Uint8Array) => Uint8Array;

/** A copy of the bytes in which `count` of them, from `at` on, are replaced by others. */
const replaced = (bytes: Uint8Array, at: number, count: number, by: Iterable<number>): Uint8Array =>
  Uint8Array.from([...bytes.subarray(0, at), ...by, ...bytes.subarray(at + count)]);

/** CBOR: changes the number in the head of one item, which is a length, a count, an index, a sync or a code. The head
 * gets any of its forms: the first byte alone, which can then state an indefinite length or a reserved form, or a
 * number in 1, 2, 4 or 8 more bytes. The search for heads steps over the characters of a text string, but not over the
 * content of a byte string, because entries and payloads are wrapped in one. */
const changeHead: Mutation = (bytes, draw) => {
  const heads: { at: number; size: number; number: number }[] = [];
  for (let at = 0; at < bytes.length; ) {
    const info = bytes[at] & 31;
    const size = info < 24 ? 0 : 1 << (info & 3);
    const number = info < 24 ? info : bytes.subarray(at + 1, at + 1 + size).reduce((sum, byte) => sum * 256 + byte, 0);
    heads.push({ at, size, number });
    at += 1 + size + (bytes[at] >> 5 === 3 ? number : 0);
  }
  const { at, size, number } = heads[draw(heads.length)];
  const other = [number, number + 1, Math.max(0, number - 1), 0, draw(32), 256 + draw(256), 4294967295, 2 ** 53][draw(8)];
  const form = Math.max(0, draw(7) - 2); // 0 for the first byte alone, in three of seven heads
  const more = form === 0 ? 0 : 2 ** (form - 1);
  const tail = Array.from({ length: more }, (_, place) => Math.floor(other / 256 ** (more - 1 - place)) % 256);
  return replaced(bytes, at, 1 + size, [(bytes[at] & 0xe0) | (form === 0 ? other & 31 : 23 + form), ...tail]);
};

/** JSON text has no lengths. In their place, this changes the value of one key, unless the value is an object or a list
 * with content. */
const changeValue: Mutation = (bytes, draw) => {
  const text = decoder.decode(bytes);
  const values = [...text.matchAll(/(?<=":)(?:"(?:[^"\\]|\\.)*"|-?\d+|null|true|false|\[\]|\{\})/g)];
  if (values.length === 0) return bytes;
  const { 0: value, index } = values[draw(values.length)];
  const others = [`${Number(value) + 1}`, `${Number(value) - 1}`, "0", "-0", "-1", "1.5", "4294967295", "4294967296", "1e400", "null", '""', '"@enter"', "[]", "{}", "[[1]]"];
  return encoder.encode(text.slice(0, index) + others[draw(others.length)] + text.slice(index + value.length));
};

const mutations: { [kind: string]: Mutation } = {
  "flipped bits": (bytes, draw) => {
    const at = draw(bytes.length);
    return replaced(bytes, at, 1, [bytes[at] ^ (1 << draw(8))]);
  },
  "cut input": (bytes, draw) => bytes.slice(0, draw(bytes.length)),
  // One to four random bytes, or a piece of another case.
  "inserted bytes": (bytes, draw, other) => {
    const from = draw(other.length);
    const by = draw(2) === 0 ? Array.from({ length: 1 + draw(4) }, () => draw(256)) : other.subarray(from, from + 1 + draw(16));
    return replaced(bytes, draw(bytes.length + 1), 0, by);
  },
  // Two whole cases, or the beginning of one and the end of the other.
  "two cases joined": (bytes, draw, other) =>
    draw(2) === 0 ? replaced(bytes, bytes.length, 0, other) : replaced(bytes, draw(bytes.length + 1), bytes.length, other.subarray(draw(other.length))),
};

/** The kinds of mutation. "changed lengths" is the packager's own, `changeHead` or `changeValue`. It and "flipped bits"
 * are in the list several times, because more of their results are still frames. */
export const kinds = [
  "changed lengths", "flipped bits", "changed lengths", "cut input", "flipped bits", "changed lengths", "inserted bytes", "flipped bits", "changed lengths", "two cases joined",
];

// ── the test cases ────────────────────────────────────────────────────────────

/** A packager with the paradigm's test cases for it. */
export type Format = {
  name: string;
  packager: Packager;
  /** The cases as bytes: the valid frames and the invalid ones for JSON, and the valid frames, the frames of another
   * version and the byte strings that are dropped for `cbor`. The first frames of a connection are in the list several
   * times, because most mutations turn one into a frame that begins no connection. */
  cases: Uint8Array[];
  /** Turns bytes into data for the packager. */
  dataOf(bytes: Uint8Array): unknown;
  changeLength: Mutation;
};

/** The bytes of a packager's data: for `json`, the UTF-8 bytes of the text. */
export const bytesIn = (data: unknown): Uint8Array => (data instanceof Uint8Array ? data : encoder.encode(String(data)));

type Case = { frame?: { sync?: number }; bytes?: string };
const paradigm = process.env.PARADIGM ?? decodeURIComponent(new URL("../../../../portals-paradigm", import.meta.url).pathname);
const read = (): { valid: Case[]; invalid: Case[]; another: Case[]; dropped: Case[] } => {
  try {
    return JSON.parse(process.getBuiltinModule("node:fs").readFileSync(`${paradigm}/examples.json`, "utf8")).frames;
  } catch {
    check(`the paradigm's test cases are in ${paradigm}: clone portals-paradigm next to this repository, or set PARADIGM to its folder`, false);
    return finish();
  }
};
const { valid, invalid, another, dropped } = read();
const weighed = [...valid, ...Array.from({ length: 10 }, () => valid.filter(({ frame }) => frame?.sync === 0)).flat()];
const texts = [...weighed, ...invalid].map(({ frame }) => encoder.encode(JSON.stringify(frame)));
const binaries = [...weighed, ...another, ...dropped].map(({ bytes = "" }) => bytesOf(bytes));

export const formats: Format[] = [
  { name: "json", packager: json, cases: texts, dataOf: (bytes) => decoder.decode(bytes), changeLength: changeValue },
  { name: "jsonBytes", packager: jsonBytes, cases: texts, dataOf: (bytes) => bytes, changeLength: changeValue },
  { name: "cbor", packager: cbor, cases: binaries, dataOf: (bytes) => bytes, changeLength: changeHead },
];

/** Mutates the bytes of a test case, or of any other frame. The first mutation is of the given kind. In half of the
 * draws, one or two more follow, of any kind. */
export const mutate = (bytes: Uint8Array, kind: string, { cases, changeLength }: Format, draw: Draw): Uint8Array => {
  let mutated = bytes;
  for (const one of [kind, kinds[draw(kinds.length)], kinds[draw(kinds.length)]].slice(0, Math.max(1, draw(4))))
    if (mutated.length > 0) mutated = (mutations[one] ?? changeLength)(mutated, draw, cases[draw(cases.length)]);
  return mutated;
};
