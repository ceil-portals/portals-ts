// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The space without a core: its five actions called as plain functions, every result and every error, and `store`,
// the application's own view of what the space stores. Each table runs in order, so a set shows in the gets after it.
//
//   node --conditions=source tests/alone.ts

import { PortalError, type Caller } from "../../core/src/index.ts";
import { check, finish, group, tick, watch } from "../../core/tests/support/harness.ts";
import { createAny, createArray, createBoolean, createCustom, createFunction, createNumber, createObject, createSpace, createString, type Path, type Space, type SpaceActions } from "../src/index.ts";
import { ask, misfit } from "./support/ask.ts";

declare const process: {
  on(event: "unhandledRejection", listener: () => void): void;
  off(event: "unhandledRejection", listener: () => void): void;
  getActiveResourcesInfo(): string[];
};

/** Calls the actions of a space without a core, as plain functions, with `caller` as the second argument, the one that
 * the portals core passes to an action. */
const by = (space: Space, caller?: object) => (action: string, payload: unknown) =>
  (space.actions[action as keyof SpaceActions] as (payload: unknown, caller?: object) => Promise<unknown>)(payload, caller);

// ── the thermostat of the example, with an uptime that counts how often it is read ──

let sets = 0; // how often the `set` of `target` ran
let readings = 0; // how often `uptime` was read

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
        sets++;
        const { low, high } = thermostat.store.limits;
        if (degrees < low || degrees > high) throw new Error("outside the limits");
      },
    }),
    name: createString({ value: "hall", writable: true, description: "the name of this thermostat" }),
    limits: createObject({
      low: createNumber({ value: 5, unit: "°C", writable: true }),
      high: createNumber({ value: 30, unit: "°C", writable: true }),
    }),
    uptime: createNumber({ unit: "s", description: "seconds since it started", get: () => ++readings }),
    nudge: createFunction({
      description: "moves the target up, and returns the new target",
      input: createNumber({ unit: "°C", description: "the degrees to move up by" }),
      output: createNumber({ unit: "°C", description: "the new target" }),
      call: (degrees): number => (thermostat.store.target += degrees),
    }),
  },
});

await group("the thermostat: get", async () => {
  check("the space is what expose accepts: its id, its description and its type", thermostat.id === "thermostat" && thermostat.description === "a thermostat" && thermostat.type === "space");
  check("store contains the initial values, and no `set` ran for them", JSON.stringify(thermostat.store) === '{"celsius":18,"target":21,"name":"hall","limits":{"low":5,"high":30}}' && sets === 0);
  await ask(by(thermostat), [
    ["get", [], '{"celsius":18,"target":21,"name":"hall","limits":{"low":5,"high":30},"uptime":1}'],
    ["get", ["uptime"], "2"], // called each time it is read
    ["get", ["celsius"], "18"],
    ["get", ["name"], '"hall"'],
    ["get", ["limits"], '{"low":5,"high":30}'],
    ["get", ["limits", "high"], "30"],
    // no property at the path, or a property with no value
    ["get", ["nothing"], "unknown"],
    ["get", ["limit"], "unknown"], // a name must match exactly
    ["get", ["celsius", "more"], "unknown"], // a name after a value
    ["get", ["nudge", "input"], "unknown"],
    ["get", ["constructor"], "unknown"], // a name that a plain object would inherit
    ["get", ["__proto__"], "unknown"],
    ["get", ["nudge"], "denied"], // a function has no value
    // a path that is not a list of strings
    ["get", undefined, "unknown"],
    ["get", "celsius", "unknown"],
    ["get", ["limits", 5], "unknown"],
    ["get", { path: ["celsius"] }, "unknown"],
    ["get", null, "unknown"],
  ]);
  check("the `get` of uptime was called once for each read, and uptime is not in store", readings === 2 && !("uptime" in thermostat.store));
});

await group("the thermostat: set", async () => {
  await ask(by(thermostat), [
    ["set", [["target"], 25], "nothing"],
    ["get", ["target"], "25"],
    ["set", [["target"], 99], "Error: outside the limits"], // rejected by its `set`, with the thrown error
    ["get", ["target"], "25"], // and the stored value stays
    ["set", [["name"], "attic"], "nothing"], // a string with no `set`: the space stores it
    ["get", ["name"], '"attic"'],
    ["set", [["limits", "low"], 10], "nothing"],
    ["set", [["target"], 8], "Error: outside the limits"], // the limits as they were set
    // what cannot be set
    ["set", [["celsius"], 20], "denied"], // not writable
    ["set", [["uptime"], 1], "denied"], // a `get` and no `set`: the value has no destination
    ["set", [["limits"], { low: 1, high: 2 }], "denied"], // an object is not set as a whole
    ["set", [[], 1], "denied"], // nor the space itself
    ["set", [["nudge"], 1], "denied"], // a function has no value
    ["set", [["nothing"], 1], "unknown"],
    // a value of another type is rejected
    ["set", [["target"], "warm"], "failed"],
    ["set", [["target"], Infinity], "failed"], // a number must be finite
    ["set", [["target"], NaN], "failed"],
    ["set", [["target"], null], "failed"],
    ["set", [["name"], 5], "failed"],
    ["get", ["target"], "25"],
    // payloads of the wrong form
    ["set", undefined, "unknown"],
    ["set", [["target"]], "unknown"],
    ["set", ["target", 25], "unknown"],
    ["set", [["target"], 25, 1], "unknown"],
    ["set", { path: ["target"], value: 25 }, "unknown"],
  ]);
  check("the `set` of target ran for each value of the right type that reached it, 3 times", sets === 3);
});

await group("the thermostat: call and schema", async () => {
  await ask(by(thermostat), [
    ["call", [["nudge"], 2], "27"],
    ["get", ["target"], "27"],
    ["call", [["nudge"]], misfit], // its input is a number, and none was sent
    ["call", [["nudge"], "2"], misfit],
    ["call", [["nudge"], null], misfit],
    ["call", [["celsius"], 1], "denied"], // only a function can be called
    ["call", [[]], "denied"],
    ["call", [["nothing"]], "unknown"],
    // payloads of the wrong form
    ["call", undefined, "unknown"],
    ["call", ["nudge"], "unknown"],
    ["call", [["nudge"], 1, 2], "unknown"],
    ["call", [], "unknown"],
  ]);
  const [schema, again] = [await thermostat.actions.schema(), await (thermostat.actions.schema as (payload: unknown) => Promise<unknown>)("anything")];
  check("schema: a payload is not read", JSON.stringify(schema) === JSON.stringify(again));
});

await group("the thermostat: store", async () => {
  check("store returns what the action `set` stored", thermostat.store.name === "attic" && thermostat.store.target === 27 && thermostat.store.limits.low === 10);
  thermostat.store.celsius += 1;
  thermostat.store.target = 99;
  thermostat.store.limits.high = 40;
  await ask(by(thermostat), [["get", [], '{"celsius":19,"target":99,"name":"attic","limits":{"low":10,"high":40},"uptime":3}']]);
  check("what the application assigns is what the action `get` returns, and it is not passed to `set`", sets === 3);
});

// ── the rules: what is stored, what can be set, and the input and output of functions ──

let level = 3; // the application's own variable, behind `get`
const pins: boolean[] = []; // what the `set` of led was called with
const handed: unknown[] = []; // the input that `defrost` was called with, call by call

const lab = createSpace({
  id: "lab",
  properties: {
    count: createNumber(),
    lit: createBoolean(),
    note: createString(),
    level: createNumber({
      writable: true,
      get: () => level,
      set: (number) => {
        level = number;
      },
    }),
    shown: createNumber({ writable: true, get: () => level }),
    quiet: createBoolean({ set: () => void pins.push(false) }),
    led: createBoolean({ writable: true, description: "the built-in LED: true is on", set: (on) => void pins.push(on) }),
    slow: createNumber({
      writable: true,
      unit: "ms",
      set: async (number) => {
        await tick();
        if (number < 0) throw new PortalError("denied", "below zero");
      },
    }),
    later: createString({
      get: async () => {
        await tick();
        return "later";
      },
    }),
    freezer: createObject(
      {
        celsius: createNumber({ value: -18, unit: "°C", writable: true }),
        label: createString({ value: "peas" }),
      },
      { description: "what is kept cold" },
    ),
    stock: createFunction({
      description: "sets the temperature and the label",
      input: { celsius: createNumber({ unit: "°C" }), label: createString() },
      output: createNumber({ unit: "°C" }),
      call: ({ celsius, label }) => {
        lab.store.freezer.celsius = celsius;
        lab.store.freezer.label = label;
        return celsius;
      },
    }),
    defrost: createFunction({
      call: (input: unknown) => {
        handed.push(input);
        lab.store.freezer.celsius = 4;
      },
    }),
    chime: createFunction({ call: (() => "ding") as () => void }),
    fail: createFunction({
      input: createNumber(),
      output: createNumber(),
      call: (number): number => {
        if (number === 0) throw new Error("the motor is busy");
        if (number === 1) throw new PortalError("denied", "locked by the owner");
        throw new PortalError("timeout");
      },
    }),
    mix: createFunction({ input: createNumber({ unit: "%", writable: true, set: () => {} }), call: () => {} }),
  },
});

const labSchema =
  '{"type":"object","children":[{"key":"count","type":"number"},{"key":"lit","type":"boolean"},{"key":"note","type":"string"},' +
  '{"key":"level","type":"number","meta":{"writable":true}},{"key":"shown","type":"number"},{"key":"quiet","type":"boolean"},' +
  '{"key":"led","type":"boolean","meta":{"description":"the built-in LED: true is on","writable":true}},' +
  '{"key":"slow","type":"number","meta":{"unit":"ms","writable":true}},{"key":"later","type":"string"},' +
  '{"key":"freezer","type":"object","meta":{"description":"what is kept cold"},"children":[{"key":"celsius","type":"number","meta":{"unit":"°C","writable":true}},{"key":"label","type":"string"}]},' +
  '{"key":"stock","type":"function","meta":{"description":"sets the temperature and the label","input":{"type":"object","children":' +
  '[{"key":"celsius","type":"number","meta":{"unit":"°C"}},{"key":"label","type":"string"}]},"output":{"type":"number","meta":{"unit":"°C"}}}},' +
  '{"key":"defrost","type":"function"},{"key":"chime","type":"function"},' +
  '{"key":"fail","type":"function","meta":{"input":{"type":"number"},"output":{"type":"number"}}},' +
  '{"key":"mix","type":"function","meta":{"input":{"type":"number","meta":{"unit":"%"}}}}]}';

await group("the rules: what is stored, and the schema", async () => {
  check("a value with no `value` starts at 0, the empty string or false", lab.store.count === 0 && lab.store.lit === false && lab.store.note === "");
  check("store contains each value that has no `get`, and each object; not a value with `get`, nor a function", Object.keys(lab.store).join() === "count,lit,note,quiet,led,slow,freezer");
  check("no `set` ran for the initial values", pins.length === 0);
  await ask(by(lab), [
    ["schema", undefined, labSchema], // a node has `writable` only where a value can be set; a function's input never has `writable`
    ["get", [], '{"count":0,"lit":false,"note":"","level":3,"shown":3,"quiet":false,"led":false,"slow":0,"later":"later","freezer":{"celsius":-18,"label":"peas"}}'],
    ["get", ["later"], '"later"'], // a `get` that returns a promise
  ]);
});

await group("the rules: set", async () => {
  await ask(by(lab), [
    ["set", [["level"], 9], "nothing"], // passed to its `set`: the space stores nothing
    ["get", ["shown"], "9"],
    ["set", [["shown"], 1], "denied"], // a `get` and no `set`: the value has no destination, writable or not
    ["set", [["quiet"], true], "denied"], // a `set`, but not writable
    ["set", [["count"], 1], "denied"],
    ["set", [["led"], true], "nothing"], // stored after its `set`
    ["get", ["led"], "true"],
    ["set", [["led"], 1], "failed"], // 1 is not a boolean
    ["set", [["slow"], 5], "nothing"], // a `set` that returns a promise: stored once the promise resolves
    ["get", ["slow"], "5"],
    ["set", [["slow"], -1], "denied: below zero"], // a promise that rejects fails the set, with the thrown error
    ["get", ["slow"], "5"],
    ["set", [["freezer", "celsius"], -25], "nothing"],
    ["get", ["freezer", "celsius"], "-25"],
    ["set", [["freezer", "label"], "ice"], "denied"],
  ]);
  check("the `set` of led was called once, with true, and the `set` of quiet never", pins.join() === "true");
});

await group("the rules: call", async () => {
  await ask(by(lab), [
    // several values by name: one object, its names in any order
    ["call", [["stock"], { celsius: -20, label: "fish" }], "-20"],
    ["get", ["freezer"], '{"celsius":-20,"label":"fish"}'],
    ["call", [["stock"], { label: "cod", celsius: -21 }], "-21"],
    // and payloads that it does not accept, for which it is not run
    ["call", [["stock"], { celsius: 1 }], misfit], // a name missing
    ["call", [["stock"], { celsius: 1, label: "x", more: 2 }], misfit], // one name too many
    ["call", [["stock"], { celsius: 1, name: "x" }], misfit], // another name
    ["call", [["stock"], { celsius: "1", label: "x" }], misfit], // a value of another type
    ["call", [["stock"], [1, "x"]], misfit],
    ["call", [["stock"], null], misfit],
    ["call", [["stock"]], misfit],
    ["get", ["freezer"], '{"celsius":-21,"label":"cod"}'],
    // a function that declares no input is run with none, and returns nothing
    ["call", [["defrost"], 5], "nothing"],
    ["get", ["freezer", "celsius"], "4"],
    ["call", [["defrost"]], "nothing"],
    ["call", [["chime"]], "nothing"], // with no output, its return value is ignored
    ["call", [["mix"], 50], "nothing"],
    ["call", [["mix"], "50"], misfit],
    // a function that throws: the error that it threw
    ["call", [["fail"], 0], "Error: the motor is busy"],
    ["call", [["fail"], 1], "denied: locked by the owner"],
    ["call", [["fail"], 2], "timeout"],
  ]);
  check("a function with no input receives undefined as its input, even when a payload was sent", handed.length === 2 && handed.every((input) => input === undefined));
});

await group("the rules: store", async () => {
  lab.store.freezer.celsius = -30;
  lab.store.led = false;
  await ask(by(lab), [["get", ["freezer"], '{"celsius":-30,"label":"cod"}'], ["get", ["led"], "false"]]);
  check("what the application assigns is not passed to `set`", pins.join() === "true");
  check("an object of the store is an object of values, recursively", JSON.stringify(lab.store.freezer) === '{"celsius":-30,"label":"cod"}');
});

// ── the type `any`: whatever a payload can carry, stored and passed along as one value ──

let settings: unknown = { mode: "eco" }; // the application's own variable, behind `get` and `set`
const settled: unknown[] = []; // what the `set` of settings accepted
const echoed: unknown[][] = []; // what `echo` was called with, call by call

const loose = createSpace({
  id: "loose",
  properties: {
    doc: createAny({ value: { title: "notes", tags: ["a", "b"] }, writable: true, description: "anything, set as a whole" }),
    blank: createAny(),
    settings: createAny({
      writable: true,
      get: () => settings,
      set: (value) => {
        if (typeof value !== "object") throw new Error("settings are a record");
        settled.push(value);
        settings = value;
      },
    }),
    box: createObject({ list: createAny({ value: [1, [2, 3]], unit: "°C" }), count: createNumber({ value: 2 }) }),
    echo: createFunction({
      input: createAny(),
      output: createAny(),
      call: (payload: unknown) => {
        echoed.push(payload === undefined ? [] : [payload]);
        return payload;
      },
    }),
    pair: createFunction({ input: { name: createString(), extra: createAny() }, output: createAny(), call: ({ name, extra }) => [name, extra] }),
    hush: createFunction({ input: createAny(), output: createAny(), call: () => {} }),
  },
});

const looseSchema =
  '{"type":"object","children":[{"key":"doc","type":"any","meta":{"description":"anything, set as a whole","writable":true}},' +
  '{"key":"blank","type":"any"},{"key":"settings","type":"any","meta":{"writable":true}},' +
  '{"key":"box","type":"object","children":[{"key":"list","type":"any","meta":{"unit":"°C"}},{"key":"count","type":"number"}]},' +
  '{"key":"echo","type":"function","meta":{"input":{"type":"any"},"output":{"type":"any"}}},' +
  '{"key":"pair","type":"function","meta":{"input":{"type":"object","children":[{"key":"name","type":"string"},{"key":"extra","type":"any"}]},' +
  '"output":{"type":"any"}}},{"key":"hush","type":"function","meta":{"input":{"type":"any"},"output":{"type":"any"}}}]}';

await group("the type any: the schema, and get", async () => {
  check("a value of the type any with no `value` starts at null", loose.store.blank === null);
  await ask(by(loose), [
    ["schema", undefined, looseSchema], // its description, unit and writable, as a number has them, and no children
    // in an object's map of values, each appears under its name, unchanged
    ["get", [], '{"doc":{"title":"notes","tags":["a","b"]},"blank":null,"settings":{"mode":"eco"},"box":{"list":[1,[2,3]],"count":2}}'],
    ["get", ["box"], '{"list":[1,[2,3]],"count":2}'],
    ["get", ["doc"], '{"title":"notes","tags":["a","b"]}'], // as a whole
    ["get", ["blank"], "null"],
    // a path does not go into it
    ["get", ["doc", "title"], "unknown"],
    ["get", ["doc", "tags", "0"], "unknown"],
    ["get", ["box", "list", "0"], "unknown"],
  ]);
});

await group("the type any: set, as a whole", async () => {
  await ask(by(loose), [
    ["set", [["doc"], [1, "two", { three: [3] }, null, true]], "nothing"], // a list
    ["get", ["doc"], '[1,"two",{"three":[3]},null,true]'],
    ["set", [["doc"], "a text"], "nothing"],
    ["get", ["doc"], '"a text"'],
    ["set", [["doc"], -2.5], "nothing"],
    ["get", ["doc"], "-2.5"],
    ["set", [["doc"], null], "nothing"],
    ["get", ["doc"], "null"],
    ["set", [["doc"], { title: "again", tags: [] }], "nothing"], // a record
    ["get", ["doc"], '{"title":"again","tags":[]}'],
    // the application's own `get` and `set`
    ["get", ["settings"], '{"mode":"eco"}'],
    ["set", [["settings"], { mode: "away", days: [6, 7] }], "nothing"],
    ["get", ["settings"], '{"mode":"away","days":[6,7]}'],
    ["set", [["settings"], "off"], "Error: settings are a record"], // rejected by its `set`, with the thrown error
    ["get", ["settings"], '{"mode":"away","days":[6,7]}'],
    // what may not be set, and a path into it
    ["set", [["blank"], { a: 1 }], "denied"], // not writable
    ["set", [["box", "list"], []], "denied"],
    ["set", [["doc", "title"], "x"], "unknown"],
  ]);
  check("the `set` of settings was called with the record that was set, and settings is not in store", JSON.stringify(settled) === '[{"mode":"away","days":[6,7]}]' && !("settings" in loose.store));
});

await group("the type any: call", async () => {
  await ask(by(loose), [
    // `any` alone: whatever was sent, and also no payload
    ["call", [["echo"], { a: [1, { b: null }] }], '{"a":[1,{"b":null}]}'],
    ["call", [["echo"], [1, 2]], "[1,2]"],
    ["call", [["echo"], "text"], '"text"'],
    ["call", [["echo"], null], "null"],
    ["call", [["echo"]], "nothing"], // called with no argument, and returns nothing
    // `any` among values by name: each name once and nothing else, and anything under that name
    ["call", [["pair"], { name: "alice", extra: { born: 1990 } }], '["alice",{"born":1990}]'],
    ["call", [["pair"], { extra: null, name: "bob" }], '["bob",null]'],
    ["call", [["pair"], { name: "alice" }], misfit], // a name missing
    ["call", [["pair"], { name: "alice", extra: 1, more: 2 }], misfit], // one name too many
    ["call", [["pair"], { name: 5, extra: 1 }], misfit], // a value of another type
    ["call", [["pair"]], misfit],
    // `output` of `any`: a function that returns nothing results in nothing
    ["call", [["hush"], { a: 1 }], "nothing"],
  ]);
  check("echo received each payload unchanged, and nothing when none was sent", JSON.stringify(echoed) === '[[{"a":[1,{"b":null}]}],[[1,2]],["text"],[null],[]]');
});

await group("the type any: store", async () => {
  check("store contains each value of the type any that has no `get`, unchanged", Object.keys(loose.store).join() === "doc,blank,box" && JSON.stringify(loose.store.doc) === '{"title":"again","tags":[]}');
  loose.store.doc = ["set", "by", "the program"];
  await ask(by(loose), [["get", ["doc"], '["set","by","the program"]']]);
});

// ── arrays: lists of values of one shape, stored and passed along as a whole, every element checked ──

const shelf = createSpace({
  id: "shelf",
  properties: {
    scores: createArray({ of: createNumber({ unit: "pt", description: "one score", writable: true }), writable: true, description: "the scores so far" }),
    books: createArray({ of: { title: createString(), year: createNumber() }, value: [{ title: "Solaris", year: 1961 }], writable: true }),
    tags: createArray({ of: createString() }),
    grid: createArray({ of: createArray({ of: createNumber() }), value: [[1, 2], [3]], writable: true }),
    box: createObject({ flags: createArray({ of: createBoolean(), value: [true] }), count: createNumber({ value: 1 }) }),
    sum: createFunction({ input: createArray({ of: createNumber() }), output: createNumber(), call: (numbers) => numbers.reduce((total, number) => total + number, 0) }),
    titles: createFunction({
      input: { books: createArray({ of: { title: createString(), year: createNumber() } }), from: createNumber() },
      output: createArray({ of: createString() }),
      call: ({ books, from }) => books.filter((book) => book.year >= from).map((book) => book.title),
    }),
    words: createFunction({ input: createString(), output: createArray({ of: createString() }), call: (text) => text.split(" ") }),
  },
});

const shelfSchema =
  '{"type":"object","children":[{"key":"scores","type":"array","meta":{"description":"the scores so far","writable":true},' +
  '"of":{"type":"number","meta":{"description":"one score","unit":"pt"}}},' +
  '{"key":"books","type":"array","meta":{"writable":true},"of":{"type":"object","children":[{"key":"title","type":"string"},{"key":"year","type":"number"}]}},' +
  '{"key":"tags","type":"array","of":{"type":"string"}},{"key":"grid","type":"array","meta":{"writable":true},"of":{"type":"array","of":{"type":"number"}}},' +
  '{"key":"box","type":"object","children":[{"key":"flags","type":"array","of":{"type":"boolean"}},{"key":"count","type":"number"}]},' +
  '{"key":"sum","type":"function","meta":{"input":{"type":"array","of":{"type":"number"}},"output":{"type":"number"}}},' +
  '{"key":"titles","type":"function","meta":{"input":{"type":"object","children":[{"key":"books","type":"array","of":{"type":"object","children":' +
  '[{"key":"title","type":"string"},{"key":"year","type":"number"}]}},{"key":"from","type":"number"}]},"output":{"type":"array","of":{"type":"string"}}}},' +
  '{"key":"words","type":"function","meta":{"input":{"type":"string"},"output":{"type":"array","of":{"type":"string"}}}}]}';

await group("arrays: the schema, the initial values, and get", async () => {
  check(
    "an array with no `value` starts with its own empty list",
    JSON.stringify([shelf.store.scores, shelf.store.tags]) === "[[],[]]" && (shelf.store.scores as unknown[]) !== shelf.store.tags,
  );
  await ask(by(shelf), [
    ["schema", undefined, shelfSchema], // `of` is the node of one element: no key, and no `writable`
    // in an object's map of values, each appears under its name, unchanged
    ["get", [], '{"scores":[],"books":[{"title":"Solaris","year":1961}],"tags":[],"grid":[[1,2],[3]],"box":{"flags":[true],"count":1}}'],
    ["get", ["box"], '{"flags":[true],"count":1}'],
    ["get", ["books"], '[{"title":"Solaris","year":1961}]'], // as a whole
    // a path does not go into it
    ["get", ["books", "0"], "unknown"],
    ["get", ["grid", "0", "0"], "unknown"],
    ["get", ["box", "flags", "0"], "unknown"],
  ]);
});

await group("arrays: set as a whole, when every element matches `of`", async () => {
  await ask(by(shelf), [
    ["set", [["scores"], [1, 2.5, -3]], "nothing"],
    ["get", ["scores"], "[1,2.5,-3]"],
    ["set", [["books"], [{ title: "Dune", year: 1965 }, { year: 1969, title: "Ubik" }]], "nothing"], // the names of an element in any order
    ["get", ["books"], '[{"title":"Dune","year":1965},{"year":1969,"title":"Ubik"}]'],
    ["set", [["grid"], [[1], [], [2, 3]]], "nothing"], // an array of arrays
    ["get", ["grid"], "[[1],[],[2,3]]"],
    ["set", [["scores"], []], "nothing"],
    // an element that does not match `of`
    ["set", [["scores"], [1, "2"]], "failed"],
    ["set", [["scores"], [1, NaN]], "failed"], // a number must be finite
    ["set", [["scores"], [null]], "failed"],
    ["set", [["books"], [{ title: "Dune" }]], "failed"], // a name missing
    ["set", [["books"], [{ title: "Dune", year: 1965, more: 1 }]], "failed"], // one name too many
    ["set", [["books"], [["Dune", 1965]]], "failed"],
    ["set", [["grid"], [1, 2]], "failed"], // an element of an array of arrays is an array
    ["set", [["grid"], [[1], ["2"]]], "failed"],
    // a value that is not an array
    ["set", [["scores"], 5], "failed"],
    ["set", [["scores"], "1,2"], "failed"],
    ["set", [["scores"], { 0: 1, length: 1 }], "failed"],
    ["set", [["scores"], null], "failed"],
    ["get", ["scores"], "[]"], // and the stored value stays
    // what may not be set, and a path into it
    ["set", [["tags"], ["a"]], "denied"], // not writable
    ["set", [["scores", "0"], 1], "unknown"],
  ]);
});

await group("arrays: in a function, as `input` alone, among values by name, and as `output`", async () => {
  await ask(by(shelf), [
    ["call", [["sum"], [1, 2, 3]], "6"],
    ["call", [["sum"], []], "0"],
    ["call", [["sum"], [1, "2"]], misfit],
    ["call", [["sum"], 1], misfit],
    ["call", [["sum"]], misfit],
    ["call", [["titles"], { books: [{ title: "Solaris", year: 1961 }, { title: "Dune", year: 1965 }], from: 1962 }], '["Dune"]'],
    ["call", [["titles"], { from: 1962, books: [] }], "[]"],
    ["call", [["titles"], { books: [{ title: "Dune" }], from: 1962 }], misfit],
    ["call", [["titles"], { books: { title: "Dune", year: 1965 }, from: 1962 }], misfit],
    ["call", [["words"], "a list of strings"], '["a","list","of","strings"]'],
  ]);
});

await group("arrays: store", async () => {
  check(
    "store contains each array that has no `get`, and one in an object",
    Object.keys(shelf.store).join() === "scores,books,tags,grid,box" && JSON.stringify(shelf.store.box) === '{"flags":[true],"count":1}',
  );
  shelf.store.scores = [7, 8];
  shelf.store.box.flags = [false, true];
  await ask(by(shelf), [
    ["get", ["scores"], "[7,8]"],
    ["get", ["box", "flags"], "[false,true]"],
  ]);
});

// ── custom types: the schema reports the custom type name, and the space treats the value as one of `any` ──

type Card = { title: string; lines: string[] };
let badge: unknown = "gold"; // the application's own variable, behind `get` and `set`

const desk = createSpace({
  id: "desk",
  properties: {
    color: createCustom<string>({ type: "color", value: "#ff8800", writable: true, unit: "hex", description: "the colour of the lamp" }),
    card: createCustom<Card>({ type: "card", value: { title: "Hall", lines: ["18 °C"] } }),
    blank: createCustom({ type: "x-blank" }),
    badge: createCustom({ type: "badge", writable: true, get: () => badge, set: (value) => void (badge = value) }),
    box: createObject({ dot: createCustom<string>({ type: "color", value: "#000000", writable: true }) }),
    palette: createArray({ of: createCustom<string>({ type: "color" }), value: ["#fff"], writable: true }),
    mix: createFunction({
      input: { one: createCustom<string>({ type: "color" }), other: createCustom<string>({ type: "color" }) },
      output: createCustom<string>({ type: "color", description: "the two mixed" }),
      call: ({ one, other }) => `${one}+${other}`,
    }),
    show: createFunction({ input: createCustom<Card>({ type: "card" }), output: createString(), call: (card) => card.title }),
  },
});

const deskSchema =
  '{"type":"object","children":[{"key":"color","type":"color","meta":{"description":"the colour of the lamp","unit":"hex","writable":true}},' +
  '{"key":"card","type":"card"},{"key":"blank","type":"x-blank"},{"key":"badge","type":"badge","meta":{"writable":true}},' +
  '{"key":"box","type":"object","children":[{"key":"dot","type":"color","meta":{"writable":true}}]},' +
  '{"key":"palette","type":"array","meta":{"writable":true},"of":{"type":"color"}},' +
  '{"key":"mix","type":"function","meta":{"input":{"type":"object","children":[{"key":"one","type":"color"},{"key":"other","type":"color"}]},' +
  '"output":{"type":"color","meta":{"description":"the two mixed"}}}},' +
  '{"key":"show","type":"function","meta":{"input":{"type":"card"},"output":{"type":"string"}}}]}';

await group("custom types: the schema reports the type name, and the value is treated as one of the type any", async () => {
  check("with no `value` it starts at null", desk.store.blank === null);
  await ask(by(desk), [
    ["schema", undefined, deskSchema], // the custom name as the type, at a property, under `of`, `input` and `output`
    ["get", [], '{"color":"#ff8800","card":{"title":"Hall","lines":["18 °C"]},"blank":null,"badge":"gold","box":{"dot":"#000000"},"palette":["#fff"]}'],
    ["get", ["card"], '{"title":"Hall","lines":["18 °C"]}'], // as a whole
    ["get", ["card", "title"], "unknown"], // a path does not go into it
    // nothing checks the value: whatever a payload can carry is accepted
    ["set", [["color"], "#00ff00"], "nothing"],
    ["set", [["color"], 7], "nothing"],
    ["get", ["color"], "7"],
    ["set", [["color"], { r: 1, g: [2] }], "nothing"],
    ["get", ["color"], '{"r":1,"g":[2]}'],
    ["set", [["box", "dot"], "#111111"], "nothing"],
    ["get", ["box"], '{"dot":"#111111"}'],
    ["set", [["card"], { title: "x", lines: [] }], "denied"], // not writable
    // the application's own `get` and `set`
    ["set", [["badge"], "silver"], "nothing"],
    ["get", ["badge"], '"silver"'],
    // as the `of` of an array, and in a function
    ["set", [["palette"], ["#000", 5, null]], "nothing"],
    ["get", ["palette"], '["#000",5,null]'],
    ["call", [["mix"], { one: "red", other: "blue" }], '"red+blue"'],
    ["call", [["mix"], { one: "red" }], misfit], // a name missing
    ["call", [["show"], { title: "Hall", lines: [] }], '"Hall"'],
  ]);
  desk.store.color = "#123456";
  check("store contains it, and the application assigns it as a whole", Object.keys(desk.store).join() === "color,card,blank,box,palette" && (await desk.actions.get(["color"])) === "#123456");
});

await group("custom types: the name of a built-in type, the empty string and anything that is not a string are invalid arguments", async () => {
  for (const word of ["number", "string", "boolean", "any", "array", "function", "object", "", 5, undefined, null]) {
    let thrown: unknown;
    try {
      createCustom({ type: word as string });
    } catch (error) {
      thrown = error;
    }
    check(`createCustom({ type: ${JSON.stringify(word) ?? "undefined"} }) throws a TypeError`, thrown instanceof TypeError);
  }
  let none: unknown;
  try {
    (createCustom as (options?: unknown) => unknown)();
  } catch (error) {
    none = error;
  }
  check("createCustom with no options throws a TypeError", none instanceof TypeError);
});

// ── observe: who is notified of a change, with stubs for the callers that the portals core passes to an action ──

/** A stub for a caller: its connection, and each notification that it was called with, as the action and the payload
 * as JSON. Each call returns what `answer` returns. */
const observer = (connection: string, answer: () => Promise<unknown> = async () => undefined) => {
  const told: string[] = [];
  const call = (action: string, payload: unknown): Promise<unknown> => {
    told.push(`${action} ${JSON.stringify(payload)}`);
    return answer();
  };
  return { connection, told, call };
};

let pressure = 1013; // the application's own variable, behind `get`
let fan = 0; // the application's own variable, behind `get` and `set`

const house = createSpace({
  id: "house",
  properties: {
    celsius: createNumber({
      value: 20,
      writable: true,
      set: (degrees) => {
        if (degrees > 40) throw new Error("too hot");
      },
    }),
    limits: createObject({ low: createNumber({ value: 5, writable: true }), high: createNumber({ value: 30, writable: true }) }),
    pressure: createNumber({ unit: "hPa", get: () => pressure }),
    fan: createNumber({
      writable: true,
      get: () => fan,
      set: (speed) => {
        fan = speed;
      },
    }),
    guests: createArray({ of: createString() }),
    notes: createAny<{ text: string }>({ value: { text: "" } }),
    ring: createFunction({ call: () => {} }),
  },
});

await group("observe: the forms of the payload, and the refusals", async () => {
  const alice = observer("alice");
  await ask(by(house, alice), [
    ["observe", [["celsius"]], "nothing"],
    ["observe", [["celsius"], false], "nothing"], // [path, false] is [path]
    ["observe", [["celsius"], true], "nothing"], // stops
    ["observe", [["celsius"], true], "nothing"], // stopping what is not observed does nothing
    ["observe", [[]], "nothing"], // the whole space
    ["observe", [[], true], "nothing"],
    ["observe", [["limits", "high"]], "nothing"],
    ["observe", [["limits", "high"], true], "nothing"],
    // nothing at the path, or a payload of another form
    ["observe", [["nothing"]], "unknown"],
    ["observe", [["celsius", "more"]], "unknown"],
    ["observe", [["guests", "0"]], "unknown"], // a path does not go into an array
    ["observe", [["limits", 5]], "unknown"],
    ["observe", [["celsius"], 1], "unknown"],
    ["observe", [["celsius"], "true"], "unknown"],
    ["observe", [["celsius"], true, 1], "unknown"],
    ["observe", [], "unknown"],
    ["observe", ["celsius"], "unknown"],
    ["observe", undefined, "unknown"],
    ["observe", { path: ["celsius"] }, "unknown"],
    // a function has no value
    ["observe", [["ring"]], "denied"],
    ["observe", [["ring"], true], "denied"],
  ]);
  house.store.celsius = 21;
  house.store.limits.high = 31;
  check("alice started [celsius] twice and stopped it once, and stopped the rest: she is notified of nothing", alice.told.length === 0);
});

await group("observe: notified after a set, an assignment through store, and `changed`, with the path that changed", async () => {
  const bob = observer("bob");
  const paths = [["celsius"], ["limits"], ["pressure"], ["fan"], ["guests"], ["notes"]];
  for (const path of paths) await by(house, bob)("observe", [path]);
  await ask(by(house), [
    ["set", [["celsius"], 22], "nothing"], // a successful set by a visitor
    ["set", [["celsius"], 99], "Error: too hot"], // and not one that was rejected
    ["set", [["celsius"], "warm"], "failed"],
    ["set", [["fan"], 3], "nothing"], // a value with `get` and `set`: the space stores nothing, and still notifies
  ]);
  house.store.celsius = 22; // an assignment through `store` of the current value: still a change
  house.store.limits.high = 35; // inside an object
  pressure = 1000;
  house.changed(["pressure"]); // the application reports it: a value with a `get`
  house.store.guests.push("alice");
  house.changed(["guests"]); // a stored array changed in place
  house.store.notes.text = "hello";
  house.changed(["notes"]); // a stored value of the type `any` changed in place
  check(
    "bob is notified of each, with the path that changed and never the value",
    bob.told.join(" | ") ===
      'changed ["celsius"] | changed ["fan"] | changed ["celsius"] | changed ["limits","high"] | changed ["pressure"] | changed ["guests"] | changed ["notes"]',
  );
  for (const path of paths) await by(house, bob)("observe", [path, true]);
});

await group("observe: who is notified: at the path, above it and under it, and not beside it", async () => {
  const everything = observer("everything");
  const limits = observer("limits");
  const high = observer("high");
  const low = observer("low");
  const celsius = observer("celsius");
  const observers: [ReturnType<typeof observer>, Path][] = [[everything, []], [limits, ["limits"]], [high, ["limits", "high"]], [low, ["limits", "low"]], [celsius, ["celsius"]]];
  for (const [one, path] of observers) await by(house, one)("observe", [path]);
  const counts = (): string => observers.map(([one]) => `${one.connection} ${one.told.length}`).join(", ");
  house.store.limits.high = 31;
  check("a change at [limits, high]: its observer and those above it are notified, and not those beside it", counts() === "everything 1, limits 1, high 1, low 0, celsius 0");
  house.changed(["limits"]);
  check("a change at [limits]: those under it are notified too", counts() === "everything 2, limits 2, high 2, low 1, celsius 0");
  house.changed([]);
  check("a change at []: every observer", counts() === "everything 3, limits 3, high 3, low 2, celsius 1");
  check("each notification carries the path that changed", high.told.join(" | ") === 'changed ["limits","high"] | changed ["limits"] | changed []');
  for (const [one, path] of observers) await by(house, one)("observe", [path, true]);
});

await group("observe: twice is once, stop, two observers, and the one that set", async () => {
  const carol = observer("carol");
  const dave = observer("dave");
  await ask(by(house, carol), [
    ["observe", [["celsius"]], "nothing"],
    ["observe", [["celsius"]], "nothing"],
    ["observe", [[]], "nothing"],
  ]);
  await by(house, dave)("observe", [["celsius"]]);
  house.store.celsius = 23;
  check("carol observes [celsius] twice and the space too, and is notified once; so is dave", carol.told.length === 1 && dave.told.length === 1);
  await by(house, carol)("observe", [["celsius"], true]);
  house.store.celsius = 24;
  check("carol stopped [celsius], and is still notified through []", carol.told.length === 2);
  await by(house, carol)("observe", [[], true]);
  house.store.celsius = 25;
  check("carol stopped both, and is not notified any more; dave still is", carol.told.length === 2 && dave.told.length === 3);
  await ask(by(house, dave), [["set", [["celsius"], 26], "nothing"]]); // dave sets it
  check("the one that set it is notified too", dave.told.length === 4 && dave.told[3] === 'changed ["celsius"]');
  await by(house, dave)("observe", [["celsius"], true]);
});

await group("observe: an observer that is gone, or has no `changed`, is removed, and other responses are ignored", async () => {
  let unhandled = 0;
  const count = (): void => void unhandled++;
  process.on("unhandledRejection", count);
  const refusing = (thrown: Error) => async () => {
    throw thrown;
  };
  const erin = observer("erin", refusing(new PortalError("gone", "the connection is closed")));
  const frank = observer("frank", refusing(new PortalError("unknown", "no such action")));
  const grace = observer("grace", refusing(new PortalError("failed", "busy")));
  const heidi = observer("heidi", refusing(new Error("not a core error")));
  const ivan = observer("ivan", () => new Promise(() => {})); // never settles
  const all = [erin, frank, grace, heidi, ivan];
  for (const one of all) await by(house, one)("observe", [["limits"]]);
  const set = watch(by(house)("set", [["limits", "low"], 4]));
  await tick();
  check("nothing waits for a notification: the set returns while ivan has not replied to the notification", set.done && set.code === undefined);
  house.store.limits.low = 3;
  await tick();
  check(
    "erin, gone, and frank, with no `changed`, were notified once and are removed; grace, heidi and ivan are still notified",
    all.map((one) => one.told.length).join() === "1,1,2,2,2",
  );
  await tick(250);
  process.off("unhandledRejection", count);
  check("none of them is called again for the same change, whatever its error, and no rejection is left behind", unhandled === 0 && all.map((one) => one.told.length).join() === "1,1,2,2,2");
  for (const one of [grace, heidi, ivan]) await by(house, one)("observe", [["limits"], true]);
});

await group("observe: a caller that cannot queue a call, as the portals core rejects it at its limit", async () => {
  let full = true;
  const tried: string[] = []; // every call of `changed`
  const told: string[] = []; // those that were queued
  const judy = {
    connection: "judy",
    call: async (_action: string, path: unknown): Promise<unknown> => {
      tried.push(JSON.stringify(path));
      if (full) throw new PortalError("failed", "too many waiting calls or replies");
      return told.push(JSON.stringify(path));
    },
  };
  await by(house, judy)("observe", [["limits"]]);
  await by(house, judy)("observe", [["celsius"]]);
  for (const degrees of [1, 2, 3]) house.store.limits.low = degrees;
  house.store.celsius = 27;
  await tick(650);
  const waited = tried.length > 4 && tried.length < 8 && told.length === 0; // retried after 100 and 300 milliseconds
  await by(house, judy)("observe", [["celsius"], true]); // the change at [celsius] is late, and no longer observed
  full = false;
  /** Waits until no timer runs, for at most 10 seconds, and returns whether that is so. */
  const idle = async (): Promise<boolean> => {
    const running = (): boolean => process.getActiveResourcesInfo().includes("Timeout");
    for (let round = 0; running() && round < 1000; round++) await tick(10);
    return !running();
  };
  const ended = await idle();
  check("it is called again, less and less often, and then once for each change that it still observes", waited && told.join() === '["limits","low"],["limits","low"],["limits","low"]');
  check("and after that no timer runs", ended);

  /** Changes [limits, low] while judy cannot queue a call. */
  const refuse = async (degrees: number): Promise<void> => {
    full = true;
    house.store.limits.low = degrees;
    await tick();
    full = false;
  };
  await refuse(4);
  await idle();
  check("a later change that cannot be queued is delivered too", told.length === 4);

  await refuse(5);
  house.onClose({ connection: "judy" });
  const last = tried.length;
  house.store.limits.low = 6;
  check("onClose removes the observer of a connection: it is not called for a change that is late, nor for a new one, and no timer runs", (await idle()) && tried.length === last);
});

await group("changed: a path that leads to no property is an invalid argument", async () => {
  const lines: [path: unknown, expected: string][] = [
    [["nothing"], 'TypeError: ["nothing"] does not lead to a property'],
    [["guests", "0"], 'TypeError: ["guests","0"] does not lead to a property'], // a path does not go into an array
    [["limits", "middle"], 'TypeError: ["limits","middle"] does not lead to a property'],
    ["celsius", 'TypeError: "celsius" does not lead to a property'],
    [undefined, "TypeError: undefined does not lead to a property"],
    [["limits"], "nothing"], // an object
    [[], "nothing"], // the space itself
  ];
  for (const [path, expected] of lines) {
    let came = "nothing";
    try {
      house.changed(path as Path);
    } catch (thrown) {
      came = thrown instanceof Error ? `${thrown.name}: ${thrown.message}` : String(thrown);
    }
    check(`changed(${JSON.stringify(path)})  ->  ${expected}${came === expected ? "" : `, but it came to ${came}`}`, came === expected);
  }
});

await group("a function receives the caller: the second argument of the `call` action", async () => {
  const seen: unknown[][] = []; // what each function was called with, call by call
  const desk = createSpace({
    id: "desk",
    properties: {
      plain: createFunction({ call: (...given: unknown[]) => void seen.push(given) }),
      taking: createFunction({ input: createNumber(), call: (...given: unknown[]) => void seen.push(given) }),
    },
  });
  const caller: Caller = { connection: "c1", who: "alice", call: (async () => undefined) as Caller["call"], close: () => {} };
  await desk.actions.call([["plain"]], caller);
  await desk.actions.call([["plain"], 7], caller);
  await desk.actions.call([["taking"], 3], caller);
  await desk.actions.call([["plain"]]);
  check("with no input, it receives undefined and then the caller", seen[0].length === 2 && seen[0][0] === undefined && seen[0][1] === caller);
  check("with no input, a payload that was sent is still ignored", seen[1].length === 2 && seen[1][0] === undefined && seen[1][1] === caller);
  check("with an input, it receives the input and then the caller", seen[2].length === 2 && seen[2][0] === 3 && seen[2][1] === caller);
  check("when the action is called with no caller, the function receives undefined for it", seen[3].length === 2 && seen[3][1] === undefined);
});

finish();
