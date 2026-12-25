// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The frame readers with data that is almost a frame: the paradigm's test cases with flipped bits, cut, with changed
// lengths, with inserted bytes, and joined. The mutations come from a seed, so every run is the same.
//
// For each input, the test compares two results with what the paradigm defines:
//
//   - what the packager's `unpack` returns. For `cbor`, the expected value comes from a second reader in this file. It
//     follows the paradigm's section "The frame as text and as bytes" and, for parts that cannot be read, the forms
//     that the README lists. For `json` and `jsonBytes`, it is the value of the JSON text, or `undefined` if there is
//     none. A payload that is nested too deep is unreadable, as with `cbor`.
//   - what a core does: the frames that it sends, the actions and callbacks that it calls, and the connections that it
//     has afterwards. The expected result follows the paradigm's list "When a frame arrives". Each input arrives three
//     times: at a core that does not know the connection, at one where it has begun, and at one where it has opened.
//
//   node tests/mutated.ts
//   FUZZ_TIMES=100 node tests/mutated.ts
//   FRAMES_OUT=frames.jsonl node tests/mutated.ts
//
// FUZZ_TIMES multiplies the number of inputs. With FRAMES_OUT, every frame that a core sent is appended to the file,
// one per line, as JSON text.

import { createCore, UNREADABLE, type Caller, type Core, type Entry, type Frame, type Packager, type PortalError } from "../src/index.ts";
import { finish, group } from "./support/harness.ts";
import { bytesIn, bytesOf, checkReached, checkTally, fail, formats, hexOf, keepFrame, kinds, mutate, same, seeded, shown, tallyOf, times, turn, type Draw } from "./support/mutate.ts";

declare const Buffer: { from(bytes: Uint8Array): Uint8Array };

type Plain = { [key: string]: unknown };

const CODES = ["denied", "unknown", "failed", "gone", "timeout"];
const isPlain = (value: unknown): value is Plain => typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === "string" && value.length <= 36 && /^[\x21-\x7e]+$/.test(value);
const isNumber = (value: unknown, low: number): value is number => Number.isInteger(value) && Number(value) >= low && Number(value) < 2 ** 32;

// ── a second reader of the bytes ──────────────────────────────────────────────

const UINT = 0, NEGATIVE = 1, BYTES = 2, TEXT = 3, LIST = 4, MAP = 5, SIMPLE = 7;
/** How many arrays and maps a payload can have inside each other with the default limits. */
const LEVELS = 64;

/** An item outside a payload: its major type, the number in its head, the content of a string, and where it ends. */
type Item = { major: number; number: number; content: Uint8Array; end: number };

/** Reads the item at `at`. Returns `undefined` if the bytes end inside it, or if its number is not in 1, 2, 3 or 5
 * bytes. */
const itemAt = (bytes: Uint8Array, at: number): Item | undefined => {
  const info = bytes[at] & 31;
  const start = at + (info < 24 ? 1 : [2, 3, 5][info - 24]);
  if (!(start <= bytes.length)) return undefined;
  const number = info < 24 ? info : parseInt(hexOf(bytes.subarray(at + 1, start)), 16);
  const major = bytes[at] >> 5;
  const end = major === BYTES || major === TEXT ? start + number : start;
  return end <= bytes.length ? { major, number, content: bytes.subarray(start, end), end } : undefined;
};

/** Reads the first items of a list, which must have these major types. An item that the list does not have is
 * `undefined`. An item that cannot be read is `null`, and so are all the items after it. */
const itemsOf = (bytes: Uint8Array, ...majors: number[]): (Item | null | undefined)[] => {
  const list = itemAt(bytes, 0);
  let at = list?.major === LIST ? list.end : NaN;
  return majors.map((major, place) => {
    if (list?.major === LIST && place >= list.number) return undefined;
    const item = itemAt(bytes, at);
    at = item?.major === major ? item.end : NaN;
    return item?.major === major ? item : null;
  });
};

const textIn = (content: Uint8Array): string => new TextDecoder("utf-8", { ignoreBOM: true }).decode(content);

/** Reads the value of a payload at `at`, inside `level` arrays and maps. Throws if it is not plain data. */
const valueAt = (bytes: Uint8Array, at: number, level = 0): { value: unknown; end: number } => {
  const major = bytes[at] >> 5, info = bytes[at] & 31;
  let end = at + 1 + (info < 24 ? 0 : [1, 2, 4, 8][info - 24]);
  if (!(end <= bytes.length)) throw new Error("no value");
  const number = info < 24 ? info : bytes.subarray(at + 1, end).reduce((sum, byte) => sum * 256 + byte, 0);
  if (major === UINT) return { value: number, end };
  if (major === NEGATIVE) return { value: -1 - number, end };
  if (major === BYTES || major === TEXT) {
    const content = Uint8Array.from(bytes.subarray(end, end + number));
    if (content.length < number) throw new Error("no value");
    return { value: major === BYTES ? content : textIn(content), end: end + number };
  }
  if (major === LIST || major === MAP) {
    if (level === LEVELS) throw new Error("no value");
    const values: unknown[] = [];
    while (values.length < (major === LIST ? number : 2 * number)) {
      const item = valueAt(bytes, end, level + 1);
      if (major === MAP && values.length % 2 === 0 && typeof item.value !== "string") throw new Error("no value");
      values.push(item.value);
      end = item.end;
    }
    if (major === LIST) return { value: values, end };
    return { value: Object.fromEntries(Array.from({ length: number }, (_, pair) => [values[2 * pair], values[2 * pair + 1]])), end };
  }
  if (major !== SIMPLE || info < 20 || info === 23 || info === 24) throw new Error("no value");
  if (info <= 22) return { value: [false, true, null][info - 20], end };
  const float = new DataView(Uint8Array.from(bytes.subarray(at + 1, end)).buffer);
  if (info > 25) return { value: info === 26 ? float.getFloat32(0) : float.getFloat64(0), end };
  // A 16-bit float: a sign bit, 5 bits of exponent and 10 bits of fraction.
  const exponent = (number >> 10) & 31, fraction = number & 1023;
  const size = exponent === 31 ? (fraction ? NaN : Infinity) : exponent === 0 ? fraction / 2 ** 24 : (1 + fraction / 1024) * 2 ** (exponent - 15);
  return { value: number >> 15 ? -size : size, end };
};

/** The payload that an item wraps: `{ payload }`, `{}` if there is none, or `{ error: null }` if the item is not a byte
 * string. */
const payloadIn = (item: Item | null | undefined): Plain => {
  if (item === null) return { error: null };
  if (item === undefined || item.content.length === 0) return {};
  try {
    const { value, end } = valueAt(item.content, 0);
    return { payload: end === item.content.length ? value : UNREADABLE };
  } catch {
    return { payload: UNREADABLE };
  }
};

/** Reads [index, name, payload?] or [index, reply, code, body?]. */
const entryIn = (bytes: Uint8Array): unknown => {
  const [index, name, payload] = itemsOf(bytes, UINT, TEXT, BYTES);
  if (!index) return null;
  if (name) {
    const carried = payloadIn(payload);
    return "error" in carried ? { index: index.number, error: null } : { index: index.number, call: textIn(name.content), ...carried };
  }
  const [, reply, code] = itemsOf(bytes, UINT, UINT, UINT);
  if (!reply) return { index: index.number, error: null };
  const replied = { index: index.number, reply: reply.number };
  if (code?.number === 0) return { ...replied, ...payloadIn(itemsOf(bytes, UINT, UINT, UINT, BYTES)[3]) };
  const [, , , message] = itemsOf(bytes, UINT, UINT, UINT, TEXT);
  if (!code || message === null) return { ...replied, error: null };
  return { ...replied, error: { code: CODES[code.number - 1] ?? code.number, ...(message && { message: textIn(message.content) }) } };
};

/** Reads [0, from, to, sync, [entry, ...]] or [3, from, to, code, message?]. A list that starts with another number is a
 * frame of another version: the number and the two ids are read, and nothing else. */
const frameIn = (bytes: Uint8Array): unknown => {
  const [kind, from, to] = itemsOf(bytes, UINT, TEXT, TEXT);
  if (!kind || !from || !to) return undefined;
  const ids = { from: textIn(from.content), to: textIn(to.content) };
  if (kind.number !== 0 && kind.number !== 3) return { ...ids, v: kind.number };
  const [, , , fourth, fifth] = itemsOf(bytes, UINT, TEXT, TEXT, UINT, kind.number === 3 ? TEXT : LIST);
  if (kind.number === 3) {
    const code = fourth && (CODES[fourth.number - 1] ?? fourth.number);
    return { ...ids, error: { ...(fourth !== undefined && { code }), ...(fifth !== undefined && { message: fifth && textIn(fifth.content) }) } };
  }
  if (!fifth) return { ...ids, sync: fourth?.number ?? null, queue: null };
  const queue: unknown[] = [];
  for (let at = fifth.end; queue.length < fifth.number && at < bytes.length; ) {
    const entry = itemAt(bytes, at);
    queue.push(entry?.major === BYTES ? entryIn(entry.content) : null);
    at = entry?.major === BYTES ? entry.end : NaN;
  }
  return { ...ids, sync: fourth?.number ?? null, queue };
};

/** How many arrays and maps are inside each other in a value. */
const levelsIn = (value: unknown): number => {
  let most = 0;
  const left: [unknown, number][] = [[value, 1]];
  for (let one = left.pop(); one; one = left.pop()) {
    const [inner, level] = one;
    if (typeof inner !== "object" || inner === null) continue;
    most = Math.max(most, level);
    for (const next of Object.values(inner)) left.push([next, level + 1]);
  }
  return most;
};

/** What `unpack` must return for this data. */
const expected = (name: string, data: unknown): unknown => {
  if (name === "cbor") return frameIn(data as Uint8Array);
  let frame: unknown;
  try {
    frame = JSON.parse(data instanceof Uint8Array ? new TextDecoder("utf-8", { fatal: true }).decode(data) : String(data));
  } catch {
    return undefined;
  }
  if (!isPlain(frame) || !Array.isArray(frame.queue)) return frame;
  return { ...frame, queue: frame.queue.map((entry) => (isPlain(entry) && levelsIn(entry.payload) > LEVELS ? { ...entry, payload: UNREADABLE } : entry)) };
};

// ── what a core must do with a frame ──────────────────────────────────────────

/** What a core has of a connection, as far as the rules name it. `who` is the sender that it remembers, or null. */
type Kept = { host: boolean; who: string | null; opened: boolean; first: number; next: number; sync: number; queue: Plain[]; partial: boolean };
/** The connections of a core, each under this side's id, a space and the other side's id. */
type Connections = { [ids: string]: Kept };
type Reaction = { sent: Plain[]; called: unknown[]; connections: Connections };

/** How a frame arrives: who sent it, whether its link is shared, whether the core can send over the link only in response
 * to a frame, and whether the core admits visitors. */
type Arrival = { who: string; shared: boolean; onlyResponds: boolean; admits: boolean };

/** The names that the core exposes, and the actions under each of them. It allows every call except `echo`. */
const NAMES = ["sensor", "~"];
const ACTIONS = ["read", "echo", "a", "b", "name"];
/** The core's `random` returns 40960, so a connection that it begins counts from this index, as in the test cases. */
const FIRST = 40961;

const codeOf = (error: unknown): unknown => (isPlain(error) && CODES.some((code) => code === error.code) ? error.code : "failed");

/** Whether an entry can be read in full (rules 9 and 15). */
const isReadable = ({ call, reply, payload, error }: Plain): boolean => {
  if (call !== undefined) return typeof call === "string" && call !== "" && reply === undefined && error === undefined;
  if (!isNumber(reply, 1) || error === undefined) return isNumber(reply, 1);
  return payload === undefined && isPlain(error) && (error.message === undefined || typeof error.message === "string");
};

/** What the reply to a call carries, in the order of the paradigm's "When a call is accepted". No action returns a
 * value, and none is called with a payload that cannot be read. */
const resultOf = (host: boolean, id: string, { call, payload }: Plain, admits: boolean): Plain => {
  if (host && (call === "echo" || (call === "@enter" && !admits))) return { error: { code: "denied" } };
  if (call === "@enter") return { error: { code: "failed" } };
  if (call === "@describe") return { payload: { ...(host && { id }), actions: Object.fromEntries(ACTIONS.map((name) => [name, {}])) } };
  if (!ACTIONS.some((name) => name === call)) return { error: { code: "unknown" } };
  return payload === UNREADABLE ? { error: { code: "failed" } } : {};
};

/** What a core must do when this frame arrives, in the order of the paradigm's "When a frame arrives". */
const required = (frame: unknown, before: Connections, { who, shared, onlyResponds, admits }: Arrival): Reaction => {
  const nothing: Reaction = { sent: [], called: [], connections: before };
  if (!isPlain(frame)) return nothing; // rule 13
  const { from, to, sync, queue, error } = frame;
  const isAnother = "v" in frame; // rule 20
  if (!isId(from) || !isId(to) || (!isAnother && (queue === undefined) === (error === undefined))) return nothing; // rule 13
  const ids = `${to} ${from}`;
  const { [ids]: known, ...others } = before;
  const ended = (code: unknown): Plain => ({ from: to, to: from, error: { code } });
  if (known && (known.host || known.opened) && who !== known.who) return nothing; // rule 19
  if (isAnother) return { sent: known || NAMES.includes(to) ? [ended("failed")] : [], called: known?.opened ? ["closed with failed"] : [], connections: others }; // rule 20
  if (error !== undefined) return known ? { sent: [], called: known.opened ? [`closed with ${codeOf(error)}`] : [], connections: others } : nothing; // rule 10

  if (!known) {
    const head = Array.isArray(queue) ? queue[0] : undefined;
    const isFirst = NAMES.includes(to) && sync === 0 && isPlain(head) && head.index === 1 && head.call === "@enter"; // rule 3
    if (!isFirst) return NAMES.includes(to) || !shared ? { ...nothing, sent: [ended("gone")] } : nothing; // rule 11
    if (!admits) return { ...nothing, sent: [ended("denied")] }; // rule 3
    const reply = [{ index: FIRST, reply: 1 }];
    const begun = { host: true, who, opened: false, first: FIRST, next: FIRST + 1, sync: 1, queue: reply, partial: false };
    return { sent: [{ from: to, to: from, sync: 1, queue: reply }], called: [], connections: { ...before, [ids]: begun } };
  }

  const { host, first } = known;
  let { who: remembered, opened, next, sync: accepted, queue: own, partial } = known;
  const called: unknown[] = [];
  const over = (code: unknown): Reaction => ({ sent: [ended(code)], called: opened ? [...called, `closed with ${code}`] : called, connections: others });
  if (!isNumber(sync, 0) || !Array.isArray(queue)) return over("failed"); // rule 15
  if ((sync < first || sync >= next) && !(host && sync === 0)) return over("gone"); // rule 5
  if (host || opened) own = own.filter(({ index }) => Number(index) > sync); // rule 18
  const acknowledges = own.length < known.queue.length;
  if (host && sync !== 0 && !opened) {
    opened = true;
    called.push("opened");
  }
  for (const entry of sync === 0 ? [] : queue) { // rule 5: a host accepts nothing from a frame with sync 0
    if (!isPlain(entry) || !isNumber(entry.index, 1)) return over("failed"); // rule 15
    if (host || opened ? entry.index !== accepted + 1 : entry.reply !== 1 || entry.call !== undefined) continue; // rules 8 and 4
    if (!isReadable(entry)) return over("failed"); // rules 9 and 15
    accepted = entry.index;
    if (!host && !opened) {
      if (entry.error !== undefined) return over(codeOf(entry.error)); // rule 4
      opened = true;
      remembered = who; // rule 19
      own = own.slice(1);
    } else if (typeof entry.call === "string") {
      const result = resultOf(host, to, entry, admits);
      if (Object.keys(result).length === 0) called.push([entry.call, entry.payload]);
      if (next === 2 ** 32) return over("gone"); // rule 12
      own = [...own, { index: next++, reply: entry.index, ...result }]; // rule 17
    }
  }
  const state = { from: to, to: from, sync: accepted, queue: host || opened ? own : own.slice(0, 1) }; // rules 7 and 2
  const responds = [
    accepted > known.sync, // it accepted an entry
    queue.length > 0 && own.length === 0, // it accepted none, and no entry of its own waits
    sync === 0, // rule 5
    acknowledges && partial, // some of its entries did not fit in its last frame
    onlyResponds && own.length > 0,
  ].includes(true);
  if (responds) partial = false; // all entries of a connection in this test fit in one frame
  return { sent: responds ? [state] : [], called, connections: { ...others, [ids]: { host, who: remembered, opened, first, next, sync: accepted, queue: own, partial } } };
};

/** A connection that the frame could belong to, with "alice". In most inputs it fits the frame: the frame's `sync` is
 * the index of an entry of this side, and the frame's first entry is the next one. This side has up to two
 * unacknowledged entries. */
const connectionFor = (frame: unknown, opened: boolean, draw: Draw): Connections => {
  const { from, to, sync, queue }: Plain = isPlain(frame) && isId(frame.from) && isId(frame.to) ? frame : { from: "a1", to: "sensor" };
  const entry = Array.isArray(queue) ? queue[0] : undefined;
  const host = NAMES.includes(String(to));
  const first = host ? Math.min(2 ** 32 - 1, Math.max(1, (isNumber(sync, 1) ? sync : FIRST) + [0, 0, -1, 1][draw(4)])) : 1;
  if (!opened) return { [`${to} ${from}`]: { host, who: host ? "alice" : null, opened, first, next: first + 1, sync: host ? 1 : 0, queue: [host ? { index: first, reply: 1 } : { index: 1, call: "@enter" }], partial: false } };
  const next = Math.min(2 ** 32, host ? first + 1 + draw(4) : Math.max(2, (isNumber(sync, 1) ? sync : 1) + draw(4)));
  const accepted = isPlain(entry) && isNumber(entry.index, 2) && draw(8) > 0 ? entry.index - 1 : 1 + draw(3);
  const own = [next - 2, next - 1].slice(draw(3)).filter((index) => index >= first).map((index) => ({ index, call: "ping" }));
  return { [`${to} ${from}`]: { host, who: "alice", opened, first, next, sync: accepted, queue: own, partial: draw(2) === 0 } };
};

/** Creates a core whose ether is the test. Returns a function that passes data to the core while it has the given
 * connections, and returns what the core does. */
const coreOver = (packager: Packager) => {
  let admitting = true;
  const sent: Plain[] = [], called: unknown[] = [];
  const send = ({ data }: { data: unknown }): void => void sent.push(core["packager.unpack"](data) as Plain);
  const core: Core = createCore({ ether: { attach: () => {}, send }, packager, extend: { random: () => FIRST - 1 } });
  const actions = Object.fromEntries(ACTIONS.map((name) => [name, (payload: unknown) => void called.push([name, payload])]));
  const closed = ({ code }: PortalError): void => void called.push(`closed with ${code}`);
  const allow = (_: Caller, action: string): boolean => (action === "@enter" ? admitting : action !== "echo");
  for (const id of NAMES) core.expose({ id, actions, allow, onOpen: () => void called.push("opened"), onClose: (_, error) => closed(error) });

  /** A copy without the messages of errors, on which no receiver acts. */
  const bare = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value, (key, one) => (key === "message" ? undefined : one)));

  return async (data: unknown, before: Connections, { who, shared, onlyResponds, admits }: Arrival): Promise<Reaction & { thrown?: string }> => {
    const { connections } = core.state();
    admitting = admits;
    connections.clear();
    sent.length = called.length = 0;
    for (const [ids, { queue, ...kept }] of Object.entries(before)) {
      const [ownId, otherId] = ids.split(" ");
      const record = core.begin({ ownId, otherId, host: kept.host, link: 1, who: kept.who ?? undefined, actions, onClose: closed });
      connections.set(record.key, Object.assign(record, kept, { queue: [...queue] as Entry[] }));
    }
    let thrown: string | undefined;
    try {
      core["local.receive"]({ data, link: 1, who, shared, onlyResponds });
    } catch (error) {
      thrown = String(error);
    }
    await turn();
    sent.forEach(keepFrame);
    const after = [...connections.values()].map(({ ownId, otherId, host, who, opened, first, next, sync, queue, partial }) => [`${ownId} ${otherId}`, { host, who: who ?? null, opened, first, next, sync, queue, partial }]);
    return { sent: bare(sent), called: [...called], connections: bare(Object.fromEntries(after)), ...(thrown !== undefined && { thrown }) };
  };
};

// ── the inputs ────────────────────────────────────────────────────────────────

const INPUTS = 5000 * times;

/** What the reaction to a frame comes down to. The inputs must reach each of these. */
const OUTCOMES = [
  "nothing", "begun", "denied", "gone", "opened", "an action runs", "the state is sent", "ended by the other side", "ended with failed", "ended with gone",
  "failed for another version", "ended with failed for another version",
];
const outcomeOf = (frame: unknown, { sent: [response], called, connections }: Reaction, before: Connections): string => {
  const change = Object.keys(connections).length - Object.keys(before).length;
  if (isPlain(response?.error)) return `${change < 0 ? "ended with " : ""}${response.error.code}${isPlain(frame) && "v" in frame ? " for another version" : ""}`;
  if (change !== 0) return change > 0 ? "begun" : "ended by the other side";
  if (called.length > 0) return called.some(Array.isArray) ? "an action runs" : "opened";
  return response === undefined ? "nothing" : "the state is sent";
};

// Frames that the mutations seldom produce. They come first, each of them eight times, because the connection that a
// frame arrives in is drawn.
const toHost = { from: "a1", to: "sensor", sync: 40961 };
const FRAMES = [
  { ...toHost, sync: 0, queue: [] },
  { ...toHost, sync: 4294967295, queue: [{ index: 2, call: "read" }, { index: 3, call: "read" }] },
  { ...toHost, queue: ["read", "echo", "@enter", "@describe", "@other", "other"].map((call, place) => ({ index: 2 + place, call })) },
  { ...toHost, queue: [{ index: 2, call: "read", reply: 1 }] },
  { ...toHost, queue: [{ index: 2, reply: 1, payload: 1, error: { code: "failed" } }] },
  { from: "sensor", to: "a1", sync: 1, queue: [{ index: 40961, reply: 1, error: { code: "denied" } }] },
];

/** The hex of a byte string that wraps these bytes, with its length in 4 bytes. */
const wrapped = (hex: string): string => `5a${(hex.length / 2).toString(16).padStart(8, "0")}${hex}`;
/** The hex of arrays inside each other, with the number 0 in the last one. */
const nested = (levels: number): string => `${"81".repeat(levels)}00`;
const PAYLOADS = [
  "8ef93e00fa3fc00000fb3ff80000000000003903e71b00000001000000004301020362c3a9f5f4f6a1616101f98001f97c00f97e00", // a value of each kind
  "9f", // an array that does not state its length
  "d6", // a tag
  "a10102", // a map with a key that is a number
  nested(LEVELS),
  nested(LEVELS + 1),
  nested(100000),
];
const ENTRIES = [
  "80026472656164", // a list with no items, followed by the items of a call: 2, "read"
  "81026472656164", // a list with one item, 2, followed by "read"
  "8119a0020200", // a list with one item, 40962, followed by the other items of a reply
  "8219a0020200", // a list with two items, 40962 and 2, followed by the code of a reply
  ...PAYLOADS.map((payload) => `83026472656164${wrapped(payload)}`),
];
/** Frames whose payload has as many arrays inside each other as in `PAYLOADS`, as JSON text. */
const TEXTS = [LEVELS, LEVELS + 1, 100000].map((levels) => `{"from":"a1","to":"sensor","sync":40961,"queue":[{"index":2,"call":"read","payload":${"[".repeat(levels)}0${"]".repeat(levels)}}]}`);
/** Frames that only `cbor` can carry, in hex. */
const BINARIES = [
  "83006261316673656e736f720580", // a list with three items, followed by a sync and a queue
  ...ENTRIES.map((entry) => `85006261316673656e736f7219a00181${wrapped(entry)}`),
];

for (const format of formats) {
  const { name, packager, cases, dataOf } = format;
  await group(name, async () => {
    const draw = seeded(1);
    const { "packager.pack": pack, "packager.unpack": unpack } = createCore({ ether: { attach: () => {}, send: () => {} }, packager });
    const cores = [coreOver(packager), coreOver(packager), coreOver(packager)];
    const reading = tallyOf(`${name}: for ${INPUTS} mutated frames, unpack does not throw, and returns what the data holds, or undefined if it cannot be read`);
    const reacting = tallyOf(`${name}: with each of them, a core does not throw, begins a connection only for a first frame, and does only what the rules define`);
    const reached = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, 0]));
    const rare = [...FRAMES.map((frame) => bytesIn(pack(frame as Frame))), ...(name === "cbor" ? BINARIES.map(bytesOf) : TEXTS.map(bytesIn))];

    for (let input = 0; input < INPUTS; input++) {
      const kind = input < 8 * rare.length ? "by hand" : kinds[input % kinds.length];
      const bytes = kind === "by hand" ? rare[input % rare.length] : mutate(cases[draw(cases.length)], kind, format, draw);
      // A Node socket delivers bytes as a `Buffer`, a `Uint8Array` that is often a part of a larger buffer.
      const data = dataOf(draw(2) === 0 ? Buffer.from(bytes) : bytes);
      const what = `${kind}, ${shown(data).slice(0, 400)}`;
      const frame = expected(name, data);
      let read: unknown;
      try {
        read = unpack(data);
      } catch (thrown) {
        read = `thrown: ${thrown}`;
      }
      if (!same(read, frame)) fail(reading, `with ${what}: ${JSON.stringify(read)}, not ${JSON.stringify(frame)}`);

      const arrival = { who: draw(8) === 0 ? "eve" : "alice", shared: draw(2) === 0, onlyResponds: draw(2) === 0, admits: draw(2) === 0 };
      const before = [{}, connectionFor(frame, false, draw), connectionFor(frame, true, draw)];
      const done = await Promise.all(before.map((connections, place) => cores[place](data, connections, arrival)));
      before.forEach((connections, place) => {
        const due = required(frame, connections, arrival);
        if (!same(done[place], due)) fail(reacting, `with ${what}, ${JSON.stringify(arrival)}, to a core with ${JSON.stringify(connections)}: ${JSON.stringify(done[place])}, not ${JSON.stringify(due)}`);
        const outcome = outcomeOf(frame, due, connections);
        if (outcome in reached) reached[outcome]++;
      });
    }

    checkTally(reading);
    checkTally(reacting);
    checkReached(`${name}: they reach every outcome that the rules define`, reached);
  });
}

finish();
