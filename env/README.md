# An env

An env holds its properties by name: values that are read and set, functions that are called, and objects with properties of their own. A program writes its properties in one statement, with a maker for each, and the env answers the type's five actions from them. The env keeps the values itself. Where a value lives elsewhere, or has to be checked first, the program's own functions step in. Another program enters the env through the portals core, and `envFromActions` lets it call the env by its names: `remote.proxy.target.set(25)`. Entered with `openEnv`, it is also told of each change: `remote.proxy.celsius.observe(fn)`.

It speaks the type `env` as the C library of the same type does: the same four actions, the same payloads and the same codes. It has a fifth action besides, `observe`, which the env of the C library does not have. The schema is the same too, with four things here besides: the types `any` and `array`, types of a program's own, and numbers that are not whole or are outside 32 bits. A program that can use an env of the C library can use this one when the env has none of them.

Built, the package is JavaScript with its types. It is an ES module. TypeScript finds its types when the project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that says `module: commonjs` and names no `moduleResolution` does not find them. In the repository, the files are TypeScript that Node 22.18 or later runs as they are. The package uses `PortalError` of the portals core, `@ceil-portals/core`, and its types `Portal` and `OpenOptions` for `openEnv`, and nothing else.

The package is on npm. A program takes the portals core with it:

```sh
npm install @ceil-portals/env @ceil-portals/core
```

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

Each property is made by its maker. Every field of a maker may be left out, but the `of` of `createArray` and the `type` of `createCustom`:

| Maker | Type | Fields |
| --- | --- | --- |
| `createNumber` | `number` | `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createString` | `string` | `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createBoolean` | `boolean` | `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createAny` | `any` | `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createArray` | `array` | `of`, `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createCustom` | A word of the program's own | `type`, `value`, `unit`, `description`, `writable`, `get`, `set` |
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

An array is a list of values of one shape. `of` says what one element is, in the two forms of a function's `input`: one value maker, such as `of: createNumber()`, or values by name, such as `of: { title: createString(), year: createNumber() }`, where an element is an object with each of the names once and nothing else. An array is a value maker itself, so it can be the `of` of another array. Unlike a value of the type `any`, an array is checked: a value is taken when it is a list and every element is what `of` takes, and anything else is answered `failed`, as a value of another type is. The type of an element follows from `of`: below, `books` is a `{ title: string; year: number }[]`, and `store`, `get`, `set`, `call` and the other side under `proxy` have that type. The books on a shelf, and a function that gives a list of texts:

```ts
import { createEnv, createArray, createFunction, createNumber, createString } from "@ceil-portals/env";

const properties = {
  books: createArray({
    of: { title: createString(), year: createNumber() },
    value: [{ title: "Solaris", year: 1961 }],
    writable: true,
    description: "the books on the shelf",
  }),
  titles: createFunction({
    description: "the titles of the books from a year on",
    input: createNumber({ description: "the first year" }),
    output: createArray({ of: createString() }),
    call: (from): string[] => shelf.store.books.filter((book) => book.year >= from).map((book) => book.title),
  }),
};

const shelf = createEnv({ id: "shelf", properties });

shelf.store.books = [...shelf.store.books, { title: "Dune", year: 1965 }];
console.log(JSON.stringify(await shelf.actions.get(["books"])));            // [{"title":"Solaris","year":1961},{"title":"Dune","year":1965}]
console.log(JSON.stringify(await shelf.actions.call([["titles"], 1962])));  // ["Dune"]
console.log(await shelf.actions.set([["books"], [{ title: "Ubik" }]]).catch((error) => error.code)); // failed: a book with no year is not taken
console.log(JSON.stringify((await shelf.actions.schema()).children?.[0]));  // the node of `books`, as "The schema" shows it
```

On the other side, `envFromActions<typeof properties>` has the same types: `remote.proxy.books.get()` gives a `{ title: string; year: number }[]`, and `remote.proxy.titles.call(1962)` a `string[]`.

A value can also be of a type of the program's own, made with `createCustom`. `type` is the word that the schema says for it, and what the word means is for the two sides to agree on: the env carries the value and the word, and reads neither. It takes the value as it takes one of the type `any`: whatever a payload can carry, kept and handed over as one value, with nothing checked. The type parameter says what the program takes the value to be, as with `createAny`. A side that does not know the word can read the value all the same. The word cannot be one of the env's own (`number`, `string`, `boolean`, `any`, `array`, `function`, `object`), and it cannot be empty: `createCustom` then throws a `TypeError`. A colour that a lamp is set to, which another program can show as the colour it is:

```ts
import { createEnv, createCustom } from "@ceil-portals/env";

const properties = {
  color: createCustom<string>({ type: "color", value: "#ff8800", writable: true, description: "the colour of the light" }),
};

const lamp = createEnv({ id: "lamp", properties });

console.log(JSON.stringify((await lamp.actions.schema()).children?.[0]));  // {"key":"color","type":"color","meta":{"description":"the colour of the light","writable":true}}
await lamp.actions.set([["color"], "#0088ff"]);
console.log(await lamp.actions.get(["color"]));                            // #0088ff
```

## Values: what the env keeps, and where the program steps in

A value starts at `value`. Left out, that is 0, the empty text, false, null, or for an array an empty list of its own.

- **Kept by the env.** The env keeps every value that has no `get`: a number, a text, a boolean, an array, or a value of the type `any` or of a type of the program's own as one value. A value that is set replaces it. The first value is in place from the start, and is not handed to `set`.
- **`get`.** It is asked each time the value is read, and what it gives is the value. Such a value keeps nothing, has no `value`, and is not in `store`.
- **`set`.** It is handed a value that the other side sets, before the env keeps it. To refuse the value, it throws: the other side is answered `failed` with the thrown message, or with the code and the message of a thrown `PortalError`, and what the env keeps stays as it was. It gives nothing.

`get`, `set` and `call` may give a promise. The env waits for it, and a promise that rejects is a throw.

## What can be set

The other side may set a value when it says `writable: true` and there is a place for the value:

- a value with no `get`: the env keeps it, after `set` when there is one;
- a value with `get` and `set`: the value goes to `set`.

So a value with `get` and no `set` cannot be set, even with `writable`. `writable` in the schema says exactly this, and a `set` of what cannot be set is answered `denied`.

An array is a value like the others here: it is set whole, by the same rules.

## The program's own side: `store`

`env.store` holds what the env keeps: each value that has no `get`, by name, and each object as a store of its own.

```ts
thermostat.store.celsius += 1;
const high: number = thermostat.store.limits.high;
```

Reading gives the kept value. Assigning sets it, without `set`, and the other side reads it at once. Who observes it is told, as "Being told of a change" says. `store` has the types of the makers: `store.limits.high` is a `number`, a wrong name does not compile, and neither does a value with `get` or a function. An object is not assigned as a whole: its values are. A value of the type `any` is assigned as a whole, whatever it holds. So is an array, and its elements have the type that `of` gives. A value of a type of the program's own is assigned as one of the type `any` is.

A kept array, or a kept value of the type `any`, is the env's own list or record: what the program changes in it, such as with `push`, the other side reads at once. Nobody is told of such a change until the program says so with `env.changed`.

## Functions

A function has `call`, and `input` says what it takes:

- No `input`: `call` is handed nothing, and a payload that came is not looked at.
- One value maker, such as `input: createNumber({ unit: "°C" })`: `call` gets one value of its type. The payload has to be that one value. With `createAny` it may be anything, or none: `call` gets the payload as it came, and nothing when the call brought none. `createCustom` is taken as `createAny` is. With `createArray` it has to be a list whose every element is what its `of` takes, here and among values by name.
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
| `observe` | `[path]` starts, `[path, true]` stops | Nothing | `unknown`, `denied` |

- `unknown`: nothing is at the path, the path is not a list of texts, or the payload is of another form.
- `denied`: what is there cannot be done this way. A function has no value to get, set or observe, an object is not set as a whole, a value that cannot be set is not set, and only a function is called.
- `failed`: the value is not of the property's type, the payload is not what the function takes, or the program's own function refused. A list with an element that is not what `of` takes is not of its array's type.

A map of values leaves functions out, since a function has no value. A name in a path is compared whole, and only with the names of the properties: `["limit"]` and `["constructor"]` find nothing.

A value of the type `any` stands in a map of values under its name, as it is, and `get` and `set` at its path take it whole. A path does not go into it: with a record at `["settings"]`, `["settings", "mode"]` finds nothing. An array is the same: with a list at `["books"]`, `["books", "0"]` finds nothing. So is a value of a type of the program's own.

## The schema

The schema is one node, for the env itself. A node has:

| Key | What it is |
| --- | --- |
| `key` | Its name among its siblings, in every node of a `children` list |
| `type` | `number`, `string`, `boolean`, `any`, `array`, `function` or `object`, or the word of a type of the program's own |
| `meta` | What else is said of it. Left out when nothing is |
| `of` | With `array`: what one element is, as a node |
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

The node under `of` has the same form, since an element is a value and not a property, and it has an `of` of its own when an element is an array.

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

And the node of `books`, on the shelf under "The properties":

```json
{ "key": "books", "type": "array", "meta": { "description": "the books on the shelf", "writable": true }, "of": { "type": "object", "children": [
  { "key": "title", "type": "string" },
  { "key": "year", "type": "number" }
] } }
```

## Through the portals core

`createEnv({ id, description, properties })` gives the env: `{ id, description, type, actions, store, changed }`. For `portal.expose`, it brings its id, description, type and five actions, which are the type's, and `allow` goes beside it: `portal.expose({ ...thermostat, allow: () => true })` lets everybody in. To `@describe`, it answers `{ id, description, type: "env", actions: {} }`: an env names no actions of its own, since its type says what it answers.

What else `expose` takes goes beside it: `portal.expose({ ...thermostat, allow: (caller) => caller.who === "alice" })`.

## The other side: `envFromActions`

`envFromActions(env)` takes what `portal.open` gives, or anything else with `call(action, payload)`. It gives the type's four actions with a path, `observe`, of which "Being told of a change" says more, and `proxy`:

```ts
const remote = envFromActions<typeof properties>(await visitor.open("thermostat"));

await remote.schema();             // the whole node; remote.schema(["target"]) is the node there
await remote.get();                // everything; remote.get(["limits", "high"]) is the value there
await remote.set(["target"], 25);
await remote.call(["nudge"], 2);   // 27
```

Each sends its action with the payload of the table under "The actions": `get` the path, `set` `[path, value]`, and `call` `[path]` when there is no payload, else `[path, payload]`. `schema` gives the node at the path, found by `key`, and rejects with `unknown` when nothing is there, as `get` does. What the env refuses arrives as it is.

Under `proxy` are the env's names, each a step. The last name is one of the five, done at the place before it:

```ts
await remote.proxy.target.set(25);      // remote.set(["target"], 25)
await remote.proxy.limits.high.get();   // remote.get(["limits", "high"])
await remote.proxy.nudge.call(2);       // remote.call(["nudge"], 2)
await remote.proxy.get();               // remote.get([]): everything
await remote.proxy.target.schema();     // remote.schema(["target"])
await remote.proxy.limits.observe(fn);  // remote.observe(["limits"], fn)
```

A property with the name of one of the five is one more step: for a property called `set`, `remote.proxy.limits.set.set(5)` sets it. `then` is not reached by dots, so that a place is never taken for a promise: the list reaches it, `remote.get(["then"])`. A call that ends in any other name, such as `remote.proxy.nudge(2)`, throws a `PortalError` with the code `unknown` at once, and nothing is sent. So does a place turned into text or JSON, as `toString` and `toJSON` are names like any other. Nothing is sent until the call at the end, and the same place is the same object each time.

The type parameter says what the env holds. It is the makers' object of the env, `typeof properties`, which a program of its own imports as a type alone (`import type { properties } from "./thermostat.ts"`), or a shape written by hand, such as `{ target: number; limits: { low: number; high: number }; nudge(degrees: number): number }`. Under `proxy`, a value then has `get`, `set`, `observe` and `schema`, an object `get`, `observe`, `schema` and its names, and a function `call` and `schema`, all with the types of the env: a wrong name, a value of another type, `set` on an object, `observe` on a function, and a function called with what it does not take do not compile. A value of the type `any` is a value, whatever it holds, and `proxy` has no names inside it. So is an array, and so is a value of a type of the program's own. In a shape written by hand, an object is an object of the env and an array type is a value: `{ books: Book[] }` makes `proxy.books.get()` a `Book[]`, with no names under it. So a value of the type `any` that holds a record is written there as `unknown`, and one that holds a list as the list's type. Whether a value can be set is the env's to say. With no type parameter, any name is taken and everything is `unknown`.

## Being told of a change: `observe`

A program can be told when a value of the env changes. It observes a place with the action `observe`, and from then on the env calls the program's action `changed` with the path of each change there. The program then reads what it wants with `get`.

### On the env's side

`observe` takes `[path]` to start and `[path, true]` to stop: `[["limits"]]` observes both limits, and `[[]]` the whole env. `[path, false]` is `[path]`. It answers nothing. Nothing at the path, or a payload of another form, is `unknown`, and a path that leads to a function, which has no value, is `denied`. Starting twice is one observation, and stopping what is not observed does nothing. `allow` is asked about `observe` as about any action.

The observer is the caller's connection. When a value changes, the env calls `caller.call("changed", path)` for every observer of the path that changed, of a path above it, or of a path under it: an observer of `["limits"]` is told of a change at `["limits", "high"]`, an observer of `["limits", "high"]` of one at `["limits"]`, and neither of one at `["celsius"]`. Each of them is told once for each change, the caller that set the value among them. The notice is the path that changed, a list of names, and never the value.

A change is:

- a `set` by the other side that went through;
- an assignment through `store` by the program;
- the program saying so with `env.changed(path)`: for a value with a `get`, whose changes the env does not see, or after it changed a kept array or a kept value of the type `any` in place. A path that leads to no property is a wrong argument: `changed` throws a `TypeError`.

Nothing is compared: an assignment of the value that is there is a change too. Nothing waits for a notice either: the action or the assignment that caused it goes on at once. An observer whose notice comes back `gone` or `unknown` is forgotten, so a visitor that left, or that brought no `changed`, is forgotten at the next change. Any other answer is not looked at.

Nothing says whether an env has `observe`: `@describe` answers as it does for any env, and an env that has none answers `unknown` to it.

### On the other side: `openEnv`, and `observe(fn)`

For notices to arrive, the visitor brings the action `changed` when it enters. `openEnv(portal, entering)` enters so: `entering` is what `portal.open` takes, an id or its options, and the actions in the options come along beside `changed`. It gives a promise of the other side, as `envFromActions` gives it, with `close()` beside, which leaves. Options whose `actions` name `changed` are a wrong argument: the promise rejects with a `TypeError`. With types: `await openEnv<typeof properties>(visitor, "thermostat")`.

Under `proxy`, a value and an object have `observe(fn)`, and a function has not. `remote.observe(path, fn)` is the same at a path. Each gives a promise of the function that ends it:

```ts
const stop = await remote.proxy.celsius.observe((celsius) => console.log(celsius));
```

- After each notice for the place, `fn` is handed what `get` gives there then. It is not called at the start.
- Notices that arrive together for one place lead to one read, and one call of each function.
- Several functions at one place are one observation: `observe` is sent for the first, and `[path, true]` when the last one stops.
- `stop()`: from that moment its `fn` is not called any more. It gives a promise that settles when there is nothing more to wait for, and it does not reject.
- A read that fails after a notice calls nobody, and leaves no rejection behind.
- What `fn` throws is the program's own error. It is not answered to the env: it is thrown again on its own, as an error that nobody caught.

A remote that `envFromActions` makes alone is brought no notices: its `observe` rejects with a `PortalError` of the code `unknown`, whose message says to enter with `openEnv`, and nothing is sent.

Over a local ether, with a `fn` that hands each value on to the program, which waits for it:

```ts
import { createPortal } from "@ceil-portals/core";
import { createLocalEther } from "@ceil-portals/ether";
import { createEnv, createNumber, createObject, openEnv } from "@ceil-portals/env";

const properties = {
  celsius: createNumber({ value: 18, unit: "°C" }),
  limits: createObject({ low: createNumber({ value: 5, writable: true }), high: createNumber({ value: 30, writable: true }) }),
};
const thermostat = createEnv({ id: "thermostat", properties });

const ether = createLocalEther();
const home = createPortal({ ether });
home.expose({ ...thermostat, allow: () => true });

// The visitor enters with `openEnv`, which brings `changed` for the env to call.
const visitor = createPortal({ ether: ether.peer() });
const remote = await openEnv<typeof properties>(visitor, "thermostat");

// After each change under `limits`, `fn` is handed what `get` gives there then. Here it hands it on to the promise
// that `next()` gave.
type Limits = { low: number; high: number };
let hand = (limits: Limits): void => {};
const next = () => new Promise<Limits>((resolve) => (hand = resolve));
const stop = await remote.proxy.limits.observe((limits) => hand(limits));

let told = next();
thermostat.store.limits.high = 28;        // the program's own code changes a value under `limits`
console.log(JSON.stringify(await told));  // {"low":5,"high":28}

told = next();
await remote.proxy.limits.low.set(10);    // the visitor sets one itself, and is told too
console.log(JSON.stringify(await told));  // {"low":10,"high":28}

// `fn` is not called any more, and the env stops telling the visitor. Then both programs end.
await stop();
remote.close();
home.close();
```

## The env by itself

The five actions are plain functions in `env.actions`, and need no portal. `observe` takes a second argument, the caller, as the portals core hands it to an action: anything with a `connection` and a `call`, which the env calls with `"changed"` and the path:

```ts
await thermostat.actions.schema();
await thermostat.actions.get(["limits", "high"]);   // 30
await thermostat.actions.set([["target"], 25]);
await thermostat.actions.call([["nudge"], 2]);      // 27
await thermostat.actions.observe([["target"]], { connection: "alice", call: async (action, path) => console.log(action, path) });
```

Each gives a promise. A refusal of the env's own rejects it with a `PortalError`: its code, with the code as its message, or `failed` with "the payload is not what it takes". What the program's own `get`, `set` or `call` throws rejects it as it was thrown. Through the portals core, the core answers that throw as it answers any action that throws.

## What a program imports

| Name | What it is |
| --- | --- |
| `createEnv` | The env, from `{ id, description, properties }` |
| `createNumber`, `createString`, `createBoolean`, `createAny`, `createArray`, `createCustom` | The makers of values |
| `createFunction`, `createObject` | The makers of functions and objects |
| `envFromActions` | The other side of an env of this type, from what `open` gives |
| `openEnv` | The other side, entered so that it is told of changes |
| `Env`, `Store`, `EnvActions`, `Path`, `Node` | The env, its store, its actions, a path, a node of the schema |
| `Remote`, `Place` | What `envFromActions` and `openEnv` give, and a place under its `proxy` |
| `Property`, `Properties`, `ValueProperty`, `ObjectProperty`, `FunctionProperty`, `Input`, `Values`, `Maker` | A property as a maker gives it, and what a function takes |

## Files

| File | What it is |
| --- | --- |
| `src/index.ts` | The makers, the env, `envFromActions` and `openEnv`, and their types |
| `example.ts` | The example above |
| `tests/alone.ts` | The env by itself: every answer and every refusal, `store`, arrays, types of the program's own, and `observe` with stand-ins for the callers |
| `tests/portal.ts` | The env through the portals core over a local ether, as the example has it: the description, the schema, the answers and the codes. And values of the type `any` and arrays over `json` and over `cbor`, and `observe` |
| `tests/remote.ts` | The other side through `envFromActions`, over a local ether: what each call sends and comes to, the refusals, and the places of `proxy`. And `openEnv`, with `observe` at a place |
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
