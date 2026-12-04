// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The env through the portals core, as the example has it: exposed on one portal and entered from another, over a
// local ether. The other side is told what the C library of the same type tells it: the same description, the same
// schema, the same answers and codes.
//
//   FRAMES_OUT=frames.jsonl node tests/portal.ts
//
// also appends every frame that a portal sent to the file, one per line.

import { cbor, createPortal, PortalError } from "../../core/src/index.ts";
import { createLocalEther } from "../../ether/src/index.ts";
import { check, finish, group, keep } from "../../core/tests/support/harness.ts";
import { createAny, createEnv, createFunction, createNumber, createObject, createString, type Node } from "../src/index.ts";
import { ask, misfit } from "./support/ask.ts";

// The schema that the C library writes for the thermostat of the example without `uptime`.
const written =
  '{"type": "object", "children": [{"key": "celsius", "type": "number", "meta": {"description": "the temperature now", "unit": "°C"}}, ' +
  '{"key": "target", "type": "number", "meta": {"description": "the temperature it heads for", "unit": "°C", "writable": true}}, ' +
  '{"key": "name", "type": "string", "meta": {"description": "what this thermostat is called", "writable": true}}, ' +
  '{"key": "limits", "type": "object", "children": [{"key": "low", "type": "number", "meta": {"unit": "°C", "writable": true}}, ' +
  '{"key": "high", "type": "number", "meta": {"unit": "°C", "writable": true}}]}, {"key": "nudge", "type": "function", "meta": ' +
  '{"description": "moves the target up, and gives the new target", "input": {"type": "number", "meta": {"description": ' +
  '"the degrees to move up by", "unit": "°C"}}, "output": {"type": "number", "meta": {"description": "the new target", "unit": "°C"}}}}]}';

// The thermostat of the example, with an uptime that stands still.
const thermostat = createEnv({
  id: "thermostat",
  description: "a thermostat",
  properties: {
    celsius: createNumber({ value: 18, unit: "°C", description: "the temperature now" }),
    target: createNumber({
      value: 21,
      unit: "°C",
      writable: true,
      description: "the temperature it heads for",
      set: (degrees) => {
        const { low, high } = thermostat.store.limits;
        if (degrees < low || degrees > high) throw new Error("outside the limits");
      },
    }),
    name: createString({ value: "hall", writable: true, description: "what this thermostat is called" }),
    limits: createObject({
      low: createNumber({ value: 5, unit: "°C", writable: true }),
      high: createNumber({ value: 30, unit: "°C", writable: true }),
    }),
    uptime: createNumber({ unit: "s", description: "seconds since it started", get: () => 3 }),
    nudge: createFunction({
      description: "moves the target up, and gives the new target",
      input: createNumber({ unit: "°C", description: "the degrees to move up by" }),
      output: createNumber({ unit: "°C", description: "the new target" }),
      call: (degrees): number => (thermostat.store.target += degrees),
    }),
  },
});

// Codes that the program's own functions give.
const lock = createEnv({
  id: "lock",
  properties: {
    code: createNumber({
      writable: true,
      set: () => {
        throw new PortalError("denied", "locked by the owner");
      },
    }),
    later: createNumber({
      writable: true,
      set: async () => {
        throw new Error("too late");
      },
    }),
    open: createFunction({
      call: () => {
        throw new PortalError("busy" as never, "past the last code");
      },
    }),
  },
});

const ether = createLocalEther();
const home = createPortal({ ether });
home.expose({ ...thermostat, allow: () => true });
home.expose({ ...lock, allow: () => true });
const visitor = createPortal({ ether: ether.peer() });
const remote = await visitor.open("thermostat");

await group("what the other side is told", async () => {
  check(
    "describe: the id, the description, the type, and no actions, key for key as the C library packs it",
    JSON.stringify(await visitor.describe("thermostat")) === '{"id":"thermostat","description":"a thermostat","type":"env","actions":{}}' &&
      JSON.stringify(await visitor.describe("lock")) === '{"id":"lock","type":"env","actions":{}}',
  );
  const schema = await remote.call<Node>("schema");
  const children = schema.children ?? [];
  check(
    "schema: without uptime, the node that the C library writes, key for key",
    JSON.stringify({ ...schema, children: children.filter((child) => child.key !== "uptime") }) === JSON.stringify(JSON.parse(written)),
  );
  check(
    "and uptime, a value that `get` gives, is not writable",
    JSON.stringify(children[4]) === '{"key":"uptime","type":"number","meta":{"description":"seconds since it started","unit":"s"}}',
  );
});

await group("the calls of the example", async () => {
  await ask(remote.call, [
    ["get", [], '{"celsius":18,"target":21,"name":"hall","limits":{"low":5,"high":30},"uptime":3}'],
    ["get", ["limits", "high"], "30"],
    ["set", [["target"], 25], "nothing"], // kept, after `set` let it through
    ["set", [["target"], 99], "failed: outside the limits"], // what `set` threw: failed, with its message
    ["get", ["target"], "25"],
    ["call", [["nudge"], 2], "27"],
  ]);
  thermostat.store.celsius += 1; // the program's own code changes what the env keeps, and the other side reads it
  await ask(remote.call, [["get", ["celsius"], "19"]]);
});

await group("refusals, with the codes of the C library", async () => {
  await ask(remote.call, [
    ["get", ["nothing"], "unknown"],
    ["get", ["limits", 5], "unknown"],
    ["get", undefined, "unknown"],
    ["get", ["nudge"], "denied"],
    ["set", [["celsius"], 20], "denied"],
    ["set", [["limits"], 1], "denied"],
    ["set", [["target"], "warm"], "failed"],
    ["set", [["target"]], "unknown"],
    ["set", [["target"], 25, 1], "unknown"],
    ["call", [["celsius"]], "denied"],
    ["call", [["nudge"], "2"], misfit],
    ["call", [["nudge"]], misfit],
    ["call", ["nudge", 2], "unknown"],
    ["schema", "anything", JSON.stringify(await remote.call("schema"))], // a payload is not read
    ["nothing", undefined, 'unknown: no action "nothing"'], // not an action of the type: the core answers
  ]);
  const replies = ether.sent.flatMap((data) => JSON.parse(String(data)).queue ?? []);
  check(
    "a refusal of the env's own travels with its code alone, and no message",
    replies.some((entry: { error?: { code: string; message?: string } }) => entry.error?.code === "denied" && !("message" in entry.error)) &&
      !replies.some((entry: { error?: { code: string; message?: string } }) => entry.error !== undefined && entry.error.message === entry.error.code),
  );
});

await group("codes that the program's own functions give", async () => {
  const locked = await visitor.open("lock");
  await ask(locked.call, [
    ["set", [["code"], 1], "denied: locked by the owner"], // a `set` that throws a PortalError: its code and message
    ["set", [["later"], 1], "failed: too late"], // a `set` whose promise rejects
    ["call", [["open"]], "failed: past the last code"], // a code that is not one of the five is failed
    ["get", [], '{"code":0,"later":0}'],
  ]);
  locked.close();
});

// Values of the type `any`, over each packager: a record and a list kept whole and read whole, and a function that
// gives back what it is handed.
const looseEnv = () =>
  createEnv({
    id: "loose",
    properties: {
      doc: createAny({ value: { title: "notes", tags: ["a", "b"] }, writable: true }),
      echo: createFunction({ input: createAny(), output: createAny(), call: (given) => given }),
    },
  });
const whole: [action: string, payload: unknown, expected: string][] = [
  ["get", ["doc"], '{"title":"notes","tags":["a","b"]}'],
  ["set", [["doc"], [1, "two", { three: [3, null] }, true]], "nothing"],
  ["get", ["doc"], '[1,"two",{"three":[3,null]},true]'],
  ["set", [["doc"], { title: "again", tags: [] }], "nothing"],
  ["get", [], '{"doc":{"title":"again","tags":[]}}'],
  ["call", [["echo"], { list: [1, [2]], record: { a: null } }], '{"list":[1,[2]],"record":{"a":null}}'],
  ["call", [["echo"], [{ a: 1 }, "b"]], '[{"a":1},"b"]'],
  ["get", ["doc", "title"], "unknown"], // a path does not go into it
];

await group("the type any over the text of json: a record and a list travel whole both ways", async () => {
  const loose = looseEnv();
  home.expose({ ...loose, allow: () => true });
  const far = await visitor.open("loose");
  await ask(far.call, whole);
  check("the env keeps the record that came, as it came", JSON.stringify(loose.store.doc) === '{"title":"again","tags":[]}');
  far.close();
});

await group("the type any over the bytes of cbor, where a value may also be bytes", async () => {
  const loose = looseEnv();
  const bytes = createLocalEther();
  const near = createPortal({ ether: bytes, packager: cbor });
  near.expose({ ...loose, allow: () => true });
  const away = createPortal({ ether: bytes.peer(), packager: cbor });
  const far = await away.open("loose");
  await ask(far.call, whole);
  const blob = new Uint8Array([0, 1, 254, 255]);
  await far.call("set", [["doc"], { blob, list: [blob] }]);
  const kept = loose.store.doc as { blob: unknown; list: unknown[] };
  const back = await far.call<{ blob: unknown; list: unknown[] }>("get", ["doc"]);
  const seen = [kept.blob, kept.list[0], back.blob, back.list[0], await far.call<unknown>("call", [["echo"], blob])];
  check(
    "bytes travel whole both ways: set in a record and in a list and kept as bytes, read back as bytes, and given back by a function as bytes",
    seen.every((value) => value instanceof Uint8Array && value.join() === "0,1,254,255"),
  );
  check("every frame between the two portals is bytes", bytes.sent.length > 0 && bytes.sent.every((data) => data instanceof Uint8Array));
  far.close();
  away.close();
  near.close();
});

remote.close();
visitor.close();
home.close();
ether.sent.forEach(keep);
finish();
