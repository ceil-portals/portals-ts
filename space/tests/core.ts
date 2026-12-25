// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The space through the portals core, as in the example: exposed on one core and entered from another, over a local
// ether. The visitor receives what the C library of the same type sends: the same description, the same schema, the
// same results and codes. Also `observe`, and what this library adds: the types `any` and `array`, and custom types.
//
//   FRAMES_OUT=frames.jsonl node --conditions=source tests/core.ts
//
// also appends every frame that a core sent to the file, one per line.

import { cbor, createCore, PortalError, type Caller, type Exposed } from "../../core/src/index.ts";
import { createLocalEther } from "../../ether/src/index.ts";
import { check, finish, group, keep, tick } from "../../core/tests/support/harness.ts";
import { createAny, createArray, createBoolean, createCustom, createFunction, createNumber, createObject, createSpace, createString, openSpace, type Node } from "../src/index.ts";
import { ask, misfit } from "./support/ask.ts";

declare const process: { on(event: "unhandledRejection", listener: () => void): void; off(event: "unhandledRejection", listener: () => void): void };

// The schema that the C library writes for the thermostat of the example without `uptime`.
const written =
  '{"type": "object", "children": [{"key": "celsius", "type": "number", "meta": {"description": "the temperature now", "unit": "°C"}}, ' +
  '{"key": "target", "type": "number", "meta": {"description": "the target temperature", "unit": "°C", "writable": true}}, ' +
  '{"key": "name", "type": "string", "meta": {"description": "the name of this thermostat", "writable": true}}, ' +
  '{"key": "limits", "type": "object", "children": [{"key": "low", "type": "number", "meta": {"unit": "°C", "writable": true}}, ' +
  '{"key": "high", "type": "number", "meta": {"unit": "°C", "writable": true}}]}, {"key": "nudge", "type": "function", "meta": ' +
  '{"description": "moves the target up, and returns the new target", "input": {"type": "number", "meta": {"description": ' +
  '"the degrees to move up by", "unit": "°C"}}, "output": {"type": "number", "meta": {"description": "the new target", "unit": "°C"}}}}]}';

// The thermostat of the example, with an uptime that never changes.
const thermostat = createSpace({
  id: "thermostat",
  description: "a thermostat",
  properties: {
    celsius: createNumber({ value: 18, unit: "°C", description: "the temperature now" }),
    target: createNumber({
      value: 21,
      unit: "°C",
      writable: true,
      description: "the target temperature",
      set: (degrees) => {
        const { low, high } = thermostat.store.limits;
        if (degrees < low || degrees > high) throw new Error("outside the limits");
      },
    }),
    name: createString({ value: "hall", writable: true, description: "the name of this thermostat" }),
    limits: createObject({
      low: createNumber({ value: 5, unit: "°C", writable: true }),
      high: createNumber({ value: 30, unit: "°C", writable: true }),
    }),
    uptime: createNumber({ unit: "s", description: "seconds since it started", get: () => 3 }),
    nudge: createFunction({
      description: "moves the target up, and returns the new target",
      input: createNumber({ unit: "°C", description: "the degrees to move up by" }),
      output: createNumber({ unit: "°C", description: "the new target" }),
      call: (degrees): number => (thermostat.store.target += degrees),
    }),
  },
});

// Error codes that the application's own functions produce.
const lock = createSpace({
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
const home = createCore({ ether });
home.expose({ ...thermostat, allow: () => true });
home.expose({ ...lock, allow: () => true });
const visitor = createCore({ ether: ether.peer() });
const remote = await visitor.open("thermostat");

await group("what the visitor receives from describe and schema", async () => {
  check(
    "describe: the id, the description, the type, and no actions, key for key as the C library packs it",
    JSON.stringify(await visitor.describe("thermostat")) === '{"id":"thermostat","description":"a thermostat","type":"space","actions":{}}' &&
      JSON.stringify(await visitor.describe("lock")) === '{"id":"lock","type":"space","actions":{}}',
  );
  const schema = await remote.call<Node>("schema");
  const children = schema.children ?? [];
  check(
    "schema: without uptime, the node that the C library writes, key for key",
    JSON.stringify({ ...schema, children: children.filter((child) => child.key !== "uptime") }) === JSON.stringify(JSON.parse(written)),
  );
  check(
    "and uptime, a value that `get` returns, is not writable",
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
  thermostat.store.celsius += 1; // the application's own code changes what the space stores, and the visitor reads it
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
    ["nothing", undefined, "unknown: no such action"], // not an action of the type: the core replies
  ]);
  const replies = ether.sent.flatMap((data) => JSON.parse(String(data)).queue ?? []);
  check(
    "an error from the space itself is sent with its code alone, and no message",
    replies.some((entry: { error?: { code: string; message?: string } }) => entry.error?.code === "denied" && !("message" in entry.error)) &&
      !replies.some((entry: { error?: { code: string; message?: string } }) => entry.error !== undefined && entry.error.message === entry.error.code),
  );
});

await group("codes that the application's own functions produce", async () => {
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
// that returns what it is called with, and one whose input and output are lists.
const looseSpace = () =>
  createSpace({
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

await group("the type any over the text of json: a record and a list arrive unchanged both ways", async () => {
  const loose = looseSpace();
  home.expose({ ...loose, allow: () => true });
  const far = await visitor.open("loose");
  await ask(far.call, whole);
  check("the space stores the record that was sent, unchanged", JSON.stringify(loose.store.doc) === '{"title":"again","tags":[]}');
  far.close();
});

await group("the type any over the bytes of cbor, where a value may also be bytes", async () => {
  const loose = looseSpace();
  const bytes = createLocalEther();
  const near = createCore({ ether: bytes, packager: cbor });
  near.expose({ ...loose, allow: () => true });
  const away = createCore({ ether: bytes.peer(), packager: cbor });
  const far = await away.open("loose");
  await ask(far.call, whole);
  const blob = new Uint8Array([0, 1, 254, 255]);
  await far.call("set", [["doc"], { blob, list: [blob] }]);
  const kept = loose.store.doc as { blob: unknown; list: unknown[] };
  const back = await far.call<{ blob: unknown; list: unknown[] }>("get", ["doc"]);
  const seen = [kept.blob, kept.list[0], back.blob, back.list[0], await far.call<unknown>("call", [["echo"], blob])];
  check(
    "bytes arrive unchanged both ways: set in a record and in a list and stored as bytes, read back as bytes, and returned by a function as bytes",
    seen.every((value) => value instanceof Uint8Array && value.join() === "0,1,254,255"),
  );
  check("every frame between the two cores is bytes", bytes.sent.length > 0 && bytes.sent.every((data) => data instanceof Uint8Array));
  far.close();
  away.close();
  near.close();
});

// A value of a custom type: the visitor reads the custom type name in the schema, and the value is sent as a value of
// the type `any` is.
await group("a custom type: the schema reports its name, and the value arrives unchanged, over json and over cbor", async () => {
  const desk = () => createSpace({ id: "desk", properties: { card: createCustom({ type: "card", value: { title: "Hall", lines: ["18 °C"] }, writable: true }) } });
  const lines: [action: string, payload: unknown, expected: string][] = [
    ["schema", undefined, '{"type":"object","children":[{"key":"card","type":"card","meta":{"writable":true}}]}'],
    ["get", ["card"], '{"title":"Hall","lines":["18 °C"]}'],
    ["set", [["card"], { title: "Hall", lines: ["19 °C", "heating"] }], "nothing"],
    ["get", [], '{"card":{"title":"Hall","lines":["19 °C","heating"]}}'],
    ["get", ["card", "title"], "unknown"], // a path does not go into it
  ];
  home.expose({ ...desk(), allow: () => true });
  const far = await visitor.open("desk");
  check("@describe returns the type space, as for any space", JSON.stringify(await far.call("@describe")) === '{"id":"desk","type":"space","actions":{}}');
  await ask(far.call, lines);
  far.close();
  const bytes = createLocalEther();
  const near = createCore({ ether: bytes, packager: cbor });
  near.expose({ ...desk(), allow: () => true });
  const away = createCore({ ether: bytes.peer(), packager: cbor });
  await ask((await away.open("desk")).call, lines);
  away.close();
  near.close();
});

await group("observe: a visitor that provides `changed` is notified of each change, with its path", async () => {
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
  check("the visitor is notified of the set and of the assignment under [limits], with their paths, and not of [celsius]", JSON.stringify(notices) === '[["limits","high"],["limits","low"]]');
  await ask(watcher.call, [["get", ["limits"], '{"low":6,"high":29}']]); // and reads what it needs
  watcher.close();
});

await group("observe: a visitor that left is not called, with no error on the host's side", async () => {
  let unhandled = 0;
  const count = (): void => void unhandled++;
  process.on("unhandledRejection", count);
  const door = createSpace({ id: "door", properties: { open: createBoolean({ writable: true }) } });
  /** How often a host calls a visitor back for one change while the visitor observes, and two after it left. `extra` is
   * exposed with the space. */
  const called = async (extra: Partial<Exposed>): Promise<number> => {
    let calls = 0;
    const wire = createLocalEther();
    const host = createCore({
      ether: wire,
      extend: (base) => ({
        "remote.call": (payload, core) => {
          calls++;
          return base["remote.call"](payload, core);
        },
      }),
    });
    host.expose({ ...door, allow: () => true, ...extra });
    const guest = createCore({ ether: wire.peer() });
    const far = await guest.open({ id: "door", actions: { changed: () => {} } });
    await far.call("observe", [["open"]]);
    door.store.open = true;
    await tick();
    far.close();
    await tick();
    door.store.open = false;
    await tick();
    door.store.open = true;
    await tick();
    guest.close();
    host.close();
    return calls;
  };
  check("the visitor is called while it is there, and not at all after it left", (await called({})) === 1);
  // Its notification fails with `gone`, and it is removed.
  check("with an onClose in place of the space's, the visitor is called while it is there, once after it left, and then not at all", (await called({ onClose: () => {} })) === 2);
  // The application's own `onClose` calls the space's.
  check("with an onClose that calls the space's, it is not called after it left either", (await called({ onClose: (caller) => door.onClose(caller) })) === 1);
  process.off("unhandledRejection", count);
  check("and the host's side sees no error: no rejection is left behind, and the space still returns its value", unhandled === 0 && (await door.actions.get(["open"])) === true);
});

/** A space with two numbers. */
const roomOf = () => createSpace({ id: "room", properties: { a: createNumber(), b: createNumber() } });

/** Waits until this holds, for at most 2 seconds, and then long enough for a call that is made again to arrive. */
const settled = async (holds: () => boolean): Promise<void> => {
  for (let waited = 0; !holds() && waited < 400; waited++) await tick(5);
  await tick(250);
};

await group("observe: more changes in one turn than the core can queue calls for", async () => {
  const room = roomOf();
  const wire = createLocalEther();
  const host = createCore({ ether: wire });
  host.expose({ ...room, allow: () => true });
  const guest = createCore({ ether: wire.peer() });
  const notices: string[] = [];
  const side = await guest.open({ id: "room", actions: { changed: (path: unknown) => void notices.push(JSON.stringify(path)) } });
  await side.call("observe", [["a"]]);
  await side.call("observe", [["b"]]);
  for (let number = 1; number <= 1000; number++) room.store.a = number;
  room.store.b = 7;
  await settled(() => notices.length >= 1001);
  const [a, b] = ['["a"]', '["b"]'].map((path) => notices.filter((one) => one === path).length);
  check("1000 changes at [a] and then one at [b]: the visitor is notified once for each of them", a === 1000 && b === 1 && notices.length === 1001);
  side.close();

  // With 254 changes, the host can queue every notification, and the visitor cannot queue its read of [b] right away,
  // because of its replies to them. With 255, the host cannot queue the last one.
  for (const changes of [254, 255, 300]) {
    const seen: { a: unknown[]; b: unknown[] } = { a: [], b: [] };
    const remote = await openSpace(guest, "room");
    await remote.observe(["a"], (value) => void seen.a.push(value));
    await remote.observe(["b"], (value) => void seen.b.push(value));
    for (let number = 1; number <= changes; number++) room.store.a = number;
    room.store.b = changes;
    await settled(() => seen.b.length > 0);
    check(`${changes} changes at [a] and then one at [b]: the functions that observe both paths receive the last value`, seen.a.at(-1) === changes && seen.b.join() === String(changes));
    remote.close();
  }
  guest.close();
  host.close();
});

await group("observe: a change while the application's own calls leave no room", async () => {
  const room = roomOf();
  const wire = createLocalEther();
  const host = createCore({ ether: wire, limits: { entries: 2 } });
  const callers: Caller[] = [];
  host.expose({ ...room, allow: () => true, onOpen: (caller) => void callers.push(caller) });
  const guest = createCore({ ether: wire.peer() });
  const notices: unknown[] = [];
  const release: (() => void)[] = [];
  const side = await guest.open({
    id: "room",
    actions: { changed: (path: unknown) => void notices.push(path), hold: () => new Promise<void>((done) => release.push(done)) },
  });
  await side.call("observe", [["a"]]);
  await tick();
  const holding = [callers[0].call("hold"), callers[0].call("hold")];
  room.store.a = 1;
  room.store.a = 2;
  await tick(250);
  const before = notices.length;
  release.forEach((done) => done());
  await Promise.all(holding);
  await settled(() => notices.length >= 2);
  check(
    "the visitor is not notified while two calls wait, which is the limit, and once for each of the two changes after they have ended",
    before === 0 && JSON.stringify(notices) === '[["a"],["a"]]',
  );
  side.close();
  guest.close();
  host.close();
});

await group("a function receives the caller: who the ether reports, the connection, and a way to call the visitor back", async () => {
  const wire = createLocalEther();
  const host = createCore({ ether: wire });
  const desk = createSpace({
    id: "desk",
    properties: {
      who: createFunction({ output: createAny(), call: (_input, caller) => [caller.who, caller.connection] }),
      greet: createFunction({ input: createString(), output: createString(), call: (name, caller): string => `${name}, from ${String(caller.who)}` }),
      ring: createFunction({ output: createAny(), call: (_input, caller) => caller.call("ring", "the desk") }),
    },
  });
  host.expose({ ...desk, allow: () => true });
  const guest = createCore({ ether: wire.peer({ who: "alice" }) });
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
