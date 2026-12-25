// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The visitor's side of the space through `spaceFromActions`, over a local ether: its four functions at a path, and
// `proxy`, whose last name is the action performed on the property before it. Each line of a table lists what was sent
// to the host, and the call's result. Then `openSpace`, and `observe` at a path.
//
//   node --conditions=source tests/remote.ts

import { createCore, type OpenOptions, type Side } from "../../core/src/index.ts";
import { createLocalEther } from "../../ether/src/index.ts";
import { check, finish, group, tick } from "../../core/tests/support/harness.ts";
import { createAny, createCustom, createFunction, createNumber, createObject, createSpace, createString, openSpace, spaceFromActions } from "../src/index.ts";
import { came, misfit } from "./support/ask.ts";

declare const process: {
  on(event: "unhandledRejection" | "uncaughtException", listener: (error: unknown) => void): void;
  off(event: "unhandledRejection" | "uncaughtException", listener: (error: unknown) => void): void;
  listeners(event: "uncaughtException"): ((error: unknown) => void)[];
};

type Book = { title: string; year: number };

// The thermostat of the example, with an uptime that never changes, names that are also action names, and a value and
// a function of the type `any`.
const properties = {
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
  words: createObject({ get: createNumber({ value: 1 }), set: createNumber({ value: 2, writable: true }), then: createString({ value: "later" }) }),
  shelf: createAny<Book[]>({ value: [{ title: "Solaris", year: 1961 }], writable: true }),
  latest: createFunction({
    input: createAny<Book[]>(),
    output: createAny<Book>(),
    call: (books) => books.reduce((last, book) => (book.year > last.year ? book : last)),
  }),
};
const thermostat = createSpace({ id: "thermostat", description: "a thermostat", properties });

const ether = createLocalEther();
const home = createCore({ ether });
home.expose({ ...thermostat, allow: () => true });
const visitor = createCore({ ether: ether.peer() });
const remote = await visitor.open("thermostat");

// What was sent to the host: each call that `t` passed on, as JSON.
const sent: string[] = [];
const t = spaceFromActions<typeof properties>({
  call: (...given: [action: string, payload?: unknown]) => {
    sent.push(JSON.stringify(given));
    return remote.call(...given);
  },
});

/** The result of an action, as `ask` shows it, prefixed with "throws" when it threw immediately, with no promise. */
const outcome = async (act: () => unknown): Promise<string> => {
  try {
    return await came(Promise.resolve(act()));
  } catch (thrown) {
    return `throws ${await came(Promise.reject(thrown))}`;
  }
};

/** Runs each line in order: a call written from `t` down, its arguments, what should be sent to the host, and the
 * expected result. */
const lines = async (table: [written: string, given: unknown[], sends: string, expected: string][]): Promise<void> => {
  for (const [written, given, sends, expected] of table) {
    sent.length = 0;
    const act = written.split(".").reduce<unknown>((property, name) => (property as { [name: string]: unknown })[name], t) as (...given: unknown[]) => unknown;
    const answer = await outcome(() => act(...given));
    const went = sent.join(" ") || "nothing";
    const shown = `${written}(${given.map((one) => (typeof one === "function" ? "fn" : JSON.stringify(one))).join(", ")})  sends ${sends}  ->  ${expected}`;
    check(went === sends && answer === expected ? shown : `${shown}, but it sent ${went} and came to ${answer}`, went === sends && answer === expected);
  }
};

const whole = JSON.stringify(await thermostat.actions.schema());
const high = '{"key":"high","type":"number","meta":{"unit":"°C","writable":true}}';

await group("the four functions, at a path", async () => {
  await lines([
    ["schema", [], '["schema"]', whole],
    ["schema", [["limits", "high"]], '["schema"]', high], // the node at the path, found by `key`
    ["schema", [["limits", "middle"]], '["schema"]', "unknown"], // no property at the path: the code that the space uses for it
    ["get", [], '["get",[]]', '{"celsius":18,"target":21,"name":"hall","limits":{"low":5,"high":30},"uptime":3,"words":{"get":1,"set":2,"then":"later"},"shelf":[{"title":"Solaris","year":1961}]}'],
    ["get", [["limits", "high"]], '["get",["limits","high"]]', "30"],
    ["set", [["target"], 25], '["set",[["target"],25]]', "nothing"],
    ["call", [["nudge"], 2], '["call",[["nudge"],2]]', "27"],
    ["call", [["nudge"]], '["call",[["nudge"]]]', misfit], // with no payload, the path alone
  ]);
});

await group("proxy: each name is a step, and the last one is the action, performed on the property before it", async () => {
  await lines([
    ["proxy.get", [], '["get",[]]', '{"celsius":18,"target":27,"name":"hall","limits":{"low":5,"high":30},"uptime":3,"words":{"get":1,"set":2,"then":"later"},"shelf":[{"title":"Solaris","year":1961}]}'],
    ["proxy.schema", [], '["schema"]', whole],
    ["proxy.target.set", [25], '["set",[["target"],25]]', "nothing"],
    ["proxy.target.get", [], '["get",["target"]]', "25"],
    ["proxy.target.schema", [], '["schema"]', '{"key":"target","type":"number","meta":{"description":"the target temperature","unit":"°C","writable":true}}'],
    ["proxy.limits.high.set", [28], '["set",[["limits","high"],28]]', "nothing"],
    ["proxy.limits.high.get", [], '["get",["limits","high"]]', "28"],
    ["proxy.limits.get", [], '["get",["limits"]]', '{"low":5,"high":28}'],
    ["proxy.limits.high.schema", [], '["schema"]', high],
    ["proxy.limits.middle.schema", [], '["schema"]', "unknown"],
    ["proxy.nudge.call", [2], '["call",[["nudge"],2]]', "27"],
    // a property named like an action is one more step
    ["proxy.words.get.get", [], '["get",["words","get"]]', "1"],
    ["proxy.words.set.set", [5], '["set",[["words","set"],5]]', "nothing"],
    ["proxy.words.get", [], '["get",["words"]]', '{"get":1,"set":5,"then":"later"}'],
    ["get", [["words", "then"]], '["get",["words","then"]]', '"later"'], // `then` is reached with a path
    // the names that a plain object inherits are names like any other, and the space has none of them
    ["proxy.constructor.get", [], '["get",["constructor"]]', "unknown"],
    ["proxy.__proto__.get", [], '["get",["__proto__"]]', "unknown"],
  ]);
});

await group("refusals", async () => {
  await lines([
    // an error from the space arrives unchanged
    ["proxy.target.set", [99], '["set",[["target"],99]]', "failed: outside the limits"], // what the space's own `set` threw
    ["proxy.limits.set", [{ low: 1, high: 2 }], '["set",[["limits"],{"low":1,"high":2}]]', "denied"], // an object is not set as a whole
    // a call that does not end in one of the five throws immediately, and nothing is sent
    ["proxy.target.put", [1], "nothing", 'throws unknown: ["target","put"] must end with one of schema, get, set, call, observe'],
    ["proxy.target.toString", [], "nothing", 'throws unknown: ["target","toString"] must end with one of schema, get, set, call, observe'], // nor in what a plain object inherits
    ["proxy", [], "nothing", "throws unknown: [] must end with one of schema, get, set, call, observe"], // the root has no last name
    ["proxy.nudge", [2], "nothing", 'throws unknown: ["nudge"] must end with one of schema, get, set, call, observe'], // a function is called with `call`
  ]);
});

await group("a property under proxy converted to a string or to JSON", async () => {
  let unhandled = 0;
  const count = (): void => void unhandled++;
  process.on("unhandledRejection", count);
  sent.length = 0;
  const property = t.proxy.target;
  const answers = [await outcome(() => String(property)), await outcome(() => `${property}`), await outcome(() => JSON.stringify(property))];
  await tick();
  await tick(); // a tick or two, for an unhandled rejection to be reported
  process.off("unhandledRejection", count);
  const expected = ["toString", "toString", "toJSON"].map((name) => `throws unknown: ["target","${name}"] must end with one of schema, get, set, call, observe`);
  const shown = "String(property), a template string with it, and JSON.stringify(property) each throw that error immediately";
  check(answers.join() === expected.join() ? shown : `${shown}, but they came to ${answers.join(" | ")}`, answers.join() === expected.join());
  check("and nothing is sent, and no rejection is left behind", sent.length === 0 && unhandled === 0);
});

await group("properties under proxy", async () => {
  sent.length = 0;
  const property = t.proxy.limits.high;
  check("the same property is the same object, and reaching it sends nothing", property === t.proxy.limits.high && t.proxy.words.get === t.proxy.words.get && sent.length === 0);
  const answers = [Reflect.get(property, "then"), Reflect.get(property, Symbol.iterator), Reflect.get(property, Symbol.toPrimitive), Reflect.get(property, Symbol.for("nodejs.util.inspect.custom"))];
  check("`then` and a symbol return undefined", answers.every((answer) => answer === undefined));
  const handed = await (async () => property)();
  check("a property returned from an async function is still the same property", handed === property && (await handed.get()) === 28);
  const open = spaceFromActions(remote);
  check("with what `open` resolves to, and no type: any name is a property, and the calls are sent", typeof open.proxy.any.name === "function" && (await open.proxy.limits.high.get()) === 28);
});

await group("a value and a function of the type any: read, set and called with a list and a record", async () => {
  await lines([
    ["proxy.shelf.get", [], '["get",["shelf"]]', '[{"title":"Solaris","year":1961}]'],
    ["proxy.shelf.set", [[{ title: "Dune", year: 1965 }, { title: "Ubik", year: 1969 }]], '["set",[["shelf"],[{"title":"Dune","year":1965},{"title":"Ubik","year":1969}]]]', "nothing"],
    ["get", [["shelf"]], '["get",["shelf"]]', '[{"title":"Dune","year":1965},{"title":"Ubik","year":1969}]'],
    ["set", [["shelf"], []], '["set",[["shelf"],[]]]', "nothing"],
    ["proxy.shelf.get", [], '["get",["shelf"]]', "[]"],
    ["proxy.shelf.schema", [], '["schema"]', '{"key":"shelf","type":"any","meta":{"writable":true}}'],
    ["proxy.latest.call", [[{ title: "Dune", year: 1965 }, { title: "Ubik", year: 1969 }]], '["call",[["latest"],[{"title":"Dune","year":1965},{"title":"Ubik","year":1969}]]]', '{"title":"Ubik","year":1969}'],
    ["call", [["latest"], [{ title: "Solaris", year: 1961 }]], '["call",[["latest"],[{"title":"Solaris","year":1961}]]]', '{"title":"Solaris","year":1961}'],
    ["proxy.latest.schema", [], '["schema"]', '{"key":"latest","type":"function","meta":{"input":{"type":"any"},"output":{"type":"any"}}}'],
    ["proxy.shelf.title.get", [], '["get",["shelf","title"]]', "unknown"], // a path does not go into it
  ]);
});

await group("a value of a custom type: read and set as one value, and its node reports the type name", async () => {
  type Card = { title: string; lines: string[] };
  const deskProperties = { card: createCustom<Card>({ type: "card", value: { title: "Hall", lines: ["18 °C"] }, writable: true }) };
  home.expose({ ...createSpace({ id: "desk", properties: deskProperties }), allow: () => true });
  const side = await visitor.open("desk");
  const desk = spaceFromActions<typeof deskProperties>(side);
  check("proxy.card.get returns it as a whole", (await came(desk.proxy.card.get())) === '{"title":"Hall","lines":["18 °C"]}');
  check(
    "proxy.card.set sets it as a whole",
    (await came(desk.proxy.card.set({ title: "Hall", lines: [] }))) === "nothing" && (await came(desk.get(["card"]))) === '{"title":"Hall","lines":[]}',
  );
  check("proxy.card.schema returns its node, with the custom type name as the type", (await came(desk.proxy.card.schema())) === '{"key":"card","type":"card","meta":{"writable":true}}');
  check("a path does not go into it", (await came(desk.get(["card", "title"]))) === "unknown");
  side.close();
});

// ── change notifications: `openSpace`, and `observe` at a path ──

let uptime = 3; // the application's own variable, behind `get`: a reading below zero fails
const houseProperties = {
  celsius: createNumber({ value: 18, unit: "°C" }),
  limits: createObject({ low: createNumber({ value: 5, writable: true }), high: createNumber({ value: 30, writable: true }) }),
  uptime: createNumber({
    get: () => {
      if (uptime < 0) throw new Error("no reading");
      return uptime;
    },
  }),
  ring: createFunction({ call: () => {} }),
};
const house = createSpace({ id: "house", properties: houseProperties });
home.expose({ ...house, allow: () => true });

// What was sent to the space through the remote that `openSpace` returns: each call that its side sent, as JSON.
const asked: string[] = [];
const recording = {
  open: async (target: string | OpenOptions): Promise<Side> => {
    const side = await visitor.open(target);
    const call = <Value>(action: string, payload?: unknown): Promise<Value> => {
      asked.push(JSON.stringify(payload === undefined ? [action] : [action, payload]));
      return side.call<Value>(action, payload);
    };
    return { ...side, call };
  },
};
const watched = await openSpace<typeof houseProperties>(recording, "house");

/** What the observing functions were called with, each after a name, as JSON. */
const seen: string[] = [];
const seeing = (name: string) => (value: unknown): void => void seen.push(`${name} ${JSON.stringify(value)}`);

/** Makes a change, waits until everything that it triggered has run, and checks what was sent to the space and what the
 * functions were called with, each in sorted order. */
const after = async (written: string, change: () => unknown, reads: string[], handed: string[]): Promise<void> => {
  asked.length = 0;
  seen.length = 0;
  await change();
  await tick();
  const [went, got] = [asked.sort().join(" "), seen.sort().join(" | ")];
  const ok = went === reads.sort().join(" ") && got === handed.sort().join(" | ");
  check(`${written}: the space receives ${went || "nothing"}, and the functions ${got || "nothing"}${ok ? "" : `, but it should be ${reads.join(" ")} and ${handed.join(" | ")}`}`, ok);
};

const everything = (celsius: number, low: number, high: number): string => `all {"celsius":${celsius},"limits":{"low":${low},"high":${high}},"uptime":3}`;

await group("openSpace: observe at a value, at an object and at the space, what `fn` receives, and stop", async () => {
  asked.length = 0;
  const stops = [
    await watched.proxy.celsius.observe(seeing("celsius")),
    await watched.proxy.limits.observe(seeing("limits")),
    await watched.observe([], seeing("all")),
  ];
  check("each path is observed once", asked.join(" ") === '["observe",[["celsius"]]] ["observe",[["limits"]]] ["observe",[[]]]');
  await tick();
  check("and no `fn` is called at the start", seen.length === 0);
  await after("the program changes a value under [limits]", () => (house.store.limits.high = 28), ['["get",["limits"]]', '["get",[]]'], ['limits {"low":5,"high":28}', everything(18, 5, 28)]);
  await after(
    "the visitor sets one itself, and is notified too",
    () => watched.proxy.limits.low.set(4),
    ['["set",[["limits","low"],4]]', '["get",["limits"]]', '["get",[]]'],
    ['limits {"low":4,"high":28}', everything(18, 4, 28)],
  );
  await after("the program changes [celsius]", () => (house.store.celsius = 19), ['["get",["celsius"]]', '["get",[]]'], ["celsius 19", everything(19, 4, 28)]);
  await after(
    "the three are stopped: each was the last function at its path",
    () => Promise.all(stops.map((stop) => stop())),
    ['["observe",[["celsius"],true]]', '["observe",[["limits"],true]]', '["observe",[[],true]]'],
    [],
  );
  await after("then a change", () => (house.store.celsius = 20), [], []);
});

await group("several functions at one path are one observation", async () => {
  asked.length = 0;
  const kept = seeing("first");
  const one = await watched.proxy.limits.high.observe(kept);
  const two = await watched.observe(["limits", "high"], seeing("second"));
  const three = await watched.proxy.limits.high.observe(kept); // the same function again counts as a separate one
  check("three functions at [limits, high], and one observe was sent", asked.join(" ") === '["observe",[["limits","high"]]]');
  await after("a change there: one read, and each function once", () => (house.store.limits.high = 26), ['["get",["limits","high"]]'], ["first 26", "first 26", "second 26"]);
  await after("one stops: nothing is sent", () => one(), [], []);
  await after("a change: the other two receive it", () => (house.store.limits.high = 25), ['["get",["limits","high"]]'], ["first 25", "second 25"]);
  await after("the other two stop: the last one sends the stop", () => two().then(three), ['["observe",[["limits","high"],true]]'], []);
  await after("stopping again sends nothing", () => three(), [], []);
});

await group("notifications that arrive together for one path: one read, and one call of each function", async () => {
  const stop = await watched.proxy.celsius.observe(seeing("celsius"));
  const changes = () => {
    house.store.celsius = 21;
    house.store.celsius = 22;
    house.changed(["celsius"]);
  };
  await after("three changes in one turn", changes, ['["get",["celsius"]]'], ["celsius 22"]);
  await stop();
});

await group("a read that fails after a notification calls no function, and leaves no rejection behind", async () => {
  let unhandled = 0;
  const count = (): void => void unhandled++;
  process.on("unhandledRejection", count);
  const stop = await watched.proxy.uptime.observe(seeing("uptime"));
  uptime = -1;
  await after("a read that fails", () => house.changed(["uptime"]), ['["get",["uptime"]]'], []);
  uptime = 4;
  await after("and the next, that does not", () => house.changed(["uptime"]), ['["get",["uptime"]]'], ["uptime 4"]);
  await tick();
  process.off("unhandledRejection", count);
  check("no rejection is left behind", unhandled === 0);
  uptime = 3;
  await stop();
});

await group("a function that throws: its error belongs to the application, is rethrown separately, and is not sent to the space", async () => {
  const listeners = process.listeners("uncaughtException");
  for (const listener of listeners) process.off("uncaughtException", listener);
  const caught: unknown[] = [];
  const catching = (error: unknown): void => void caught.push(error);
  process.on("uncaughtException", catching);
  const stops = [
    await watched.proxy.celsius.observe(() => {
      throw new Error("the application's error");
    }),
    await watched.proxy.celsius.observe(seeing("celsius")),
  ];
  const mark = ether.sent.length;
  seen.length = 0;
  house.store.celsius = 23;
  await tick();
  await tick();
  process.off("uncaughtException", catching);
  for (const listener of listeners) process.on("uncaughtException", listener);
  check("the program sees its error as one that nobody caught", caught.length === 1 && caught[0] instanceof Error && caught[0].message === "the application's error");
  check("and the next function still receives the value", seen.join() === "celsius 23");
  const entries: { error?: unknown }[] = ether.sent.slice(mark).flatMap((data) => JSON.parse(String(data)).queue ?? []);
  check("no frame carries an error: the reply to the notification has none", entries.length > 0 && entries.every((entry) => entry.error === undefined));
  for (const stop of stops) await stop();
});

await group("observe on a remote that spaceFromActions created directly: no notification can arrive, and nothing is sent", async () => {
  await lines([
    ["proxy.target.observe", [() => {}], "nothing", "unknown: this remote is not notified of changes: enter the space with openSpace"],
    ["observe", [["target"], () => {}], "nothing", "unknown: this remote is not notified of changes: enter the space with openSpace"],
  ]);
});

await group("openSpace: the application's own actions are provided too, and ones that include `changed` are an invalid argument", async () => {
  const keys = new Set(visitor.state().connections.keys());
  const refused = await outcome(() => openSpace(visitor, { id: "house", actions: { changed: () => {} } }));
  check(
    "actions that include `changed`: the promise rejects with a TypeError, and nothing is entered",
    refused === 'TypeError: actions must not include "changed": openSpace provides it' && visitor.state().connections.size === keys.size,
  );
  const brought = await openSpace(visitor, { id: "house", actions: { ping: () => "pong" } });
  const [made] = [...visitor.state().connections.values()].filter((connection) => !keys.has(connection.key));
  check("the application's own actions are provided along with `changed`", Object.keys(made?.actions ?? {}).sort().join() === "changed,ping");
  brought.close();
});

await group("close: the connection is closed, and no notification arrives any more", async () => {
  let unhandled = 0;
  const count = (): void => void unhandled++;
  process.on("unhandledRejection", count);
  await watched.proxy.celsius.observe(seeing("celsius"));
  watched.close();
  await after("a change after close", () => (house.store.celsius = 24), [], []);
  check("a call after close rejects with gone", (await outcome(() => watched.proxy.celsius.get())) === "gone: the connection is closed");
  await tick();
  process.off("unhandledRejection", count);
  check("and no rejection is left behind, on either side", unhandled === 0);
});

remote.close();
visitor.close();
home.close();
finish();
