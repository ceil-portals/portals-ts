// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The three packagers that come with the core, each reached through a core's `packager.pack` and `packager.unpack`:
// a frame that is packed and unpacked comes back, what `unpack` returns for data that is not a frame, and what a core
// does with it. Then two cores end to end over bytes, and payloads nested to the limit and beyond it. tests/cbor.ts
// tests `cbor` against the bytes of the portals library in C.
//
//   FRAMES_OUT=frames.jsonl node tests/packagers.ts
//
// also appends every frame that a core sent to the file, one per line, as JSON text.

import { cbor, createCore, json, jsonBytes, UNREADABLE, type Entry, type Ether, type Packager, type Core, type Side } from "../src/index.ts";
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
    patched(1, 1), // [1, ...]: the single call of version 0
    patched(1, 7), // another first item
    patched(0, 0x82), // an array of two items
    patched(0, 0x9f), // an indefinite-length array
    patched(2, 0x50), // a `from` that is bytes, not a string
    new Uint8Array([0x85, 0x1b, 0, 0, 0, 0, 0, 0, 0, 0, ...begins.subarray(2)]), // a first item of 9 bytes
    begins.subarray(0, 19), // cut short before its `to`
    "not bytes",
  ];
  check(
    "cbor: unpack gives undefined for bytes that are no frame: no bytes, an item that is not a list, a list that does not start with 0 or 3, has fewer than three items or does not state its length, a `from` or a `to` that is not text, and data that is not bytes",
    noFrame.every((one) => core["packager.unpack"](one) === undefined),
  );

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

/** Payloads around the limit of 64 levels, and whether a packager can read them. An empty array or map is a level too. */
const LIMITS: [payload: unknown, readable: boolean][] = [
  [nested(64), true], [nested(63, []), true], [nested(63, {}), true], [[nested(63), 1, nested(63)], true], [{ one: "[".repeat(100), other: nested(63) }, true],
  [nested(65), false], [nested(64, []), false], [nested(64, {}), false], [[1, nested(63), nested(64)], false], [{ one: {}, other: nested(64) }, false], [nested(1000), false],
];

for (const [name, packager] of [["json", json], ["jsonBytes", jsonBytes], ["cbor", cbor]] as [string, Packager][]) {
  await group(`${name}, nested payloads`, async () => {
    const ether = createLocalEther();
    const home = createCore({ ether, packager, extend: { random: counting() } });
    const away = createCore({ ether: ether.peer(), packager, extend: { random: counting(1000) } });
    let ran = 0;
    home.expose({ id: "sensor", actions: { echo: (payload) => (ran++, payload), nest: (levels: number) => nested(levels) }, allow: () => true });
    const sensor = await away.open("sensor");
    check(
      `${name}: a payload with 64 levels of arrays and maps inside each other arrives, and a call with 65 rejects with a TypeError`,
      same(await sensor.call("echo", nested(64)), nested(64)) && (await codeOf(sensor.call("echo", nested(65)))) === "TypeError" && ran === 1,
    );
    check(
      `${name}: a result with 64 levels arrives, and a call with a result of 65 is replied to with failed`,
      same(await sensor.call("nest", 64), nested(64)) && (await codeOf(sensor.call("nest", 65))) === "failed",
    );

    // `pack` writes any payload, and `unpack` has the limit.
    const { "packager.pack": pack, "packager.unpack": unpack } = home;
    const ids = { from: VISITOR, to: "sensor", sync: 5 };
    const wrong = LIMITS.filter(([payload, readable]) => {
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
    // The test is the other side of each connection: it packs payloads with 65 levels, which a core does not send.
    const deep = nested(65);
    const sent: unknown[] = [];
    let ran = 0;
    const closed: string[] = [];
    const core = createCore({ ether: { attach: () => {}, send: ({ data }) => void sent.push(data) }, packager, extend: { random: () => 99 } });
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
    const replies = await pass("alice", "sensor", 100, ...calls, { index: 7, call: "echo", payload: nested(64) });
    const outcome = (entry: Entry): unknown => ("error" in entry ? `${entry.error.code}: ${entry.error.message}` : "payload" in entry ? entry.payload : undefined);
    check(
      `${name}: a call whose payload has 65 levels is replied to with failed, and its action does not run; the connection stays open, and a call with 64 levels runs`,
      early.length === 0 && outcome(replies[0]) === "failed: the payload cannot be read" && same(outcome(replies[5]), nested(64)) && ran === 1 && closed.length === 0,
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
