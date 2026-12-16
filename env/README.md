# An env

An env holds named properties: values that are read and set, functions that are called, and objects with their own properties. You declare the properties in one statement, with a factory function for each, and the env handles the five actions of its type with them. The env stores the values itself. If a value lives elsewhere, or must be validated first, you provide your own functions for it. Another program enters the env through the portals core, and `envFromActions` lets it call the env by property name: `remote.proxy.target.set(25)`. A program that enters with `openEnv` is also notified of each change: `remote.proxy.celsius.observe(fn)`.

It implements the type `env` the same way as the C env library: the same four actions, the same payloads and the same error codes. It also has a fifth action, `observe`, which the C env library does not have. The schema is the same too, with four additions: the types `any` and `array`, custom types, and numbers that are not integers or do not fit in 32 bits. A program that can use an env built with the C env library can use this one if the env uses none of these additions.

The package ships compiled JavaScript with type declarations, as an ES module. TypeScript resolves the types when your project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that sets `module: commonjs` without setting `moduleResolution` does not find them. In the repository, the source files are TypeScript, which Node 22.18 or later runs directly. From the portals core, `@ceil-portals/core`, the package uses only `PortalError`, the type `Caller`, and the types `Portal` and `OpenOptions` for `openEnv`. It has no other dependencies.

The package is on npm. Install it together with the portals core:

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
    // optional: runs when someone sets it, before the env stores the value. Throwing rejects the value.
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
    get: () => Math.floor(performance.now() / 1000),   // optional: called each time it is read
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

// This program's own code reads and changes what the env stores.
const timer = setInterval(() => {
  const { celsius, target } = thermostat.store;
  if (celsius !== target) thermostat.store.celsius += celsius < target ? 1 : -1;
}, 2000);

// ── another program enters it ──

// `typeof properties` gives it the env's names and types. In a separate program, import them with a type-only import.
const visitor = createPortal({ ether: ether.peer() });
const remote = envFromActions<typeof properties>(await visitor.open("thermostat"));

console.log(JSON.stringify(await remote.schema()));  // what the env holds: every property, its type, unit, description
console.log(JSON.stringify(await remote.get()));     // {"celsius":18,"target":21,"name":"hall","limits":{"low":5,"high":30},"uptime":0}
console.log(await remote.get(["limits", "high"]));   // 30
console.log(await remote.proxy.target.set(25));      // undefined: stored, after `set` accepted it
console.log(await remote.proxy.target.set(99).catch((error: PortalError) => `rejects: ${error.code}, "${error.message}"`)); // rejects: failed, "outside the limits"
console.log(await remote.proxy.nudge.call(2));       // 27

// Both programs end: the interval stops, and each portal closes.
clearInterval(timer);
visitor.close();
home.close();
```

In the repository this is `example.ts`, which imports the packages by path. After `pnpm install` at the repository's root, `node --conditions=source example.ts` prints the schema on one line (the one shown in [The schema](#the-schema)), and then:

```
{"celsius":18,"target":21,"name":"hall","limits":{"low":5,"high":30},"uptime":0}
30
undefined
rejects: failed, "outside the limits"
27
```

The target 25 is stored, after `set` accepts it. `set` rejects 99, and the target stays 25. `nudge` with 2 then returns 27. `uptime` is 0 because the example ends within its first second. [The other side: `envFromActions`](#the-other-side-envfromactions) explains how `remote` is called.

## The properties

Each property is created by its factory function. All fields are optional except `of` (for `createArray`), `type` (for `createCustom`) and `call` (for `createFunction`):

| Factory | Type | Fields |
| --- | --- | --- |
| `createNumber` | `number` | `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createString` | `string` | `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createBoolean` | `boolean` | `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createAny` | `any` | `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createArray` | `array` | `of`, `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createCustom` | A custom type name | `type`, `value`, `unit`, `description`, `writable`, `get`, `set` |
| `createFunction` | `function` | `description`, `input`, `output`, `call` |
| `createObject` | `object` | Its properties, by name: `createObject({ low: createNumber(), high: createNumber() })`. A description of the object itself goes in a second argument: `createObject({ ... }, { description: "the range a target is taken in" })` |

A number is a finite JavaScript number. `unit` and `description` are strings. A field that a factory does not have does not compile: the compiler rejects `call` on a number, and a `set` that takes a string on a number.

A value of the type `any` is any value that a payload can carry: a record, a list, a string, a number, a boolean or null, and, over the bytes of `cbor`, also bytes, as a `Uint8Array`. Nothing about it is checked. A function is not such a value and cannot be sent: when a function is given as the value, the reply is `failed`, and over `json` a function inside a record is omitted and one inside a list arrives as `null`, as `JSON.stringify` writes them. The type parameter of `createAny` declares the type that you expect the value to have: `store`, `get`, `set` and `call` use that type, and so does the other side under `proxy`. Without a type parameter, the type is `unknown`. Here is a list of books, and a function that takes a record and returns a list:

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

On the other side, `envFromActions<typeof properties>` has the same types: `remote.proxy.books.get()` resolves to a `Book[]`, and `remote.proxy.titles.call({ from: 1962 })` to a `string[]`.

An array is a list of values of one shape. `of` declares what one element is, in either of the two forms of a function's `input`: one value factory, such as `of: createNumber()`, or values by name, such as `of: { title: createString(), year: createNumber() }`, in which case an element is an object with each of the names exactly once and nothing else. An array is itself a value factory, so it can be the `of` of another array. Unlike a value of the type `any`, an array is validated: a value is accepted if it is a list and every element matches `of`, and anything else is rejected with `failed`, as a value of another type is. The element type follows from `of`: below, `books` is a `{ title: string; year: number }[]`, and `store`, `get`, `set`, `call` and the other side under `proxy` use that type. Here are the books on a shelf, and a function that returns a list of strings:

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
console.log(await shelf.actions.set([["books"], [{ title: "Ubik" }]]).catch((error) => error.code)); // failed: a book with no year is rejected
console.log(JSON.stringify((await shelf.actions.schema()).children?.[0]));  // the node of `books`, as the schema section shows it
```

On the other side, `envFromActions<typeof properties>` has the same types: `remote.proxy.books.get()` resolves to a `{ title: string; year: number }[]`, and `remote.proxy.titles.call(1962)` to a `string[]`.

A value can also have a custom type, created with `createCustom`. `type` is the type name reported in the schema. Its meaning is for the two sides to agree on: the env stores the value and the name without interpreting either. It treats the value as it treats a value of the type `any`: whatever a payload can carry, stored and passed along as one value, with nothing checked. The type parameter declares the type that you expect the value to have, as with `createAny`. A side that does not know the type name can still read the value. The name cannot be one of the env's built-in types (`number`, `string`, `boolean`, `any`, `array`, `function`, `object`), and it cannot be empty; otherwise `createCustom` throws a `TypeError`. Here is the colour that a lamp is set to, which another program can display as that colour:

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

## Values: stored by the env, with optional `get` and `set`

`value` is the initial value. If it is omitted, the initial value is 0, the empty string, false or null, or, for an array, its own empty list.

- **Stored by the env.** The env stores every value that has no `get`: a number, a string, a boolean, an array, or a value of the type `any` or of a custom type as one value. A value that is set replaces it. The initial value is set when the env is created, and is not passed to `set`.
- **`get`.** It is called each time the value is read, and its return value is the value. Nothing is stored for such a value: it has no `value`, and it is not in `store`.
- **`set`.** It is called with a value that the other side sets, before the env stores it. To reject the value, it throws: the other side gets `failed` with the thrown message, or the code and the message of a thrown `PortalError`, and the stored value stays unchanged. It returns nothing.

`get`, `set` and `call` may return a promise. The env waits for it, and a promise that rejects counts as a throw.

## What can be set

The other side may set a value if the value has `writable: true` and there is somewhere to put the value:

- a value with no `get`: the env stores it, after calling `set` if there is one;
- a value with `get` and `set`: the value is passed to `set`.

So a value with `get` and no `set` cannot be set, even with `writable`. `writable` in the schema reports exactly this, and a `set` of something that cannot be set fails with `denied`.

An array is a value like the others here: it is set as a whole, by the same rules.

## Direct access: `store`

`env.store` holds what the env stores: each value that has no `get`, by name, and each object as a nested store.

```ts
thermostat.store.celsius += 1;
const high: number = thermostat.store.limits.high;
```

Reading returns the stored value. Assigning sets it without calling `set`, and the other side reads the new value immediately. Observers are notified, as described in [Change notifications: `observe`](#change-notifications-observe). `store` has the types of the factories: `store.limits.high` is a `number`, a wrong name does not compile, and neither does a value with `get` or a function. An object is not assigned as a whole: its values are. A value of the type `any` is assigned as a whole, whatever it holds. So is an array, and its elements have the type that `of` declares. A value of a custom type is assigned like a value of the type `any`.

A stored array, or a stored value of the type `any`, is the env's own list or record: when you change it in place, such as with `push`, the other side reads the change immediately. Observers are not notified of such a change until you report it with `env.changed`.

## Functions

A function has `call`, and `input` declares what it takes:

- No `input`: `call` receives `undefined` as its input, and any payload that was sent is ignored.
- One value factory, such as `input: createNumber({ unit: "°C" })`: `call` receives one value of its type. The payload must be that one value. With `createAny` it may be anything, or absent: `call` receives the payload unchanged, and `undefined` when the call sent no payload. `createCustom` is treated as `createAny` is. With `createArray` it must be a list in which every element matches the array's `of`, both here and among values by name.
- An object of value factories, such as `input: { celsius: createNumber(), label: createString() }`: `call` receives one object with those names. The payload must be an object with each of the names exactly once and nothing else, each with a value of its type, in any order.

A payload that does not match is rejected with `failed` and the message "the payload does not match the expected type", and `call` does not run.

`call` receives the caller as its second argument, after the input: `call: (input, caller) => …`. The caller is the other side of the connection, as the portals core passes it to an action: `caller.who` is the sender's identity, as reported by the ether, `caller.connection` is the connection's id, and `caller.call` calls the visitor back. A function with no `input` receives `undefined` first:

```ts
greet: createFunction({ output: createString(), call: (_input, caller): string => `hello, ${caller.who}` }),
```

The return value of `call` is the result, of the type of `output`. With no `output`, the call has no result, and the return value is ignored. With `createAny` as `output`, the return value is the result as it is, and when `call` returns nothing, the call has no result. An error that `call` throws is handled like one from `set`: `failed` with the message, or the code of a thrown `PortalError`. A code that is not one of `denied`, `unknown`, `failed`, `gone` and `timeout` becomes `failed`.

A `call` or a `get` that is written inside the env's own definition and returns a value read from that env must declare its return type, as `(degrees): number =>` does above, or `get: (): number => thermostat.store.target + 1` for a `get`. TypeScript cannot infer the env's type from inside its own definition, and without the annotation it stops with the errors TS7022 and TS7023, also when the body is in braces. A `call` that returns nothing, or a value that it computes from its arguments, needs no annotation, and neither does `set`.

## The actions

A path is a list of names from the env down, such as `["limits", "high"]`. The empty list `[]` is the env itself.

| Action | Payload | Result | Errors |
| --- | --- | --- | --- |
| `schema` | None: any payload is ignored | What the env holds, as one node | |
| `get` | A path | The value there. For an object, a map of its properties' values by name, recursively | `unknown`, `denied` |
| `set` | `[path, value]` | Nothing | `unknown`, `denied`, `failed` |
| `call` | `[path]` or `[path, payload]` | What the function returns, or nothing | `unknown`, `denied`, `failed`, or the error that the function threw |
| `observe` | `[path]` starts, `[path, true]` stops | Nothing | `unknown`, `denied` |

- `unknown`: nothing is at the path, the path is not a list of strings, or the payload has the wrong form.
- `denied`: the action is not possible on what is there. A function has no value to get, set or observe, an object cannot be set as a whole, a value that cannot be set is not set, and only a function can be called.
- `failed`: the value is not of the property's type, the payload does not match what the function takes, or your own function threw an error. A list with an element that does not match `of` is not of its array's type.

A map of values omits functions, since a function has no value. A name in a path must match a property name exactly, and is compared only with the names of the properties: `["limit"]` and `["constructor"]` find nothing.

A value of the type `any` appears in a map of values under its name, unchanged, and `get` and `set` at its path handle it as a whole. A path does not go into it: with a record at `["settings"]`, `["settings", "mode"]` finds nothing. The same holds for an array: with a list at `["books"]`, `["books", "0"]` finds nothing. It also holds for a value of a custom type.

## The schema

The schema is one node, for the env itself. A node has:

| Key | Description |
| --- | --- |
| `key` | Its name among its siblings, in every node of a `children` list |
| `type` | `number`, `string`, `boolean`, `any`, `array`, `function` or `object`, or the name of a custom type |
| `meta` | Any other information about it. Omitted when there is none |
| `of` | With `array`: what one element is, as a node |
| `children` | With `object`: its properties as a list, in order, each a node |

What `meta` may contain, in this order:

| Key | Description |
| --- | --- |
| `description` | A string, if the property has one |
| `unit` | A string, if the property has one |
| `writable` | `true` if `set` accepts a value there |
| `input` | With a function: what it takes, as a node |
| `output` | With a function: what it returns, as a node |

A node under `input` or `output` describes a value that is passed, not a property. It has `type`, a `meta` with `description` and `unit` when either is set, and `children` when it takes values by name. It has no `key`, and its `meta` has no `writable`, `input` or `output`.

The node under `of` has the same form, since an element is a value and not a property, and it has its own `of` when an element is an array.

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

And the node of `books`, on the shelf in [The properties](#the-properties):

```json
{ "key": "books", "type": "array", "meta": { "description": "the books on the shelf", "writable": true }, "of": { "type": "object", "children": [
  { "key": "title", "type": "string" },
  { "key": "year", "type": "number" }
] } }
```

## Through the portals core

`createEnv({ id, description, properties })` returns the env: `{ id, description, type, actions, store, changed }`. For `portal.expose`, it provides its id, description, type and five actions, which are the actions of its type, and you add `allow` next to it: `portal.expose({ ...thermostat, allow: () => true })` accepts every visitor. To `@describe`, it replies `{ id, description, type: "env", actions: {} }`: an env lists no actions of its own, since its type defines what it responds to.

Any other option of `expose` goes next to it as well: `portal.expose({ ...thermostat, allow: (caller) => caller.who === "alice" })`.

## The other side: `envFromActions`

`envFromActions(env)` takes what `portal.open` resolves to, or anything else with `call(action, payload)`. It returns an object with the type's four actions, each taking a path, plus `observe` (see [Change notifications: `observe`](#change-notifications-observe)) and `proxy`:

```ts
const remote = envFromActions<typeof properties>(await visitor.open("thermostat"));

await remote.schema();             // the whole node; remote.schema(["target"]) is the node there
await remote.get();                // everything; remote.get(["limits", "high"]) is the value there
await remote.set(["target"], 25);
await remote.call(["nudge"], 2);   // 27
```

Each sends its action with the payload from the table in [The actions](#the-actions): `get` sends the path, `set` sends `[path, value]`, and `call` sends `[path]` when there is no payload, and `[path, payload]` otherwise. `schema` returns the node at the path, found by `key`, and rejects with `unknown` when nothing is there, as `get` does. Errors from the env arrive unchanged.

Under `proxy` are the env's names, one step per name. The last name is one of the five actions, performed at the place before it:

```ts
await remote.proxy.target.set(25);      // remote.set(["target"], 25)
await remote.proxy.limits.high.get();   // remote.get(["limits", "high"])
await remote.proxy.nudge.call(2);       // remote.call(["nudge"], 2)
await remote.proxy.get();               // remote.get([]): everything
await remote.proxy.target.schema();     // remote.schema(["target"])
await remote.proxy.limits.observe(fn);  // remote.observe(["limits"], fn)
```

A property named after one of the five is one more step: for a property called `set`, `remote.proxy.limits.set.set(5)` sets it. `then` cannot be reached with dots, so that a place is never mistaken for a promise: use the list instead, `remote.get(["then"])`. A call that ends in any other name, such as `remote.proxy.nudge(2)`, immediately throws a `PortalError` with the code `unknown`, and nothing is sent. So does converting a place to a string or to JSON, since `toString` and `toJSON` are names like any other. Nothing is sent until the call at the end, and the same place is the same object each time.

The type parameter declares what the env holds. It is either the env's properties object, `typeof properties`, which you can import into a separate program with a type-only import (`import type { properties } from "./thermostat.ts"`), or a shape written by hand, such as `{ target: number; limits: { low: number; high: number }; nudge(degrees: number): number }`. With it:

- Under `proxy`, a value has `get`, `set`, `observe` and `schema`, an object has `get`, `observe`, `schema` and its names, and a function has `call` and `schema`, all with the types of the env. A wrong name, a value of another type, `set` on an object, `observe` on a function, and a function called with an argument that it does not take do not compile.
- A value of the type `any` is one value, whatever it holds, and `proxy` has no names inside it. The same holds for an array and for a value of a custom type.
- In a shape written by hand, an object is an object of the env, and an array type is a value: `{ books: Book[] }` makes `proxy.books.get()` resolve to a `Book[]`, with no names under it. So in such a shape, write a value of the type `any` that holds a record as `unknown`, and one that holds a list as the list's type.
- Whether a value can be set is up to the env.

With no type parameter, any name is accepted and everything is `unknown`.

## Change notifications: `observe`

A caller can be notified when a value of the env changes. It observes a place with the action `observe`, and from then on the env calls the caller's action `changed` with the path of each change there. The caller then reads what it needs with `get`.

### On the env's side

`observe` takes `[path]` to start and `[path, true]` to stop: `[["limits"]]` observes both limits, and `[[]]` the whole env. `[path, false]` is the same as `[path]`. It returns nothing. Nothing at the path, or a payload of the wrong form, results in `unknown`, and a path that leads to a function, which has no value, results in `denied`. Starting twice counts as one observation, and stopping what is not observed does nothing. `allow` is called for `observe` as for any action.

The observer is the caller's connection. When a value changes, the env calls `caller.call("changed", path)` for every observer of the path that changed, of a path above it, or of a path under it: an observer of `["limits"]` is notified of a change at `["limits", "high"]`, an observer of `["limits", "high"]` of one at `["limits"]`, and neither of one at `["celsius"]`. Each observer is notified once per change, including the caller that set the value. The notification is the path that changed, a list of names, and never the value.

A change is:

- a successful `set` by the other side;
- an assignment through `store` by your code;
- a call to `env.changed(path)` by your code: for a value with a `get`, whose changes the env cannot see, or after your code has changed a stored array or a stored value of the type `any` in place. A path that leads to no property is an invalid argument: `changed` throws a `TypeError`.

Values are not compared: assigning the current value again is also a change. Nothing waits for a notification either: the action or the assignment that caused it continues immediately. An observer whose notification fails with `gone` or `unknown` is removed, so a visitor that left, or that did not bring `changed`, is removed at the next change. Any other response is ignored.

Nothing indicates whether an env has `observe`: `@describe` replies as it does for any env, and an env without `observe` replies `unknown` to it.

### On the other side: `openEnv`, and `observe(fn)`

For notifications to arrive, the visitor must bring the action `changed` when it enters. `openEnv(portal, entering)` enters this way: `entering` is what `portal.open` takes, an id or its options, and any actions in the options are brought along with `changed`. It returns a promise of the other side, as `envFromActions` returns it, plus `close()`, which leaves. Options whose `actions` include `changed` are an invalid argument: the promise rejects with a `TypeError`. With types: `await openEnv<typeof properties>(visitor, "thermostat")`.

Under `proxy`, a value and an object have `observe(fn)`, but a function does not. `remote.observe(path, fn)` does the same at a path. Each returns a promise that resolves to a function that stops the notifications for that `fn`:

```ts
const stop = await remote.proxy.celsius.observe((celsius) => console.log(celsius));
```

- After each notification for the place, `fn` is called with what `get` returns there at that moment. It is not called at the start.
- Notifications that arrive together for one place lead to one read, and one call of each function.
- Several functions at one place share one observation: `observe` is sent for the first, and `[path, true]` when the last one stops.
- After `stop()`, its `fn` is not called any more. `stop()` returns a promise that settles when there is nothing more to wait for, and it never rejects.
- A read that fails after a notification calls no function, and leaves no unhandled rejection.
- An error thrown by `fn` is your code's own error. It is not returned to the env: it is rethrown separately, as an uncaught error.

A remote created by calling `envFromActions` directly receives no notifications: its `observe` rejects with a `PortalError` with the code `unknown`, whose message says to enter with `openEnv`, and nothing is sent.

Over a local ether, with a `fn` that passes each value on to the code that waits for it:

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

// After each change under `limits`, `fn` is called with what `get` returns there at that moment. Here it passes the
// value on to the promise that `next()` returned.
type Limits = { low: number; high: number };
let hand = (limits: Limits): void => {};
const next = () => new Promise<Limits>((resolve) => (hand = resolve));
const stop = await remote.proxy.limits.observe((limits) => hand(limits));

let told = next();
thermostat.store.limits.high = 28;        // your own code changes a value under `limits`
console.log(JSON.stringify(await told));  // {"low":5,"high":28}

told = next();
await remote.proxy.limits.low.set(10);    // the visitor sets one itself, and is notified too
console.log(JSON.stringify(await told));  // {"low":10,"high":28}

// `fn` is not called any more, and the env stops notifying the visitor. Then both programs end.
await stop();
remote.close();
home.close();
```

## Using the env without a portal

The five actions are plain functions in `env.actions`, and need no portal. `observe` takes a second argument, the caller, as the portals core passes it to an action: anything with a `connection` and a `call`, which the env calls with `"changed"` and the path. `call` takes the caller as an optional second argument, and passes it on to the function: a function that reads the caller needs one.

For example:

```ts
await thermostat.actions.schema();
await thermostat.actions.get(["limits", "high"]);   // 30
await thermostat.actions.set([["target"], 25]);
await thermostat.actions.call([["nudge"], 2]);      // 27
await thermostat.actions.observe([["target"]], { connection: "alice", call: async (action, path) => console.log(action, path) });
```

Each returns a promise. An error from the env itself rejects it with a `PortalError`: its code, with the code as its message, or `failed` with "the payload does not match the expected type". An error thrown by your own `get`, `set` or `call` rejects it unchanged. Through the portals core, the core replies to that error as it does for any action that throws.

## Exports

| Name | Description |
| --- | --- |
| `createEnv` | The env, from `{ id, description, properties }` |
| `createNumber`, `createString`, `createBoolean`, `createAny`, `createArray`, `createCustom` | The factory functions for values |
| `createFunction`, `createObject` | The factory functions for functions and objects |
| `envFromActions` | The other side of an env of this type, from what `open` resolves to |
| `openEnv` | The other side, entered so that it is notified of changes |
| `Env`, `Store`, `EnvActions`, `Path`, `Node` | The env, its store, its actions, a path, a node of the schema |
| `Remote`, `Place` | What `envFromActions` and `openEnv` return, and a place under its `proxy` |
| `Property`, `Properties`, `ValueProperty`, `ObjectProperty`, `FunctionProperty`, `Input`, `Values`, `Maker` | A property as its factory function returns it, and what a function takes |

## Files

| File | Description |
| --- | --- |
| `src/index.ts` | The factory functions, the env, `envFromActions` and `openEnv`, and their types |
| `example.ts` | The example above |
| `tests/alone.ts` | The env without a portal: every result and every error, `store`, arrays, custom types, and `observe` with stubs for the callers |
| `tests/portal.ts` | The env through the portals core over a local ether, as in the example: the description, the schema, the results and the error codes. Also values of the type `any` and arrays over `json` and over `cbor`, and `observe` |
| `tests/remote.ts` | The other side through `envFromActions`, over a local ether: what each call sends and its result, the errors, and the places of `proxy`. Also `openEnv`, with `observe` at a place |
| `tests/types.ts` | What the types reject: the compiler checks it, and it is never run |
| `tests/support/ask.ts` | The table of calls that `alone.ts` and `portal.ts` share, and how a call's result is shown |

## Testing

Run the tests in the repository, after `pnpm install` at its root, which links the packages to each other by name. There, a package that imports another of the four gets that package's source, not its built `dist`: `--conditions=source` tells Node to do so.

From this folder:

```sh
for check in alone portal remote; do
  node --conditions=source tests/$check.ts
done
```

Each file prints a line for each check and ends with `PASS, n checks` or `FAIL, k of n checks`. When `FRAMES_OUT` is set to a file path, `tests/portal.ts` appends every frame that was sent to that file, one per line, for `check.mjs` of the portals paradigm.

`tests/types.ts` is checked by the compiler: each line under `// @ts-expect-error` is one expected type error, and the compiler fails when the error it expects is missing. From the root of the repository:

```sh
pnpm typecheck
```
