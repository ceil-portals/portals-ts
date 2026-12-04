// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The env by itself: its four actions called as plain functions, every answer and every refusal, and `store`, the
// program's own view of what the env keeps. Each table is asked in its order, so a set shows in the gets after it.
//
//   node tests/alone.ts

import { PortalError } from "../../core/src/index.ts";
import { check, finish, group, tick } from "../../core/tests/support/harness.ts";
import { createAny, createBoolean, createEnv, createFunction, createNumber, createObject, createString, type Env, type EnvActions } from "../src/index.ts";
import { ask, misfit } from "./support/ask.ts";

/** Calls the actions of an env by itself, as plain functions. */
const by = (env: Env) => (action: string, payload: unknown) => (env.actions[action as keyof EnvActions] as (payload: unknown) => Promise<unknown>)(payload);

// ── the thermostat of the example, with an uptime that counts how often it is asked ──

let sets = 0; // how often the `set` of `target` ran
let readings = 0; // how often `uptime` was asked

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
        sets++;
        const { low, high } = thermostat.store.limits;
        if (degrees < low || degrees > high) throw new Error("outside the limits");
      },
    }),
    name: createString({ value: "hall", writable: true, description: "what this thermostat is called" }),
    limits: createObject({
      low: createNumber({ value: 5, unit: "°C", writable: true }),
      high: createNumber({ value: 30, unit: "°C", writable: true }),
    }),
    uptime: createNumber({ unit: "s", description: "seconds since it started", get: () => ++readings }),
    nudge: createFunction({
      description: "moves the target up, and gives the new target",
      input: createNumber({ unit: "°C", description: "the degrees to move up by" }),
      output: createNumber({ unit: "°C", description: "the new target" }),
      call: (degrees): number => (thermostat.store.target += degrees),
    }),
  },
});

await group("the thermostat: get", async () => {
  check("the env is what expose takes: its id, its description and its type", thermostat.id === "thermostat" && thermostat.description === "a thermostat" && thermostat.type === "env");
  check("store holds the first values, and no `set` ran for them", JSON.stringify(thermostat.store) === '{"celsius":18,"target":21,"name":"hall","limits":{"low":5,"high":30}}' && sets === 0);
  await ask(by(thermostat), [
    ["get", [], '{"celsius":18,"target":21,"name":"hall","limits":{"low":5,"high":30},"uptime":1}'],
    ["get", ["uptime"], "2"], // asked each time it is read
    ["get", ["celsius"], "18"],
    ["get", ["name"], '"hall"'],
    ["get", ["limits"], '{"low":5,"high":30}'],
    ["get", ["limits", "high"], "30"],
    // what is not there, or has no value
    ["get", ["nothing"], "unknown"],
    ["get", ["limit"], "unknown"], // a name is compared whole
    ["get", ["celsius", "more"], "unknown"], // a name past a value
    ["get", ["nudge", "input"], "unknown"],
    ["get", ["constructor"], "unknown"], // a name that a plain object would inherit
    ["get", ["__proto__"], "unknown"],
    ["get", ["nudge"], "denied"], // a function has no value
    // a path that is not a list of texts
    ["get", undefined, "unknown"],
    ["get", "celsius", "unknown"],
    ["get", ["limits", 5], "unknown"],
    ["get", { path: ["celsius"] }, "unknown"],
    ["get", null, "unknown"],
  ]);
  check("uptime was asked once for each read, and is not in store", readings === 2 && !("uptime" in thermostat.store));
});

await group("the thermostat: set", async () => {
  await ask(by(thermostat), [
    ["set", [["target"], 25], "nothing"],
    ["get", ["target"], "25"],
    ["set", [["target"], 99], "Error: outside the limits"], // refused by its `set`, with what it threw
    ["get", ["target"], "25"], // and what is kept stays
    ["set", [["name"], "attic"], "nothing"], // a text with no `set`: the env keeps it
    ["get", ["name"], '"attic"'],
    ["set", [["limits", "low"], 10], "nothing"],
    ["set", [["target"], 8], "Error: outside the limits"], // the limits as they were set
    // what cannot be set
    ["set", [["celsius"], 20], "denied"], // not writable
    ["set", [["uptime"], 1], "denied"], // a `get` and no `set`: no place for the value
    ["set", [["limits"], { low: 1, high: 2 }], "denied"], // an object is not set as a whole
    ["set", [[], 1], "denied"], // nor the env itself
    ["set", [["nudge"], 1], "denied"], // a function has no value
    ["set", [["nothing"], 1], "unknown"],
    // a value of another type is not taken
    ["set", [["target"], "warm"], "failed"],
    ["set", [["target"], Infinity], "failed"], // a number is finite
    ["set", [["target"], NaN], "failed"],
    ["set", [["target"], null], "failed"],
    ["set", [["name"], 5], "failed"],
    ["get", ["target"], "25"],
    // payloads of another form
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
    ["call", [["nudge"]], misfit], // it takes a number, and none came
    ["call", [["nudge"], "2"], misfit],
    ["call", [["nudge"], null], misfit],
    ["call", [["celsius"], 1], "denied"], // only a function is called
    ["call", [[]], "denied"],
    ["call", [["nothing"]], "unknown"],
    // payloads of another form
    ["call", undefined, "unknown"],
    ["call", ["nudge"], "unknown"],
    ["call", [["nudge"], 1, 2], "unknown"],
    ["call", [], "unknown"],
  ]);
  const [schema, again] = [await thermostat.actions.schema(), await (thermostat.actions.schema as (payload: unknown) => Promise<unknown>)("anything")];
  check("schema: a payload is not read", JSON.stringify(schema) === JSON.stringify(again));
});

await group("the thermostat: store", async () => {
  check("store reads what a set from the other side left", thermostat.store.name === "attic" && thermostat.store.target === 27 && thermostat.store.limits.low === 10);
  thermostat.store.celsius += 1;
  thermostat.store.target = 99;
  thermostat.store.limits.high = 40;
  await ask(by(thermostat), [["get", [], '{"celsius":19,"target":99,"name":"attic","limits":{"low":10,"high":40},"uptime":3}']]);
  check("what the program assigns is what the other side reads, and it does not pass `set`", sets === 3);
});

// ── the rules: what is kept, what can be set, and what functions take and give ──

let level = 3; // the program's own, behind `get`
const pins: boolean[] = []; // what the `set` of led was handed
let handed = -1; // how many arguments `defrost` was handed

const lab = createEnv({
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
      call: (...given: unknown[]) => {
        handed = given.length;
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

await group("the rules: what is kept, and the schema", async () => {
  check("a value with no `value` starts at 0, the empty text or false", lab.store.count === 0 && lab.store.lit === false && lab.store.note === "");
  check("store holds each value that has no `get`, and each object; not a value with `get`, nor a function", Object.keys(lab.store).join() === "count,lit,note,quiet,led,slow,freezer");
  check("no `set` ran for the first values", pins.length === 0);
  await ask(by(lab), [
    ["schema", undefined, labSchema], // a node says `writable` only where a value can be set; what a function takes says no `writable`
    ["get", [], '{"count":0,"lit":false,"note":"","level":3,"shown":3,"quiet":false,"led":false,"slow":0,"later":"later","freezer":{"celsius":-18,"label":"peas"}}'],
    ["get", ["later"], '"later"'], // a `get` that gives a promise
  ]);
});

await group("the rules: set", async () => {
  await ask(by(lab), [
    ["set", [["level"], 9], "nothing"], // to its `set`: the env keeps nothing
    ["get", ["shown"], "9"],
    ["set", [["shown"], 1], "denied"], // a `get` and no `set`: nowhere for it to go, writable or not
    ["set", [["quiet"], true], "denied"], // a `set`, but not writable
    ["set", [["count"], 1], "denied"],
    ["set", [["led"], true], "nothing"], // kept after its `set`
    ["get", ["led"], "true"],
    ["set", [["led"], 1], "failed"], // 1 is not a boolean
    ["set", [["slow"], 5], "nothing"], // a `set` that gives a promise: kept once it is kept
    ["get", ["slow"], "5"],
    ["set", [["slow"], -1], "denied: below zero"], // a promise that rejects refuses the value, with what it threw
    ["get", ["slow"], "5"],
    ["set", [["freezer", "celsius"], -25], "nothing"],
    ["get", ["freezer", "celsius"], "-25"],
    ["set", [["freezer", "label"], "ice"], "denied"],
  ]);
  check("the `set` of led was handed true once, and the `set` of quiet never", pins.join() === "true");
});

await group("the rules: call", async () => {
  await ask(by(lab), [
    // several values by name: one object, its names in any order
    ["call", [["stock"], { celsius: -20, label: "fish" }], "-20"],
    ["get", ["freezer"], '{"celsius":-20,"label":"fish"}'],
    ["call", [["stock"], { label: "cod", celsius: -21 }], "-21"],
    // and payloads it does not take, with which it is not run
    ["call", [["stock"], { celsius: 1 }], misfit], // a name missing
    ["call", [["stock"], { celsius: 1, label: "x", more: 2 }], misfit], // one name too many
    ["call", [["stock"], { celsius: 1, name: "x" }], misfit], // another name
    ["call", [["stock"], { celsius: "1", label: "x" }], misfit], // a value of another type
    ["call", [["stock"], [1, "x"]], misfit],
    ["call", [["stock"], null], misfit],
    ["call", [["stock"]], misfit],
    ["get", ["freezer"], '{"celsius":-21,"label":"cod"}'],
    // a function that takes nothing is run with nothing, and gives nothing
    ["call", [["defrost"], 5], "nothing"],
    ["get", ["freezer", "celsius"], "4"],
    ["call", [["defrost"]], "nothing"],
    ["call", [["chime"]], "nothing"], // with no output, what it gives is not looked at
    ["call", [["mix"], 50], "nothing"],
    ["call", [["mix"], "50"], misfit],
    // a function that throws: what it threw
    ["call", [["fail"], 0], "Error: the motor is busy"],
    ["call", [["fail"], 1], "denied: locked by the owner"],
    ["call", [["fail"], 2], "timeout"],
  ]);
  check("a function with no input is handed nothing, even when a payload came", handed === 0);
});

await group("the rules: store", async () => {
  lab.store.freezer.celsius = -30;
  lab.store.led = false;
  await ask(by(lab), [["get", ["freezer"], '{"celsius":-30,"label":"cod"}'], ["get", ["led"], "false"]]);
  check("what the program assigns does not pass `set`", pins.join() === "true");
  check("an object of the store is an object of values, and so on down", JSON.stringify(lab.store.freezer) === '{"celsius":-30,"label":"cod"}');
});

// ── the type `any`: whatever a payload can carry, kept and handed over as one value ──

let settings: unknown = { mode: "eco" }; // the program's own, behind `get` and `set`
const settled: unknown[] = []; // what the `set` of settings let through
const echoed: unknown[][] = []; // what `echo` was handed, call by call

const loose = createEnv({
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
      call: (...given: unknown[]) => {
        echoed.push(given);
        return given[0];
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
    // in the map of an object's values, each stands under its name as it is
    ["get", [], '{"doc":{"title":"notes","tags":["a","b"]},"blank":null,"settings":{"mode":"eco"},"box":{"list":[1,[2,3]],"count":2}}'],
    ["get", ["box"], '{"list":[1,[2,3]],"count":2}'],
    ["get", ["doc"], '{"title":"notes","tags":["a","b"]}'], // whole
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
    // the program's own `get` and `set`
    ["get", ["settings"], '{"mode":"eco"}'],
    ["set", [["settings"], { mode: "away", days: [6, 7] }], "nothing"],
    ["get", ["settings"], '{"mode":"away","days":[6,7]}'],
    ["set", [["settings"], "off"], "Error: settings are a record"], // refused by its `set`, with what it threw
    ["get", ["settings"], '{"mode":"away","days":[6,7]}'],
    // what may not be set, and a path into it
    ["set", [["blank"], { a: 1 }], "denied"], // not writable
    ["set", [["box", "list"], []], "denied"],
    ["set", [["doc", "title"], "x"], "unknown"],
  ]);
  check("the `set` of settings was handed the record that was set, and settings is not in store", JSON.stringify(settled) === '[{"mode":"away","days":[6,7]}]' && !("settings" in loose.store));
});

await group("the type any: call", async () => {
  await ask(by(loose), [
    // `any` alone: whatever came, and no payload too
    ["call", [["echo"], { a: [1, { b: null }] }], '{"a":[1,{"b":null}]}'],
    ["call", [["echo"], [1, 2]], "[1,2]"],
    ["call", [["echo"], "text"], '"text"'],
    ["call", [["echo"], null], "null"],
    ["call", [["echo"]], "nothing"], // handed nothing, and gives nothing
    // `any` among values by name: each name once and nothing else, and anything under that name
    ["call", [["pair"], { name: "alice", extra: { born: 1990 } }], '["alice",{"born":1990}]'],
    ["call", [["pair"], { extra: null, name: "bob" }], '["bob",null]'],
    ["call", [["pair"], { name: "alice" }], misfit], // a name missing
    ["call", [["pair"], { name: "alice", extra: 1, more: 2 }], misfit], // one name too many
    ["call", [["pair"], { name: 5, extra: 1 }], misfit], // a value of another type
    ["call", [["pair"]], misfit],
    // `output` of `any`: a function that gives nothing is answered with nothing
    ["call", [["hush"], { a: 1 }], "nothing"],
  ]);
  check("echo was handed each payload as it came, and nothing when none came", JSON.stringify(echoed) === '[[{"a":[1,{"b":null}]}],[[1,2]],["text"],[null],[]]');
});

await group("the type any: store", async () => {
  check("store holds each value of the type any that has no `get`, as it is", Object.keys(loose.store).join() === "doc,blank,box" && JSON.stringify(loose.store.doc) === '{"title":"again","tags":[]}');
  loose.store.doc = ["set", "by", "the program"];
  await ask(by(loose), [["get", ["doc"], '["set","by","the program"]']]);
});

finish();
