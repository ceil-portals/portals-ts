// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The three packagers that come with the core, each reached through a portal's `pack` and `unpack`: a frame that is
// packed and unpacked comes back, what `unpack` returns for data that is not a frame, and what a portal does with it.
// Then two portals end to end over bytes. tests/cbor.ts tests `cbor` against the bytes of the portals library in C.
//
//   FRAMES_OUT=frames.jsonl node tests/packagers.ts
//
// also appends every frame that a portal sent to the file, one per line, as JSON text.

import { cbor, createPortal, json, jsonBytes, type Ether, type Packager, type Portal } from "../src/index.ts";
import { createLocalEther } from "../../ether/src/index.ts";
import { check, counting, finish, group, keep, tick } from "./support/harness.ts";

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

/** A portal with one packager, whose ether is the test: what it sends waits in `sent`, as JSON text. It is the host
 * "sensor", which counts from 40961. */
const sensorOver = <Data>(packager: Packager<Data>, text: (data: Data, portal: Portal) => string) => {
  const sent: string[] = [];
  const ether: Ether<Data> = { etherAttach: () => {}, etherSend: ({ data }, portal) => void sent.push(keep(text(data, portal))) };
  const portal = createPortal({ ether, packager, extend: { random: () => 40960 } });
  portal.expose({ id: "sensor", actions: {}, allow: () => true });
  return { portal, sent };
};

/** Each packager that writes JSON, how JSON text becomes its data, and data of its kind that holds no JSON at all. */
const kinds: { name: string; portal: Portal; sent: string[]; data: (text: string) => unknown; broken: unknown[] }[] = [
  { name: "json", ...sensorOver(json, (text) => text), data: (text) => text, broken: [] },
  { name: "jsonBytes", ...sensorOver(jsonBytes, (bytes) => decoder.decode(bytes)), data: (text) => encoder.encode(text), broken: [new Uint8Array([0x7b, 0xff, 0x7d])] },
];
/** `cbor`, whose frames are recorded as the JSON text of what it unpacks. */
const binary = { name: "cbor", ...sensorOver(cbor, (bytes, portal) => JSON.stringify(portal.unpack(bytes))) };

for (const { name, portal } of [...kinds, binary]) {
  await group(name, () => {
    check(
      `${name}: a frame that is packed and unpacked comes back as it was`,
      same(portal.unpack(portal.pack(frame)), frame) && same(portal.unpack(portal.pack(ended)), ended),
    );
    const loose = { from: "a", to: "b", sync: 0, queue: [{ index: 1, call: "read", payload: undefined }, { index: 2, call: "read", payload: null }] };
    const [without, withNull] = (portal.unpack(portal.pack(loose)) as { queue: { payload?: unknown }[] }).queue;
    check(
      `${name}: a payload of undefined is no payload, and null is a value of its own`,
      !Object.hasOwn(without, "payload") && Object.hasOwn(withNull, "payload") && withNull.payload === null,
    );
  });
}

for (const { name, portal, sent, data, broken } of kinds) {
  await group(name, async () => {
    const notJson = [...[JSON.stringify(frame).slice(0, -1), "", "not json"].map(data), ...broken];
    check(
      `${name}: unpack gives undefined for data that is no plain data at all: ${broken.length > 0 ? "bytes that are not UTF-8, and " : ""}text that is not JSON`,
      notJson.length >= 3 && notJson.every((one) => portal.unpack(one) === undefined),
    );
    check(
      `${name}: unpack gives plain data that is no frame as it is: null, a list, a number, a text`,
      portal.unpack(data("null")) === null && same(portal.unpack(data("[1,2]")), [1, 2]) && portal.unpack(data("7")) === 7 && portal.unpack(data('"text"')) === "text",
    );

    // What a portal does with each of them, and with objects that are not frames.
    const noFrame = ["null", JSON.stringify([beginning]), "7", '"text"', "{}", JSON.stringify({ ...beginning, from: 7 }), '{"from":"a","to":"sensor","__proto__":{"sync":0,"queue":[{"index":1,"call":"@enter"}]}}'];
    for (const one of [...notJson, ...noFrame.map(data)]) portal.receive({ data: one });
    await tick();
    const dropped = sent.length === 0 && portal.state().connections.size === 0;
    portal.receive({ data: data(JSON.stringify(beginning)) });
    await tick();
    check(
      `${name}: a portal drops data that is not JSON and plain data that is no frame, and a frame that comes after them is taken`,
      dropped && same(sent.splice(0), [letIn]),
    );
  });
}

await group("cbor", async () => {
  const { portal, sent } = binary;
  const begins = portal.pack(beginning) as Uint8Array;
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
    noFrame.every((one) => portal.unpack(one) === undefined),
  );

  // What a portal does with each of them, and with frames whose ids are not valid ids.
  const noIds = [portal.pack({ ...beginning, from: "" }), portal.pack({ ...beginning, from: "x".repeat(37) })];
  for (const one of [...noFrame, ...noIds]) portal.receive({ data: one });
  await tick();
  const dropped = sent.length === 0 && portal.state().connections.size === 0;
  portal.receive({ data: begins });
  await tick();
  check("cbor: a portal drops bytes that are no frame and frames whose ids are not ids, and a frame that comes after them is taken", dropped && same(sent.splice(0), [letIn]));
});

await group("end to end", async () => {
  const [text, bytes] = kinds.map(({ portal }) => portal.pack(frame));
  check(
    "jsonBytes gives the UTF-8 bytes of json's text",
    text === JSON.stringify(frame) && bytes instanceof Uint8Array && decoder.decode(bytes) === text && same([...bytes], [...encoder.encode(JSON.stringify(frame))]),
  );

  for (const [name, packager] of [["jsonBytes", jsonBytes], ["cbor", cbor]] as const) {
    const ether = createLocalEther();
    const home = createPortal({ ether, packager, extend: { random: counting() } });
    const away = createPortal({ ether: ether.peer(), packager, extend: { random: counting(1000) } });
    home.expose({ id: "sensor", actions: { echo: (payload) => payload }, allow: () => true });
    const sensor = await away.open("sensor");
    const said = await sensor.call("echo", { name: "grüße ☃" });
    sensor.close();
    await tick();
    check(
      `two portals talk end to end over ${name}, and every frame between them is bytes`,
      said.name === "grüße ☃" && ether.sent.length >= 5 && ether.sent.every((data) => data instanceof Uint8Array),
    );
    for (const data of ether.sent) keep(JSON.stringify(home.unpack(data)));
  }
});

// The entry point checks at compile time that an ether carries what the packager returns. These lines are type-checked,
// never run.
export const refused = (text: Ether<string>, bytes: Ether<Uint8Array>): void => {
  createPortal({ ether: text });
  createPortal({ ether: bytes, packager: jsonBytes });
  createPortal({ ether: bytes, packager: cbor });
  // @ts-expect-error an ether that carries strings cannot carry the bytes of `jsonBytes`
  createPortal({ ether: text, packager: jsonBytes });
  // @ts-expect-error an ether that carries strings cannot carry the bytes of `cbor`
  createPortal({ ether: text, packager: cbor });
  // @ts-expect-error with no packager the data is `json` text, and this ether carries bytes
  createPortal({ ether: bytes });
};

finish();
