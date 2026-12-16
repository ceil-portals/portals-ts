// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The env through the portals core, as in the example: exposed on one portal and entered from another, over a local
// ether. The other side receives what the C library of the same type sends it: the same description, the same schema,
// the same results and codes. Also what this env adds: arrays, and `observe`.
//
//   FRAMES_OUT=frames.jsonl node tests/portal.ts
//
// also appends every frame that a portal sent to the file, one per line.

import { cbor, createPortal, PortalError } from "../../core/src/index.ts";
import { createLocalEther } from "../../ether/src/index.ts";
import { check, finish, group, keep, tick } from "../../core/tests/support/harness.ts";
import { createAny, createArray, createBoolean, createCustom, createEnv, createFunction, createNumber, createObject, createString, type Node } from "../src/index.ts";
import { ask, misfit } from "./support/ask.ts";

declare const process: { on(event: "unhandledRejection", listener: () => void): void; off(event: "unhandledRejection", listener: () => void): void };

// The schema that the C library writes for the thermostat of the example without `uptime`.
const written =
  '{"type": "object", "children": [{"key": "celsius", "type": "number", "meta": {"description": "the temperature now", "unit": "°C"}}, ' +
  '{"key": "target", "type": "number", "meta": {"description": "the temperature it heads for", "unit": "°C", "writable": true}}, ' +
  '{"key": "name", "type": "string", "meta": {"description": "what this thermostat is called", "writable": true}}, ' +
  '{"key": "limits", "type": "object", "children": [{"key": "low", "type": "number", "meta": {"unit": "°C", "writable": true}}, ' +
  '{"key": "high", "type": "number", "meta": {"unit": "°C", "writable": true}}]}, {"key": "nudge", "type": "function", "meta": ' +
  '{"description": "moves the target up, and gives the new target", "input": {"type": "number", "meta": {"description": ' +
  '"the degrees to move up by", "unit": "°C"}}, "output": {"type": "number", "meta": {"description": "the new target", "unit": "°C"}}}}]}';

// The thermostat of the example, with an uptime that never changes.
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

// Error codes that the application's own functions produce.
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
    ["set", [["target"], 25], "nothing"], // stored, after `set` accepted it
    ["set", [["target"], 99], "failed: outside the limits"], // what `set` threw: failed, with its message
    ["get", ["target"], "25"],
    ["call", [["nudge"], 2], "27"],
  ]);
  thermostat.store.celsius += 1; // the application's own code changes what the env stores, and the other side reads it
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
    ["schema", "anything", JSON.stringify(await remote.call("schema"))], // any payload is ignored
    ["nothing", undefined, 'unknown: no action "nothing"'], // not an action of the type: the core replies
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
    ["call", [["open"]], "failed: past the last code"], // a code that is not one of the five becomes failed
    ["get", [], '{"code":0,"later":0}'],
  ]);
  locked.close();
});

// Values of the type `any` and arrays, over each packager: a record and a list stored and read as a whole, a function
// that returns what it is called with, and one that takes a list and returns one.
const looseEnv = () =>
  createEnv({
    id: "loose",
    properties: {
      doc: createAny({ value: { title: "notes", tags: ["a", "b"] }, writable: true }),
      echo: createFunction({ input: createAny(), output: createAny(), call: (given) => given }),
      books: createArray({ of: { title: createString(), year: createNumber() }, value: [{ title: "Solaris", year: 1961 }], writable: true }),
      titles: createFunction({
        input: createArray({ of: { title: createString(), year: createNumber() } }),
        output: createArray({ of: createString() }),
        call: (books) => books.map((book) => book.title),
      }),
    },
  });
const whole: [action: string, payload: unknown, expected: string][] = [
  ["get", ["doc"], '{"title":"notes","tags":["a","b"]}'],
  ["set", [["doc"], [1, "two", { three: [3, null] }, true]], "nothing"],
  ["get", ["doc"], '[1,"two",{"three":[3,null]},true]'],
  ["set", [["doc"], { title: "again", tags: [] }], "nothing"],
  ["get", [], '{"doc":{"title":"again","tags":[]},"books":[{"title":"Solaris","year":1961}]}'],
  ["call", [["echo"], { list: [1, [2]], record: { a: null } }], '{"list":[1,[2]],"record":{"a":null}}'],
  ["call", [["echo"], [{ a: 1 }, "b"]], '[{"a":1},"b"]'],
  ["get", ["doc", "title"], "unknown"], // a path does not go into it
  // an array: set and read as a whole, every element checked, and passed to a function and back
  ["set", [["books"], [{ title: "Dune", year: 1965 }, { title: "Ubik", year: 1969 }]], "nothing"],
  ["get", ["books"], '[{"title":"Dune","year":1965},{"title":"Ubik","year":1969}]'],
  ["set", [["books"], [{ title: "Dune" }]], "failed"],
  ["call", [["titles"], [{ title: "Dune", year: 1965 }, { title: "Ubik", year: 1969 }]], '["Dune","Ubik"]'],
  ["call", [["titles"], [{ title: "Dune" }]], misfit],
  ["get", ["books", "0"], "unknown"], // a path does not go into it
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

// A value of a custom type: the other side reads the custom type name in the schema, and the value is sent as a
// value of the type `any` is.
await group("a type of the program's own: the schema says its word, and the value travels whole, over json and over cbor", async () => {
  const desk = () => createEnv({ id: "desk", properties: { card: createCustom({ type: "card", value: { title: "Hall", lines: ["18 °C"] }, writable: true }) } });
  const lines: [action: string, payload: unknown, expected: string][] = [
    ["schema", undefined, '{"type":"object","children":[{"key":"card","type":"card","meta":{"writable":true}}]}'],
    ["get", ["card"], '{"title":"Hall","lines":["18 °C"]}'],
    ["set", [["card"], { title: "Hall", lines: ["19 °C", "heating"] }], "nothing"],
    ["get", [], '{"card":{"title":"Hall","lines":["19 °C","heating"]}}'],
    ["get", ["card", "title"], "unknown"], // a path does not go into it
  ];
  home.expose({ ...desk(), allow: () => true });
  const far = await visitor.open("desk");
  check("@describe says the type env, as for any env", JSON.stringify(await far.call("@describe")) === '{"id":"desk","type":"env","actions":{}}');
  await ask(far.call, lines);
  far.close();
  const bytes = createLocalEther();
  const near = createPortal({ ether: bytes, packager: cbor });
  near.expose({ ...desk(), allow: () => true });
  const away = createPortal({ ether: bytes.peer(), packager: cbor });
  await ask((await away.open("desk")).call, lines);
  away.close();
  near.close();
});

await group("observe: a visitor that brings `changed` is told of each change, with its path", async () => {
  const notices: unknown[] = [];
  const watcher = await visitor.open({ id: "thermostat", actions: { changed: (path: unknown) => void notices.push(path) } });
  await ask(watcher.call, [
    ["observe", [["limits"]], "nothing"],
    ["observe", [["nudge"]], "denied"],
    ["observe", [["nothing"]], "unknown"],
    ["set", [["limits", "high"], 29], "nothing"], // the one that set it is notified too
  ]);
  thermostat.store.celsius = 20; // beside it
  thermostat.store.limits.low = 6; // the application's own code, under it
  await tick();
  check("the visitor is told of the set and of the assignment under [limits], with their paths, and not of [celsius]", JSON.stringify(notices) === '[["limits","high"],["limits","low"]]');
  await ask(watcher.call, [["get", ["limits"], '{"low":6,"high":29}']]); // and reads what it needs
  watcher.close();
});

await group("observe: a visitor that left is forgotten at the next change, with no error on the host's side", async () => {
  let unhandled = 0;
  const count = (): void => void unhandled++;
  process.on("unhandledRejection", count);
  let calls = 0; // how often the host called a visitor back
  const door = createEnv({ id: "door", properties: { open: createBoolean({ writable: true }) } });
  const wire = createLocalEther();
  const host = createPortal({
    ether: wire,
    extend: (base) => ({
      call: (payload, portal) => {
        calls++;
        return base.call(payload, portal);
      },
    }),
  });
  host.expose({ ...door, allow: () => true });
  const guest = createPortal({ ether: wire.peer() });
  const far = await guest.open({ id: "door", actions: { changed: () => {} } });
  await far.call("observe", [["open"]]);
  door.store.open = true;
  await tick();
  far.close();
  await tick();
  door.store.open = false; // its notification fails with `gone`, and it is removed
  await tick();
  door.store.open = true; // nobody is called
  await tick();
  process.off("unhandledRejection", count);
  check("the visitor is called while it is there, once after it left, and then not at all", calls === 2);
  check("and the host's side sees no error: no rejection is left behind, and the env answers", unhandled === 0 && (await door.actions.get(["open"])) === true);
  guest.close();
  host.close();
});

await group("a function receives the caller: who the ether reports, the connection, and a way to call the visitor back", async () => {
  const wire = createLocalEther();
  const host = createPortal({ ether: wire });
  const desk = createEnv({
    id: "desk",
    properties: {
      who: createFunction({ output: createAny(), call: (_input, caller) => [caller.who, caller.connection] }),
      greet: createFunction({ input: createString(), output: createString(), call: (name, caller): string => `${name}, from ${String(caller.who)}` }),
      ring: createFunction({ output: createAny(), call: (_input, caller) => caller.call("ring", "the desk") }),
    },
  });
  host.expose({ ...desk, allow: () => true });
  const guest = createPortal({ ether: wire.peer({ who: "alice" }) });
  const rung: unknown[] = []; // what the visitor's own action was called with
  const side = await guest.open({
    id: "desk",
    actions: {
      ring: (from: unknown) => {
        rung.push(from);
        return "rang";
      },
    },
  });
  const [who, connection] = (await side.call("call", [["who"]])) as [unknown, unknown];
  check("`caller.who` is the sender's identity, as reported by the ether", who === "alice");
  check("`caller.connection` is the connection's id", typeof connection === "string" && connection !== "");
  check("a function with an input receives the input first and the caller second", (await side.call("call", [["greet"], "hello"])) === "hello, from alice");
  check("`caller.call` calls the visitor back, and its result is the function's result", (await side.call("call", [["ring"]])) === "rang" && JSON.stringify(rung) === '["the desk"]');
  side.close();
  guest.close();
  host.close();
});

remote.close();
visitor.close();
home.close();
ether.sent.forEach(keep);
finish();
