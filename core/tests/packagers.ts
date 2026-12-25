// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The three packagers that come with the core, each reached through a core's `packager.pack` and `packager.unpack`:
// a frame that is packed and unpacked comes back, what `unpack` returns for data that is not a frame and what a core
// does with it, and what `cbor` returns for a frame of another version. Then two cores end to end over bytes, and
// payloads nested to the limit and beyond it, with the default `limits.depth` and with others. The deepest ones have
// 100,000 levels, more than the engine's stack holds, and are written directly as text and bytes. Two groups use a
// custom packager: one that `depth` does not bind, and one that reports frames of another version. tests/cbor.ts tests
// `cbor` against the bytes of the portals library in C.
//
//   FRAMES_OUT=frames.jsonl node tests/packagers.ts
//
// also appends every frame that a core sent to the file, one per line, as JSON text.

import { cbor, createCore, json, jsonBytes, UNREADABLE, type Actions, type Caller, type Core, type Entry, type Ether, type Extension, type Limits, type Packager, type Side } from "../src/index.ts";
import { createLocalEther } from "../../ether/src/index.ts";
import { check, codeOf, counting, finish, group, keep, tick, watch } from "./support/harness.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);

const VISITOR = "3a1aa6e23fe54021";
const frame = {
  from: VISITOR,
  to: "sensor",
  sync: 40961,
  queue: [
    { index: 2, call: "rename", payload: { name: "grüße ☃", deep: [1, null, { on: true }] } },
    { index: 3, reply: 40960, payload: null },
    { index: 4, reply: 40961, error: { code: "failed" as const, message: "no" } },
    { index: 5, reply: 40962 },
  ],
};
const ended = { from: "sensor", to: VISITOR, error: { code: "gone" as const, message: "left" } };
const beginning = { from: VISITOR, to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }] };
/** What the sensor replies to `beginning`, as JSON text. */
const letIn = JSON.stringify({ from: "sensor", to: VISITOR, sync: 1, queue: [{ index: 40961, reply: 1 }] });

/** A core with one packager, whose ether is the test: what it sends waits in `sent`, as JSON text. It is the host
 * "sensor", which counts from 40961. */
const sensorOver = <Data>(packager: Packager<Data>, text: (data: Data, core: Core) => string) => {
  const sent: string[] = [];
  const ether: Ether<Data> = { attach: () => {}, send: ({ data }, core) => void sent.push(keep(text(data, core))) };
  const core = createCore({ ether, packager, extend: { random: () => 40960 } });
  core.expose({ id: "sensor", actions: {}, allow: () => true });
  return { core, sent };
};

/** Each packager that writes JSON, how JSON text becomes its data, and data of its kind that holds no JSON at all. */
const kinds: { name: string; core: Core; sent: string[]; data: (text: string) => unknown; broken: unknown[] }[] = [
  { name: "json", ...sensorOver(json, (text) => text), data: (text) => text, broken: [] },
  { name: "jsonBytes", ...sensorOver(jsonBytes, (bytes) => decoder.decode(bytes)), data: (text) => encoder.encode(text), broken: [new Uint8Array([0x7b, 0xff, 0x7d])] },
];
/** `cbor`, whose frames are recorded as the JSON text of what it unpacks. */
const binary = { name: "cbor", ...sensorOver(cbor, (bytes, core) => JSON.stringify(core["packager.unpack"](bytes))) };

for (const { name, core } of [...kinds, binary]) {
  await group(name, () => {
    check(
      `${name}: a frame that is packed and unpacked comes back as it was`,
      same(core["packager.unpack"](core["packager.pack"](frame)), frame) && same(core["packager.unpack"](core["packager.pack"](ended)), ended),
    );
    const loose = { from: "a", to: "b", sync: 0, queue: [{ index: 1, call: "read", payload: undefined }, { index: 2, call: "read", payload: null }] };
    const [without, withNull] = (core["packager.unpack"](core["packager.pack"](loose)) as { queue: { payload?: unknown }[] }).queue;
    check(
      `${name}: a payload of undefined is no payload, and null is a value of its own`,
      !Object.hasOwn(without, "payload") && Object.hasOwn(withNull, "payload") && withNull.payload === null,
    );
  });
}

for (const { name, core, sent, data, broken } of kinds) {
  await group(name, async () => {
    const notJson = [...[JSON.stringify(frame).slice(0, -1), "", "not json"].map(data), ...broken];
    check(
      `${name}: unpack gives undefined for data that is no plain data at all: ${broken.length > 0 ? "bytes that are not UTF-8, and " : ""}text that is not JSON`,
      notJson.length >= 3 && notJson.every((one) => core["packager.unpack"](one) === undefined),
    );
    check(
      `${name}: unpack gives plain data that is no frame as it is: null, a list, a number, a text`,
      core["packager.unpack"](data("null")) === null && same(core["packager.unpack"](data("[1,2]")), [1, 2]) && core["packager.unpack"](data("7")) === 7 && core["packager.unpack"](data('"text"')) === "text",
    );

    // What a core does with each of them, and with objects that are not frames.
    const noFrame = ["null", JSON.stringify([beginning]), "7", '"text"', "{}", JSON.stringify({ ...beginning, from: 7 }), '{"from":"a","to":"sensor","__proto__":{"sync":0,"queue":[{"index":1,"call":"@enter"}]}}'];
    for (const one of [...notJson, ...noFrame.map(data)]) core["local.receive"]({ data: one });
    await tick();
    const dropped = sent.length === 0 && core.state().connections.size === 0;
    core["local.receive"]({ data: data(JSON.stringify(beginning)) });
    await tick();
    check(
      `${name}: a core drops data that is not JSON and plain data that is no frame, and a frame that comes after them is taken`,
      dropped && same(sent.splice(0), [letIn]),
    );
  });
}

await group("cbor", async () => {
  const { core, sent } = binary;
  const begins = core["packager.pack"](beginning) as Uint8Array;
  /** The bytes of `beginning`, with the byte at `at` replaced by `byte`. */
  const patched = (at: number, byte: number): Uint8Array => begins.map((was, place) => (place === at ? byte : was));
  const noFrame: unknown[] = [
    new Uint8Array(),
    ...[[0xf6], [0x00], [0xa0], [0x61, 0x61]].map((bytes) => new Uint8Array(bytes)), // null, a number, a map, a string
    patched(1, 0x20), // a first item of -1
    patched(1, 0xf6), // a first item of null
    patched(0, 0x82), // an array of two items
    patched(0, 0x9f), // an indefinite-length array
    patched(2, 0x50), // a `from` that is bytes, not a string
    new Uint8Array([0x85, 0x1b, 0, 0, 0, 0, 0, 0, 0, 0, ...begins.subarray(2)]), // a first item of 9 bytes
    begins.subarray(0, 19), // cut short before its `to`
    new Uint8Array([0x82, 0x04, 0x61, 0x61]), // [4, "a"]: another version, with no `to`
    "not bytes",
  ];
  check(
    "cbor: unpack returns undefined for bytes that are not a frame: no bytes, an item that is not a list, a list that does not start with an unsigned integer, has fewer than three items or does not state its length, a `from` or a `to` that is not text, and data that is not bytes",
    noFrame.every((one) => core["packager.unpack"](one) === undefined),
  );
  // Each of these frames is unpacked as it is, and cut after its `to`, although its list states five items.
  const another = [1, 2, 7].flatMap((first) => [patched(1, first), patched(1, first).subarray(0, 26)].map((bytes) => same(core["packager.unpack"](bytes), { from: VISITOR, to: "sensor", v: first })));
  check("cbor: for a list that starts with a number other than 0 and 3, which is a frame of another version, unpack returns the two ids, and that number as v, and reads nothing after the ids", another.every(Boolean));

  // What a core does with each of them, and with frames whose ids are not valid ids.
  const noIds = [core["packager.pack"]({ ...beginning, from: "" }), core["packager.pack"]({ ...beginning, from: "x".repeat(37) })];
  for (const one of [...noFrame, ...noIds]) core["local.receive"]({ data: one });
  await tick();
  const dropped = sent.length === 0 && core.state().connections.size === 0;
  core["local.receive"]({ data: begins });
  await tick();
  check("cbor: a core drops bytes that are no frame and frames whose ids are not ids, and a frame that comes after them is taken", dropped && same(sent.splice(0), [letIn]));
});

await group("end to end", async () => {
  const [text, bytes] = kinds.map(({ core }) => core["packager.pack"](frame));
  check(
    "jsonBytes gives the UTF-8 bytes of json's text",
    text === JSON.stringify(frame) && bytes instanceof Uint8Array && decoder.decode(bytes) === text && same([...bytes], [...encoder.encode(JSON.stringify(frame))]),
  );

  for (const [name, packager] of [["jsonBytes", jsonBytes], ["cbor", cbor]] as const) {
    const ether = createLocalEther();
    const home = createCore({ ether, packager, extend: { random: counting() } });
    const away = createCore({ ether: ether.peer(), packager, extend: { random: counting(1000) } });
    home.expose({ id: "sensor", actions: { echo: (payload) => payload }, allow: () => true });
    const sensor = await away.open("sensor");
    const said = await sensor.call("echo", { name: "grüße ☃" });
    sensor.close();
    await tick();
    check(
      `two cores talk end to end over ${name}, and every frame between them is bytes`,
      said.name === "grüße ☃" && ether.sent.length >= 5 && ether.sent.every((data) => data instanceof Uint8Array),
    );
    for (const data of ether.sent) keep(JSON.stringify(home["packager.unpack"](data)));
  }
});

/** This value in so many arrays and maps inside each other, by turns. */
const nested = (levels: number, inside: unknown = 0): unknown => Array.from({ length: levels }).reduce((inner: unknown, _, level) => (level % 2 === 0 ? [inner] : { inner }), inside);

/** Payloads around a limit of so many levels, and whether a packager can read them. An empty array or map is a level
 * too. */
const around = (depth: number): [payload: unknown, readable: boolean][] => [
  [nested(depth), true], [nested(depth - 1, []), true], [nested(depth - 1, {}), true], [[nested(depth - 1), 1, nested(depth - 1)], true], [{ one: "[".repeat(100), other: nested(depth - 1) }, true],
  [nested(depth + 1), false], [nested(depth, []), false], [nested(depth, {}), false], [[1, nested(depth - 1), nested(depth)], false], [{ one: {}, other: nested(depth) }, false], [nested(1000), false],
];

const packagers = [["json", json], ["jsonBytes", jsonBytes], ["cbor", cbor]] as [string, Packager][];
/** Each packager with the default limit, and with a low one, a high one and the largest one that a core accepts. */
const nestings = packagers.flatMap(([name, packager]) =>
  [undefined, 4, 256, 512].map((depth) => ({ name: depth ? `${name}, depth ${depth}` : name, packager, depth: depth ?? 64, limits: depth ? { depth } : undefined })),
);

for (const { name, packager, depth, limits } of nestings) {
  await group(`${name}, nested payloads`, async () => {
    const ether = createLocalEther();
    const home = createCore({ ether, packager, extend: { random: counting() }, limits });
    const away = createCore({ ether: ether.peer(), packager, extend: { random: counting(1000) }, limits });
    let ran = 0;
    home.expose({ id: "sensor", actions: { echo: (payload) => (ran++, payload), nest: (levels: number) => nested(levels) }, allow: () => true });
    const sensor = await away.open("sensor");
    check(
      `${name}: a payload with ${depth} levels of arrays and maps inside each other arrives, and a call with ${depth + 1} rejects with a TypeError`,
      same(await sensor.call("echo", nested(depth)), nested(depth)) && (await codeOf(sensor.call("echo", nested(depth + 1)))) === "TypeError" && ran === 1,
    );
    check(
      `${name}: a result with ${depth} levels arrives, and a call with a result of ${depth + 1} is replied to with failed`,
      same(await sensor.call("nest", depth), nested(depth)) && (await codeOf(sensor.call("nest", depth + 1))) === "failed",
    );

    // `pack` writes any payload, and `unpack` has the limit.
    const { "packager.pack": pack, "packager.unpack": unpack } = home;
    const ids = { from: VISITOR, to: "sensor", sync: 5 };
    const wrong = around(depth).filter(([payload, readable]) => {
      const queue = [{ index: 2, call: "echo", payload }, { index: 3, reply: 9, payload }, { index: 4, call: "echo", payload: 1 }];
      const read = unpack(pack({ ...ids, queue })) as { queue: { payload?: unknown }[] };
      if (readable) return !same(read, { ...ids, queue });
      // The text of `same` has no symbols.
      const [call, reply] = read.queue;
      return call.payload !== UNREADABLE || reply.payload !== UNREADABLE || !same(read, { ...ids, queue: [{ index: 2, call: "echo" }, { index: 3, reply: 9 }, queue[2]] });
    });
    check(`${name}: unpack returns UNREADABLE as a payload with more levels, and the rest of its entry and the other entries as they are`, wrong.length === 0);
    for (const data of ether.sent) keep(JSON.stringify(unpack(data)));
  });

  await group(`${name}, a payload that cannot be read`, async () => {
    // The test is the other side of each connection: it packs payloads with one level too many, which a core does not
    // send.
    const deep = nested(depth + 1);
    const sent: unknown[] = [];
    let ran = 0;
    const closed: string[] = [];
    const core = createCore({ ether: { attach: () => {}, send: ({ data }) => void sent.push(data) }, packager, extend: { random: () => 99 }, limits });
    const { "packager.pack": pack, "packager.unpack": unpack } = core;
    /** Passes the core a frame with these entries, and returns the entries of the frames that it sends in return. */
    const pass = async (from: string, to: string, sync: number, ...queue: Entry[]): Promise<Entry[]> => {
      sent.length = 0;
      core["local.receive"]({ data: pack({ from, to, sync, queue }) });
      await tick();
      const frames = sent.map((data) => unpack(data) as { queue: Entry[] });
      for (const frame of frames) keep(JSON.stringify(frame));
      return frames.flatMap(({ queue }) => queue);
    };

    core.expose({
      id: "sensor",
      actions: { echo: (payload) => (ran++, payload) },
      allow: (_caller, action) => action !== "secret",
      onClose: (_caller, error) => void closed.push(error.message),
    });
    const accepted = await pass("alice", "sensor", 0, { index: 1, call: "@enter", payload: deep });
    const early = await pass("alice", "sensor", 100, { index: 3, call: "echo", payload: deep });
    const calls = ["echo", "secret", "@enter", "@describe", "nothing"].map((call, place): Entry => ({ index: 2 + place, call, payload: deep }));
    const replies = await pass("alice", "sensor", 100, ...calls, { index: 7, call: "echo", payload: nested(depth) });
    const outcome = (entry: Entry): unknown => ("error" in entry ? `${entry.error.code}: ${entry.error.message}` : "payload" in entry ? entry.payload : undefined);
    check(
      `${name}: a call whose payload has ${depth + 1} levels is replied to with failed, and its action does not run; the connection stays open, and a call with ${depth} levels runs`,
      early.length === 0 && outcome(replies[0]) === "failed: the payload cannot be read" && same(outcome(replies[5]), nested(depth)) && ran === 1 && closed.length === 0,
    );
    check(
      `${name}: such a payload changes nothing for a call that does not run an action: @enter begins a connection, and the others are replied to with denied, failed, a description and unknown`,
      same(accepted, [{ index: 100, reply: 1 }]) && same(replies.slice(1, 5).map(outcome), ["denied: not allowed", "failed: already entered", { id: "sensor", actions: { echo: {} } }, "unknown: no such action"]),
    );

    const opening = watch(core.open("shop"));
    const [visit] = [...core.state().connections.values()].filter(({ host }) => !host);
    await pass("shop", visit.ownId,1, { index: 500, reply: 1, payload: deep });
    const shop = opening.value as Side;
    const [unread, next] = [watch(shop.call("price")), watch(shop.call("price"))];
    await pass("shop", visit.ownId,3, { index: 501, reply: 2, payload: deep }, { index: 502, reply: 3, payload: 5 });
    check(
      `${name}: a call whose reply has such a payload rejects with failed, the connection stays open, and the next reply arrives; in the reply to @enter, the payload is not read`,
      unread.code === "failed" && next.value === 5 && core.state().connections.has(visit.key),
    );
    core.close();
  });
}

// ── two limits, and where the limit comes from ────────────────────────────────

for (const [name, packager] of packagers) {
  await group(`${name}, two limits`, async () => {
    /** The outcomes of calls between a host and a visitor with these limits, one of them 4: an empty string for a call
     * that resolves, or else the code. */
    const outcomes = async (hostDepth: number, visitorDepth: number): Promise<string> => {
      const ether = createLocalEther();
      const home = createCore({ ether, packager, extend: { random: counting() }, limits: { depth: hostDepth } });
      const away = createCore({ ether: ether.peer(), packager, extend: { random: counting(1000) }, limits: { depth: visitorDepth } });
      const callers: Caller[] = [];
      let ran = 0;
      const actions: Actions = { echo: (payload) => (ran++, payload), nest: (levels: number) => nested(levels) };
      home.expose({ id: "sensor", actions, allow: () => true, onOpen: (caller) => void callers.push(caller) });
      const side = await away.open({ id: "sensor", actions });
      await tick();
      const [lower, higher] = hostDepth < visitorDepth ? [callers[0], side] : [side, callers[0]];
      const codes = [
        await codeOf(higher.call("echo", nested(4))),
        await codeOf(higher.call("echo", nested(5))), // the side with the limit of 4 cannot read the call
        await codeOf(higher.call("nest", 5)), // nor send this result
        await codeOf(lower.call("nest", 5)), // nor read this reply
        await codeOf(lower.call("echo", nested(5))), // nor send this call
        await codeOf(higher.call("echo", 1)),
      ];
      const { "packager.unpack": unpack } = hostDepth > visitorDepth ? home : away; // the side that reads every frame in full
      for (const data of ether.sent) keep(JSON.stringify(unpack(data)));
      return `${codes.join()} ${ran} ran, ${home.state().connections.size} and ${away.state().connections.size} open`;
    };
    const expected = ",failed,failed,failed,TypeError, 2 ran, 1 and 1 open";
    check(
      `${name}: when the host has a depth of 4 and the visitor one of 256, or the reverse, only the calls whose payload or result has 5 levels fail, and the connection stays open`,
      (await outcomes(4, 256)) === expected && (await outcomes(256, 4)) === expected,
    );
  });

  await group(`${name}, where the limit comes from`, () => {
    // Called without a core, as a program can call them.
    const { pack, unpack: alone } = packager as { pack(frame: unknown): unknown; unpack(data: unknown): unknown };
    /** The `unpack` of a core with this option and these members. */
    const unpackOf = (depth: number, extend: Extension = {}) => createCore({ ether: { attach: () => {}, send: () => {} }, packager, extend, limits: { depth } })["packager.unpack"];
    const replaced = (limits?: Limits): Extension => ({ state: () => ({ exposed: new Map(), connections: new Map(), limits }) });
    /** The largest number of levels that a payload can have for this function to read it. */
    const most = (unpack: (data: unknown) => unknown): number => {
      const reads = (levels: number): boolean => {
        const read = unpack(pack({ ...frame, queue: [{ index: 2, call: "echo", payload: nested(levels) }] })) as { queue: { payload?: unknown }[] };
        return read.queue[0].payload !== UNREADABLE;
      };
      let levels = 0;
      while (levels < 600 && reads(levels + 1)) levels++;
      return levels;
    };
    check(`${name}: called without a core, unpack has the default limit of 64 levels`, most(alone) === 64);
    check(`${name}: a depth between two integers counts as the lower one`, most(unpackOf(4.5)) === 4);
    check(
      `${name}: a core whose state is replaced has the limit of that state, or the default one if the state has no limits, whatever the option was`,
      most(unpackOf(256, replaced({ connections: 64, entries: 256, frame: 1048576, depth: 4, quiet: 60000 }))) === 4 && most(unpackOf(4, replaced())) === 64,
    );
  });
}

await group("a custom packager", async () => {
  const custom: Packager<string> = { pack: (frame) => JSON.stringify(frame), unpack: (text) => JSON.parse(text) };
  const ether = createLocalEther();
  const home = createCore({ ether, packager: custom, extend: { random: counting() }, limits: { depth: 4 } });
  const away = createCore({ ether: ether.peer(), packager: custom, extend: { random: counting(1000) }, limits: { depth: 4 } });
  home.expose({ id: "sensor", actions: { echo: (payload) => payload }, allow: () => true });
  const sensor = await away.open("sensor");
  check("a custom packager is not bound by depth: with a depth of 4, a payload and a result with 1,000 levels arrive", same(await sensor.call("echo", nested(1000)), nested(1000)));
  ether.sent.forEach(keep);
});

await group("a custom packager for another version", async () => {
  /** Stands in for a library whose frames all have the key `v`. To that library, a frame without `v` is of another
   * version, and this packager reports it with that key. */
  const later: Packager<string> = {
    pack: (frame) => JSON.stringify({ ...frame, v: 2 }),
    unpack: (text) => {
      const { v, ...frame } = JSON.parse(text);
      return v === 2 ? frame : { from: frame.from, to: frame.to, v: 1 };
    },
  };
  /** Lets a visitor enter a host over one link that is not shared, and returns how `open` ends and how many frames the
   * two cores send. `deliver` runs the function that delivers a frame. The link carries at most 20 frames, because no
   * timer fires while two cores respond to each other without a pause. */
  const meeting = async (deliver: (run: () => void) => void, ...packagers: Packager<string>[]): Promise<string> => {
    const sent: string[] = [];
    const [home, away]: Core[] = packagers.map((packager, place) => {
      const send = ({ data }: { data: string }): void => {
        if (sent.push(data) <= 20) deliver(() => [away, home][place]["local.receive"]({ data }));
      };
      return createCore({ ether: { attach: () => {}, send }, packager, extend: { random: counting() } });
    });
    home.expose({ id: "sensor", actions: {}, allow: () => true });
    const opening = watch(away.open("sensor"));
    await tick();
    for (const data of sent) if (!("v" in JSON.parse(data))) keep(data);
    return `${opening.code}, ${sent.length} frames, ${home.state().connections.size + away.state().connections.size} connections`;
  };
  for (const [when, deliver] of [["in a microtask", queueMicrotask], ["inside ether.send", (run: () => void) => run()]] as const) {
    const met = [await meeting(deliver, json, later), await meeting(deliver, later, json)];
    const wrong = met.filter((one) => one !== "failed, 4 frames, 0 connections");
    check(
      `a custom packager reports a frame of another version with the key v: when a visitor enters a host of another version, over an ether that delivers ${when}, open rejects with failed, and both sides stop after 4 frames${wrong.length === 0 ? "" : `, but it is ${wrong.join("; ")}`}`,
      wrong.length === 0,
    );
  }
});

// ── 100,000 levels ────────────────────────────────────────────────────────────

const LEVELS = 100000;
type Written = { index: number; call?: string; reply?: number; payload: number | "deep" };

/** The text of a frame. The payload "deep" is 100,000 arrays inside each other. */
const textOf = (from: string, to: string, sync: number, queue: Written[]): string =>
  JSON.stringify({ from, to, sync, queue }).replaceAll('"deep"', `${"[".repeat(LEVELS)}0${"]".repeat(LEVELS)}`);

/** The same frame as CBOR bytes. Its numbers and lengths are in 4 bytes, and a payload that is a number is below 24. */
const bytesOf = (from: string, to: string, sync: number, queue: Written[]): Uint8Array => {
  const head = (major: number, n: number): number[] => [(major << 5) | 26, n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const text = (value: string): number[] => [...head(3, value.length), ...encoder.encode(value)];
  const wrap = (bytes: number[]): number[] => [...head(2, bytes.length), ...bytes];
  const entries = queue.map(({ index, call, reply = 0, payload }) => {
    const value = wrap(payload === "deep" ? [...Array<number>(LEVELS).fill(0x81), 0] : [payload]);
    return wrap(call === undefined ? [0x84, ...head(0, index), ...head(0, reply), 0, ...value] : [0x83, ...head(0, index), ...text(call), ...value]);
  });
  return Uint8Array.from([0x85, 0, ...text(from), ...text(to), ...head(0, sync), ...head(4, queue.length), ...entries.flat()]);
};

const writers: { [name: string]: (...frame: Parameters<typeof textOf>) => unknown } = { json: textOf, jsonBytes: (...frame) => encoder.encode(textOf(...frame)), cbor: bytesOf };

for (const [name, packager] of packagers) {
  /** The host "sensor", which "alice" has entered, and the ether, which is the test. */
  const hosting = async (options: { limits?: Partial<Limits>; extend?: Extension }) => {
    const sent: unknown[] = [];
    const callers: Caller[] = [];
    const closed: string[] = [];
    const ran: string[] = [];
    const core = createCore({ ether: { attach: () => {}, send: ({ data }) => void sent.push(data) }, packager, ...options, extend: { random: () => 99, ...options.extend } });
    const actions = { read: () => (ran.push("read"), 21), wrong: () => (ran.push("wrong"), 0), nest: () => nested(LEVELS) };
    core.expose({ id: "sensor", actions, allow: () => true, onOpen: (caller) => void callers.push(caller), onClose: (_caller, error) => void closed.push(error.message) });
    /** Passes the core a frame from alice, written directly, and returns the entries that it sends in return. */
    const pass = async (sync: number, ...queue: Written[]): Promise<string[]> => {
      sent.length = 0;
      core["local.receive"]({ data: writers[name]("alice", "sensor", sync, queue) });
      await tick();
      const frames = sent.map((data) => core["packager.unpack"](data) as { queue: { reply?: number; payload?: unknown; error?: { code: string; message: string } }[] });
      for (const frame of frames) keep(JSON.stringify(frame));
      return frames.flatMap(({ queue }) => queue.map(({ reply, payload, error }) => `${reply}:${error ? `${error.code}, ${error.message}` : payload}`));
    };
    core["local.receive"]({ data: core["packager.pack"]({ from: "alice", to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }] }) });
    await tick();
    const isOpen = (): boolean => core.state().connections.size === 1 && closed.length === 0;
    return { pass, ran, callers, isOpen };
  };

  for (const limits of [undefined, { depth: 512 }]) {
    const title = limits ? `${name}, depth 512` : name;
    await group(`${title}, 100,000 levels`, async () => {
      const { pass, ran, callers, isOpen } = await hosting({ limits });
      const replies = await pass(100, { index: 2, call: "wrong", payload: "deep" }, { index: 3, call: "read", payload: 1 });
      check(
        `${title}: a call whose payload has 100,000 levels is replied to with failed, and its action does not run. The next call of the same frame runs, and the connection stays open`,
        replies.join("; ") === "2:failed, the payload cannot be read; 3:21" && ran.join() === "read" && isOpen(),
      );
      const [unread, next] = [watch(callers[0].call("name")), watch(callers[0].call("name"))];
      await pass(102, { index: 4, reply: 103, payload: "deep" }, { index: 5, reply: 104, payload: 7 });
      check(`${title}: a call whose reply has such a payload rejects with failed, the next reply arrives, and the connection stays open`, unread.code === "failed" && next.value === 7 && isOpen());
      const refused = await codeOf(callers[0].call("name", nested(LEVELS)));
      const [failed] = await pass(104, { index: 6, call: "nest", payload: 1 });
      check(
        `${title}: a core sends no such payload: call rejects with a TypeError, a call with such a result is replied to with failed, and the connection stays open`,
        refused === "TypeError" && failed === "6:failed, the value cannot be packed" && isOpen(),
      );
    });
  }

  await group(`${name}, 100,000 levels, no maximum`, async () => {
    const state = { exposed: new Map(), connections: new Map(), limits: { connections: 64, entries: 256, frame: 1048576, depth: Infinity, quiet: 60000 } };
    const { pass, isOpen } = await hosting({ extend: { state: () => state } });
    const replies = await pass(100, { index: 2, call: "read", payload: "deep" }, { index: 3, call: "read", payload: 1 });
    check(
      `${name}: with a depth of Infinity, which only a replaced state can have, the core throws nothing either: both calls are replied to, the second one runs, and the connection stays open`,
      replies.length === 2 && replies[0].startsWith("2:") && replies[1] === "3:21" && isOpen(),
    );
  });
}

// The entry point checks at compile time that an ether carries what the packager returns. These lines are type-checked,
// never run.
export const refused = (text: Ether<string>, bytes: Ether<Uint8Array>): void => {
  createCore({ ether: text });
  createCore({ ether: bytes, packager: jsonBytes });
  createCore({ ether: bytes, packager: cbor });
  // @ts-expect-error an ether that carries strings cannot carry the bytes of `jsonBytes`
  createCore({ ether: text, packager: jsonBytes });
  // @ts-expect-error an ether that carries strings cannot carry the bytes of `cbor`
  createCore({ ether: text, packager: cbor });
  // @ts-expect-error with no packager the data is `json` text, and this ether carries bytes
  createCore({ ether: bytes });
};

finish();
