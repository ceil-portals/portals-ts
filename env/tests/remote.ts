// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The other side of the env through `envFromActions`, over a local ether: its four functions at a path, and `proxy`,
// whose last name is what is done at the place before it. Each line of a table says what the far side was asked, and
// what the call came to.
//
//   node tests/remote.ts

import { createPortal } from "../../core/src/index.ts";
import { createLocalEther } from "../../ether/src/index.ts";
import { check, finish, group, tick } from "../../core/tests/support/harness.ts";
import { createAny, createEnv, createFunction, createNumber, createObject, createString, envFromActions } from "../src/index.ts";
import { came, misfit } from "./support/ask.ts";

declare const process: { on(event: "unhandledRejection", listener: () => void): void; off(event: "unhandledRejection", listener: () => void): void };

type Book = { title: string; year: number };

// The thermostat of the example, with an uptime that stands still, names that are also what is done, and a value and a
// function of the type `any`.
const properties = {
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
  words: createObject({ get: createNumber({ value: 1 }), set: createNumber({ value: 2, writable: true }), then: createString({ value: "later" }) }),
  shelf: createAny<Book[]>({ value: [{ title: "Solaris", year: 1961 }], writable: true }),
  latest: createFunction({
    input: createAny<Book[]>(),
    output: createAny<Book>(),
    call: (books) => books.reduce((last, book) => (book.year > last.year ? book : last)),
  }),
};
const thermostat = createEnv({ id: "thermostat", description: "a thermostat", properties });

const ether = createLocalEther();
const home = createPortal({ ether });
home.expose({ ...thermostat, allow: () => true });
const visitor = createPortal({ ether: ether.peer() });
const remote = await visitor.open("thermostat");

// What the far side was asked: each call that `t` handed on, as JSON.
const sent: string[] = [];
const t = envFromActions<typeof properties>({
  call: (...given: [action: string, payload?: unknown]) => {
    sent.push(JSON.stringify(given));
    return remote.call(...given);
  },
});

/** What something done came to, as `ask` shows it, and after "throws" when it threw at once, with no promise. */
const outcome = async (act: () => unknown): Promise<string> => {
  try {
    return await came(Promise.resolve(act()));
  } catch (thrown) {
    return `throws ${await came(Promise.reject(thrown))}`;
  }
};

/** Asks each line in order: a call written from `t` down, what it is called with, what the far side should be asked,
 * and what it should come to. */
const lines = async (table: [written: string, given: unknown[], sends: string, expected: string][]): Promise<void> => {
  for (const [written, given, sends, expected] of table) {
    sent.length = 0;
    const act = written.split(".").reduce<unknown>((place, name) => (place as { [name: string]: unknown })[name], t) as (...given: unknown[]) => unknown;
    const answer = await outcome(() => act(...given));
    const went = sent.join(" ") || "nothing";
    const shown = `${written}(${given.map((one) => JSON.stringify(one)).join(", ")})  sends ${sends}  ->  ${expected}`;
    check(went === sends && answer === expected ? shown : `${shown}, but it sent ${went} and came to ${answer}`, went === sends && answer === expected);
  }
};

const whole = JSON.stringify(await thermostat.actions.schema());
const high = '{"key":"high","type":"number","meta":{"unit":"°C","writable":true}}';

await group("the four functions, at a path", async () => {
  await lines([
    ["schema", [], '["schema"]', whole],
    ["schema", [["limits", "high"]], '["schema"]', high], // the node there, found by `key`
    ["schema", [["limits", "middle"]], '["schema"]', "unknown"], // nothing there, as the env answers a path with nothing
    ["get", [], '["get",[]]', '{"celsius":18,"target":21,"name":"hall","limits":{"low":5,"high":30},"uptime":3,"words":{"get":1,"set":2,"then":"later"},"shelf":[{"title":"Solaris","year":1961}]}'],
    ["get", [["limits", "high"]], '["get",["limits","high"]]', "30"],
    ["set", [["target"], 25], '["set",[["target"],25]]', "nothing"],
    ["call", [["nudge"], 2], '["call",[["nudge"],2]]', "27"],
    ["call", [["nudge"]], '["call",[["nudge"]]]', misfit], // with no payload, the path alone
  ]);
});

await group("proxy: each name a step, and the last one what is done at the place before it", async () => {
  await lines([
    ["proxy.get", [], '["get",[]]', '{"celsius":18,"target":27,"name":"hall","limits":{"low":5,"high":30},"uptime":3,"words":{"get":1,"set":2,"then":"later"},"shelf":[{"title":"Solaris","year":1961}]}'],
    ["proxy.schema", [], '["schema"]', whole],
    ["proxy.target.set", [25], '["set",[["target"],25]]', "nothing"],
    ["proxy.target.get", [], '["get",["target"]]', "25"],
    ["proxy.target.schema", [], '["schema"]', '{"key":"target","type":"number","meta":{"description":"the temperature it heads for","unit":"°C","writable":true}}'],
    ["proxy.limits.high.set", [28], '["set",[["limits","high"],28]]', "nothing"],
    ["proxy.limits.high.get", [], '["get",["limits","high"]]', "28"],
    ["proxy.limits.get", [], '["get",["limits"]]', '{"low":5,"high":28}'],
    ["proxy.limits.high.schema", [], '["schema"]', high],
    ["proxy.limits.middle.schema", [], '["schema"]', "unknown"],
    ["proxy.nudge.call", [2], '["call",[["nudge"],2]]', "27"],
    // a property named as what is done is one more step
    ["proxy.words.get.get", [], '["get",["words","get"]]', "1"],
    ["proxy.words.set.set", [5], '["set",[["words","set"],5]]', "nothing"],
    ["proxy.words.get", [], '["get",["words"]]', '{"get":1,"set":5,"then":"later"}'],
    ["get", [["words", "then"]], '["get",["words","then"]]', '"later"'], // `then` is reached by the list
    // the names that a plain object inherits are names like any other, and the env has none of them
    ["proxy.constructor.get", [], '["get",["constructor"]]', "unknown"],
    ["proxy.__proto__.get", [], '["get",["__proto__"]]', "unknown"],
  ]);
});

await group("refusals", async () => {
  await lines([
    // what the far side refuses arrives as it is
    ["proxy.target.set", [99], '["set",[["target"],99]]', "failed: outside the limits"], // the env's own `set`, in its words
    ["proxy.limits.set", [{ low: 1, high: 2 }], '["set",[["limits"],{"low":1,"high":2}]]', "denied"], // an object is not set as a whole
    // a call that does not end in one of the four throws at once, and nothing is sent
    ["proxy.target.put", [1], "nothing", 'throws unknown: ["target","put"] does not end in one of schema, get, set, call'],
    ["proxy.target.toString", [], "nothing", 'throws unknown: ["target","toString"] does not end in one of schema, get, set, call'], // nor in what a plain object inherits
    ["proxy", [], "nothing", "throws unknown: [] does not end in one of schema, get, set, call"], // the root has no last name
    ["proxy.nudge", [2], "nothing", 'throws unknown: ["nudge"] does not end in one of schema, get, set, call'], // a function is called with `call`
  ]);
});

await group("a place turned into text or JSON", async () => {
  let unhandled = 0;
  const count = (): void => void unhandled++;
  process.on("unhandledRejection", count);
  sent.length = 0;
  const place = t.proxy.target;
  const answers = [await outcome(() => String(place)), await outcome(() => `${place}`), await outcome(() => JSON.stringify(place))];
  await tick();
  await tick(); // a turn or two, for a rejection that nobody handled to be told
  process.off("unhandledRejection", count);
  const expected = ["toString", "toString", "toJSON"].map((name) => `throws unknown: ["target","${name}"] does not end in one of schema, get, set, call`);
  const shown = "String(place), a template string with it, and JSON.stringify(place) each throw that error at once";
  check(answers.join() === expected.join() ? shown : `${shown}, but they came to ${answers.join(" | ")}`, answers.join() === expected.join());
  check("and nothing is sent, and no rejection is left behind", sent.length === 0 && unhandled === 0);
});

await group("places", async () => {
  sent.length = 0;
  const place = t.proxy.limits.high;
  check("the same place is the same object, and walking to it sends nothing", place === t.proxy.limits.high && t.proxy.words.get === t.proxy.words.get && sent.length === 0);
  const answers = [Reflect.get(place, "then"), Reflect.get(place, Symbol.iterator), Reflect.get(place, Symbol.toPrimitive), Reflect.get(place, Symbol.for("nodejs.util.inspect.custom"))];
  check("`then` and a symbol answer nothing", answers.every((answer) => answer === undefined));
  const handed = await (async () => place)();
  check("a place handed back from an async function is still the place", handed === place && (await handed.get()) === 28);
  const open = envFromActions(remote);
  check("over what `open` gives, with no type: any name is a place, and the calls go through", typeof open.proxy.any.name === "function" && (await open.proxy.limits.high.get()) === 28);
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

remote.close();
visitor.close();
home.close();
finish();
