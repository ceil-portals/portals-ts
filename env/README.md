# An env

An env holds its properties by name: values that are read and set, functions that are called, and objects with properties of their own. A program writes its properties in one statement, with a maker for each, and the env answers the type's four actions from them. The env keeps the values itself. Where a value lives elsewhere, or has to be checked first, the program's own functions step in. Another program enters the env through the portals core, and `envFromActions` lets it call the env by its names: `remote.proxy.target.set(25)`.

It speaks the type `env` as the C library of the same type does: the same four actions, the same payloads and the same codes. The schema is the same too, with two things added here: the type `any`, and numbers that are not whole or are outside 32 bits. A program that can use an env of the C library can use this one when the env has neither.

Built, the package is JavaScript with its types. It is an ES module. TypeScript finds its types when the project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that says `module: commonjs` and names no `moduleResolution` does not find them. In the repository, the files are TypeScript that Node 22.18 or later runs as they are. The package uses `PortalError` of the portals core, `@ceil-portals/core`, and nothing else.

The package is not on npm yet. [The repository's README](../README.md#taking-it) says more.

## An example

```ts
import { createPortal, type PortalError } from "@ceil-portals/core";
import { createLocalEther } from "@ceil-portals/ether";
import { createEnv, createNumber, createString, createObject, createFunction, envFromActions } from "@ceil-portals/env";

// ── the env: its properties and their values, in one place ──

const properties = {
  celsius: createNumber({ value: 18, unit: "°C", description: "the temperature now" }),

  target: createNumber({
    value: 21, unit: "°C", writable: true, description: "the temperature it heads for",
    // optional: runs when someone sets it, before the env keeps the value. Throwing refuses it.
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

  uptime: createNumber({
    unit: "s", description: "seconds since it started",
    get: () => Math.floor(performance.now() / 1000),   // optional: asked each time it is read
  }),

  nudge: createFunction({
    description: "moves the target up, and gives the new target",
    input: createNumber({ unit: "°C", description: "the degrees to move up by" }),
    output: createNumber({ unit: "°C", description: "the new target" }),
    call: (degrees): number => (thermostat.store.target += degrees),
  }),
};

const thermostat = createEnv({ id: "thermostat", description: "a thermostat", properties });

// ── with the portals core: exposed like any other actions ──

const ether = createLocalEther();
const home = createPortal({ ether });
home.expose({ ...thermostat, allow: () => true });

// The program's own code reads and changes what the env keeps.
const timer = setInterval(() => {
  const { celsius, target } = thermostat.store;
  if (celsius !== target) thermostat.store.celsius += celsius < target ? 1 : -1;
}, 2000);

// ── another program enters it ──

// `typeof properties` gives it the env's names and types. A program of its own imports them as a type alone.
const visitor = createPortal({ ether: ether.peer() });
const remote = envFromActions<typeof properties>(await visitor.open("thermostat"));

console.log(JSON.stringify(await remote.schema()));  // what the env holds: every property, its type, unit, description
console.log(JSON.stringify(await remote.get()));     // {"celsius":18,"target":21,"name":"hall","limits":{"low":5,"high":30},"uptime":0}
console.log(await remote.get(["limits", "high"]));   // 30
console.log(await remote.proxy.target.set(25));      // undefined: kept, after `set` let it through
console.log(await remote.proxy.target.set(99).catch((error: PortalError) => `rejects: ${error.code}, "${error.message}"`)); // rejects: failed, "outside the limits"
console.log(await remote.proxy.nudge.call(2));       // 27

// Both programs end: the interval stops, and each portal closes.
clearInterval(timer);
visitor.close();
home.close();
```

In the repository this is `example.ts`, which reaches the packages by path. After `pnpm install` at the repository's root, `node --conditions=source example.ts` prints the schema on one line, the one shown under "The schema", and then:

```
{"celsius":18,"target":21,"name":"hall","limits":{"low":5,"high":30},"uptime":0}
30
undefined
rejects: failed, "outside the limits"
27
```

The target 25 is kept, after `set` let it through. 99 is refused by `set`, and the target stays 25. `nudge` with 2 then gives 27. `uptime` is 0 because the example ends within its first second. How `remote` is called is under "The other side: `envFromActions`".

## The properties

Each property is made by its maker, and every field of a maker may be left out:

| Maker | Type | Fields |
| --- | --- | --- |
| `createNumber` | `number` | `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createString` | `string` | `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createBoolean` | `boolean` | `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createAny` | `any` | `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createFunction` | `function` | `description`, `input`, `output`, `call` |
| `createObject` | `object` | Its properties, by name: `createObject({ low: createNumber(), high: createNumber() })`. A description of the object itself comes after them: `createObject({ ... }, { description: "the range a target is taken in" })` |

A number is a JavaScript number that is finite. `unit` and `description` are texts. A field that a maker does not have is not taken: the compiler refuses `call` on a number, and a `set` that takes a text on a number.

A value of the type `any` is any value that a payload can carry: a record, a list, a text, a number, a boolean or null, and over the bytes of `cbor` also bytes, as a `Uint8Array`. Nothing about it is checked. A function is not such a value and does not travel: given as the value it is answered `failed`, and over `json` one inside a record is left out and one inside a list arrives as `null`, as `JSON.stringify` writes them. The type parameter of `createAny` says what the program takes the value to be: `store`, `get`, `set` and `call` have that type, and so does the other side under `proxy`. With none, it is `unknown`. A list of books, and a function that takes a record and gives a list:

```ts
import { createEnv, createAny, createFunction } from "@ceil-portals/env";

type Book = { title: string; year: number };

const properties = {
  books: createAny<Book[]>({ value: [], writable: true, description: "the books on the shelf" }),
  titles: createFunction({
    description: "the titles of the books from a year on",
    input: createAny<{ from: number }>(),
    output: createAny<string[]>(),
    call: ({ from }): string[] => shelf.store.books.filter((book) => book.year >= from).map((book) => book.title),
  }),
};

const shelf = createEnv({ id: "shelf", properties });

await shelf.actions.set([["books"], [{ title: "Solaris", year: 1961 }, { title: "Dune", year: 1965 }]]);
console.log(JSON.stringify(await shelf.actions.get(["books"])));                    // [{"title":"Solaris","year":1961},{"title":"Dune","year":1965}]
console.log(JSON.stringify(await shelf.actions.call([["titles"], { from: 1962 }])));  // ["Dune"]
```

On the other side, `envFromActions<typeof properties>` has the same types: `remote.proxy.books.get()` gives a `Book[]`, and `remote.proxy.titles.call({ from: 1962 })` a `string[]`.

## Values: what the env keeps, and where the program steps in

A value starts at `value`. Left out, that is 0, the empty text, false or null.

- **Kept by the env.** The env keeps every value that has no `get`: a number, a text, a boolean, or a value of the type `any` as one value. A value that is set replaces it. The first value is in place from the start, and is not handed to `set`.
- **`get`.** It is asked each time the value is read, and what it gives is the value. Such a value keeps nothing, has no `value`, and is not in `store`.
- **`set`.** It is handed a value that the other side sets, before the env keeps it. To refuse the value, it throws: the other side is answered `failed` with the thrown message, or with the code and the message of a thrown `PortalError`, and what the env keeps stays as it was. It gives nothing.

`get`, `set` and `call` may give a promise. The env waits for it, and a promise that rejects is a throw.

## What can be set

The other side may set a value when it says `writable: true` and there is a place for the value:

- a value with no `get`: the env keeps it, after `set` when there is one;
- a value with `get` and `set`: the value goes to `set`.

So a value with `get` and no `set` cannot be set, even with `writable`. `writable` in the schema says exactly this, and a `set` of what cannot be set is answered `denied`.

## The program's own side: `store`

`env.store` holds what the env keeps: each value that has no `get`, by name, and each object as a store of its own.

```ts
thermostat.store.celsius += 1;
const high: number = thermostat.store.limits.high;
```

Reading gives the kept value. Assigning sets it, without `set`, and the other side reads it at once. `store` has the types of the makers: `store.limits.high` is a `number`, a wrong name does not compile, and neither does a value with `get` or a function. An object is not assigned as a whole: its values are. A value of the type `any` is assigned as a whole, whatever it holds.

## Functions

A function has `call`, and `input` says what it takes:

- No `input`: `call` is handed nothing, and a payload that came is not looked at.
- One value maker, such as `input: createNumber({ unit: "°C" })`: `call` gets one value of its type. The payload has to be that one value. With `createAny` it may be anything, or none: `call` gets the payload as it came, and nothing when the call brought none.
- An object of value makers, such as `input: { celsius: createNumber(), label: createString() }`: `call` gets one object with those names. The payload has to be an object with each of the names once and nothing else, each with a value of its type, in any order.

A payload that does not fit is answered `failed` with the message "the payload is not what it takes", and `call` does not run.

What `call` gives is the answer, of the type of `output`. With no `output` it gives nothing, and what it returns is not looked at. With `createAny` as `output`, what it gives is the answer as it is, and a `call` that gives nothing is answered with nothing. What it throws is answered like a throw of `set`: `failed` with the message, or the code of a thrown `PortalError`. A code that is not one of `denied`, `unknown`, `failed`, `gone` and `timeout` is answered `failed`.

A `call` or a `get` written inside the env's own definition that gives back a value it read from that env says what it returns, as `(degrees): number =>` does above, or `get: (): number => thermostat.store.target + 1` for a `get`. TypeScript cannot work out the type of the env from inside its own definition, and without it stops with the errors TS7022 and TS7023, with a body in braces too. A `call` that gives nothing, or a value it worked out from what it was handed, needs nothing more, and neither does `set`.

## The actions

A path is a list of names from the env down, such as `["limits", "high"]`. The empty list `[]` is the env itself.

| Action | Payload | Answer | Errors |
| --- | --- | --- | --- |
| `schema` | None: a payload is not read | What the env holds, as one node | |
| `get` | A path | The value there. For an object, the values of its properties by name, and so on down | `unknown`, `denied` |
| `set` | `[path, value]` | Nothing | `unknown`, `denied`, `failed` |
| `call` | `[path]` or `[path, payload]` | What the function gives, or nothing | `unknown`, `denied`, `failed`, or what the function threw |

- `unknown`: nothing is at the path, the path is not a list of texts, or the payload is of another form.
- `denied`: what is there cannot be done this way. A function has no value to get or set, an object is not set as a whole, a value that cannot be set is not set, and only a function is called.
- `failed`: the value is not of the property's type, the payload is not what the function takes, or the program's own function refused.

A map of values leaves functions out, since a function has no value. A name in a path is compared whole, and only with the names of the properties: `["limit"]` and `["constructor"]` find nothing.

A value of the type `any` stands in a map of values under its name, as it is, and `get` and `set` at its path take it whole. A path does not go into it: with a record at `["settings"]`, `["settings", "mode"]` finds nothing.

## The schema

The schema is one node, for the env itself. A node has:

| Key | What it is |
| --- | --- |
| `key` | Its name among its siblings, in every node of a `children` list |
| `type` | `number`, `string`, `boolean`, `any`, `function`, or `object` |
| `meta` | What else is said of it. Left out when nothing is |
| `children` | With `object`: its properties as a list, in order, each a node |

What `meta` may hold, in this order:

| Key | What it is |
| --- | --- |
| `description` | A text, when the property has one |
| `unit` | A text, when the property has one |
| `writable` | `true` when `set` takes a value there |
| `input` | With a function: what it takes, as a node |
| `output` | With a function: what it gives, as a node |

A node under `input` or `output` describes a value that is passed, not a property. It has `type`, a `meta` with `description` and `unit` when there is something to say, and `children` when it takes values by name. It has no `key`, and its `meta` has no `writable`, `input` or `output`.

For the thermostat above, the schema is:

```json
{ "type": "object", "children": [
  { "key": "celsius", "type": "number", "meta": { "description": "the temperature now", "unit": "°C" } },
  { "key": "target", "type": "number", "meta": { "description": "the temperature it heads for", "unit": "°C", "writable": true } },
  { "key": "name", "type": "string", "meta": { "description": "what this thermostat is called", "writable": true } },
  { "key": "limits", "type": "object", "children": [
    { "key": "low", "type": "number", "meta": { "unit": "°C", "writable": true } },
    { "key": "high", "type": "number", "meta": { "unit": "°C", "writable": true } }
  ] },
  { "key": "uptime", "type": "number", "meta": { "description": "seconds since it started", "unit": "s" } },
  { "key": "nudge", "type": "function", "meta": {
    "description": "moves the target up, and gives the new target",
    "input": { "type": "number", "meta": { "description": "the degrees to move up by", "unit": "°C" } },
    "output": { "type": "number", "meta": { "description": "the new target", "unit": "°C" } } } }
] }
```

## Through the portals core

`createEnv({ id, description, properties })` gives the env: `{ id, description, type, actions, store }`. For `portal.expose`, it brings its id, description, type and four actions, which are the type's, and `allow` goes beside it: `portal.expose({ ...thermostat, allow: () => true })` lets everybody in. To `@describe`, it answers `{ id, description, type: "env", actions: {} }`: an env names no actions of its own, since its type says what it answers.

What else `expose` takes goes beside it: `portal.expose({ ...thermostat, allow: (caller) => caller.who === "alice" })`.

## The other side: `envFromActions`

`envFromActions(env)` takes what `portal.open` gives, or anything else with `call(action, payload)`. It gives the type's four actions with a path, and `proxy`:

```ts
const remote = envFromActions<typeof properties>(await visitor.open("thermostat"));

await remote.schema();             // the whole node; remote.schema(["target"]) is the node there
await remote.get();                // everything; remote.get(["limits", "high"]) is the value there
await remote.set(["target"], 25);
await remote.call(["nudge"], 2);   // 27
```

Each sends its action with the payload of the table under "The actions": `get` the path, `set` `[path, value]`, and `call` `[path]` when there is no payload, else `[path, payload]`. `schema` gives the node at the path, found by `key`, and rejects with `unknown` when nothing is there, as `get` does. What the env refuses arrives as it is.

Under `proxy` are the env's names, each a step. The last name is one of the four, done at the place before it:

```ts
await remote.proxy.target.set(25);      // remote.set(["target"], 25)
await remote.proxy.limits.high.get();   // remote.get(["limits", "high"])
await remote.proxy.nudge.call(2);       // remote.call(["nudge"], 2)
await remote.proxy.get();               // remote.get([]): everything
await remote.proxy.target.schema();     // remote.schema(["target"])
```

A property with the name of one of the four is one more step: for a property called `set`, `remote.proxy.limits.set.set(5)` sets it. `then` is not reached by dots, so that a place is never taken for a promise: the list reaches it, `remote.get(["then"])`. A call that ends in any other name, such as `remote.proxy.nudge(2)`, throws a `PortalError` with the code `unknown` at once, and nothing is sent. So does a place turned into text or JSON, as `toString` and `toJSON` are names like any other. Nothing is sent until the call at the end, and the same place is the same object each time.

The type parameter says what the env holds. It is the makers' object of the env, `typeof properties`, which a program of its own imports as a type alone (`import type { properties } from "./thermostat.ts"`), or a shape written by hand, such as `{ target: number; limits: { low: number; high: number }; nudge(degrees: number): number }`. Under `proxy`, a value then has `get`, `set` and `schema`, an object `get`, `schema` and its names, and a function `call` and `schema`, all with the types of the env: a wrong name, a value of another type, `set` on an object, and a function called with what it does not take do not compile. A value of the type `any` is a value, whatever it holds, and `proxy` has no names inside it. In a shape written by hand, an object is an object of the env, so a value of the type `any` that holds a record or a list is written there as `unknown`. Whether a value can be set is the env's to say. With no type parameter, any name is taken and everything is `unknown`.

## The env by itself

The four actions are plain functions in `env.actions`, and need no portal:

```ts
await thermostat.actions.schema();
await thermostat.actions.get(["limits", "high"]);   // 30
await thermostat.actions.set([["target"], 25]);
await thermostat.actions.call([["nudge"], 2]);      // 27
```

Each gives a promise. A refusal of the env's own rejects it with a `PortalError`: its code, with the code as its message, or `failed` with "the payload is not what it takes". What the program's own `get`, `set` or `call` throws rejects it as it was thrown. Through the portals core, the core answers that throw as it answers any action that throws.

## What a program imports

| Name | What it is |
| --- | --- |
| `createEnv` | The env, from `{ id, description, properties }` |
| `createNumber`, `createString`, `createBoolean`, `createAny` | The makers of values |
| `createFunction`, `createObject` | The makers of functions and objects |
| `envFromActions` | The other side of an env of this type, from what `open` gives |
| `Env`, `Store`, `EnvActions`, `Path`, `Node` | The env, its store, its actions, a path, a node of the schema |
| `Remote`, `Place` | What `envFromActions` gives, and a place under its `proxy` |
| `Property`, `Properties`, `ValueProperty`, `ObjectProperty`, `FunctionProperty`, `Input`, `Values`, `Maker` | A property as a maker gives it, and what a function takes |

## Files

| File | What it is |
| --- | --- |
| `src/index.ts` | The makers, the env, `envFromActions`, and their types |
| `example.ts` | The example above |
| `tests/alone.ts` | The env by itself: every answer and every refusal, and `store` |
| `tests/portal.ts` | The env through the portals core over a local ether, as the example has it: the description, the schema, the answers and the codes. And values of the type `any` over `json` and over `cbor` |
| `tests/remote.ts` | The other side through `envFromActions`, over a local ether: what each call sends and comes to, the refusals, and the places of `proxy` |
| `tests/types.ts` | What the types refuse: the compiler checks it, and nothing runs it |
| `tests/support/ask.ts` | The table of calls that `alone.ts` and `portal.ts` share, and how a call's answer is shown |

## Check it

The checks are run in the repository, after `pnpm install` at its root, which links the packages to each other by name. There a package that names another of the four gets its source, not its built `dist`: `--conditions=source` tells Node so.

From this folder:

```sh
for check in alone portal remote; do
  node --conditions=source tests/$check.ts
done
```

Each file prints its checks and ends with `PASS, n checks` or `FAIL, k of n checks`. With `FRAMES_OUT` naming a file, `tests/portal.ts` appends every frame that was sent to it, one per line, for `check.mjs` of the portals paradigm.

`tests/types.ts` is checked by the compiler: each line under `// @ts-expect-error` is one refusal, and the compiler fails when the error it expects is not there. From the root of the repository:

```sh
pnpm typecheck
```
