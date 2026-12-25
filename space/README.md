# A space

A space has named properties: values that are read and set, functions that are called, and objects with their own properties. You declare the properties in one statement, with a factory function for each, and the space handles the five actions of its type with them. The space stores the values itself. If a value is stored elsewhere, or must be validated first, you provide your own functions for it. Another program enters the space through the portals core, and `spaceFromActions` lets it call the space by property name: `remote.proxy.target.set(25)`. A program that enters with `openSpace` is also notified of each change: `remote.proxy.celsius.observe(fn)`.

It implements the type `space` the same way as the space library in C: the same five actions, the same payloads and the same error codes. The schema is the same too, with four additions: the types `any` and `array`, custom types, and numbers that are not integers or do not fit in 32 bits. A program that can use a space built with the library in C can use this one if the space uses none of these additions.

The package ships compiled JavaScript with type declarations, as an ES module. TypeScript resolves the types when your project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that sets `module: commonjs` without setting `moduleResolution` does not find them. In the repository, the source files are TypeScript, which Node 22.18 or later runs directly. From the portals core, `@ceil-portals/core`, the package uses only `PortalError`, the type `Caller`, and the types `Core` and `OpenOptions` for `openSpace`. It has no other dependencies.

The package is on npm. Install it together with the portals core:

```sh
npm install @ceil-portals/space@beta @ceil-portals/core@beta
```

## An example

```ts
import { createCore, type PortalError } from "@ceil-portals/core";
import { createLocalEther } from "@ceil-portals/ether";
import { createSpace, createNumber, createString, createObject, createFunction, spaceFromActions } from "@ceil-portals/space";

// ── the space: its properties and their values, in one place ──

const properties = {
  celsius: createNumber({ value: 18, unit: "°C", description: "the temperature now" }),

  target: createNumber({
    value: 21, unit: "°C", writable: true, description: "the target temperature",
    // optional: runs when a visitor sets it, before the space stores the value. Throwing rejects the value.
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

  uptime: createNumber({
    unit: "s", description: "seconds since it started",
    get: () => Math.floor(performance.now() / 1000),   // optional: called each time it is read
  }),

  nudge: createFunction({
    description: "moves the target up, and returns the new target",
    input: createNumber({ unit: "°C", description: "the degrees to move up by" }),
    output: createNumber({ unit: "°C", description: "the new target" }),
    call: (degrees): number => (thermostat.store.target += degrees),
  }),
};

const thermostat = createSpace({ id: "thermostat", description: "a thermostat", properties });

// ── with the portals core: exposed like any other actions ──

const ether = createLocalEther();
const home = createCore({ ether });
home.expose({ ...thermostat, allow: () => true });

// This program's own code reads and changes what the space stores.
const timer = setInterval(() => {
  const { celsius, target } = thermostat.store;
  if (celsius !== target) thermostat.store.celsius += celsius < target ? 1 : -1;
}, 2000);

// ── another program enters it ──

// `typeof properties` provides the space's names and types. In a separate program, import them with a type-only import.
const visitor = createCore({ ether: ether.peer() });
const remote = spaceFromActions<typeof properties>(await visitor.open("thermostat"));

console.log(JSON.stringify(await remote.schema()));  // the schema: every property, its type, unit, description
console.log(JSON.stringify(await remote.get()));     // {"celsius":18,"target":21,"name":"hall","limits":{"low":5,"high":30},"uptime":0}
console.log(await remote.get(["limits", "high"]));   // 30
console.log(await remote.proxy.target.set(25));      // undefined: stored, after `set` accepted it
console.log(await remote.proxy.target.set(99).catch((error: PortalError) => `rejects: ${error.code}, "${error.message}"`)); // rejects: failed, "outside the limits"
console.log(await remote.proxy.nudge.call(2));       // 27

// Both programs end: the interval stops, and each core closes.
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

The target 25 is stored, after `set` accepts it. `set` rejects 99, and the target stays 25. `nudge` with 2 then returns 27. `uptime` is 0 because the example ends within its first second. [The visitor's side: `spaceFromActions`](#the-visitors-side-spacefromactions) explains how `remote` is called.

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
| `createObject` | `object` | Its properties, by name: `createObject({ low: createNumber(), high: createNumber() })`. A description of the object itself goes in a second argument: `createObject({ ... }, { description: "the allowed range of the target" })` |

A number is a finite JavaScript number. `unit` and `description` are strings. A field that a factory does not have does not compile: the compiler rejects `call` on a number, and a `set` that accepts a string on a number.

A value of the type `any` is any value that a payload can carry: a record, a list, a string, a number, a boolean or null, and, over the bytes of `cbor`, also bytes, as a `Uint8Array`. Nothing about it is checked. A function is not such a value and cannot be sent: when the value is a function, the reply is `failed`, and over `json` a function inside a record is omitted and one inside a list arrives as `null`, as `JSON.stringify` writes them. The type parameter of `createAny` declares the type that you expect the value to have: `store`, `get`, `set` and `call` use that type, and so does `proxy` on the visitor's side. Without a type parameter, the type is `unknown`. Here is a list of books, and a function that accepts a record and returns a list:

```ts
import { createSpace, createAny, createFunction } from "@ceil-portals/space";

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

const shelf = createSpace({ id: "shelf", properties });

await shelf.actions.set([["books"], [{ title: "Solaris", year: 1961 }, { title: "Dune", year: 1965 }]]);
console.log(JSON.stringify(await shelf.actions.get(["books"])));                    // [{"title":"Solaris","year":1961},{"title":"Dune","year":1965}]
console.log(JSON.stringify(await shelf.actions.call([["titles"], { from: 1962 }])));  // ["Dune"]
```

On the visitor's side, `spaceFromActions<typeof properties>` has the same types: `remote.proxy.books.get()` resolves to a `Book[]`, and `remote.proxy.titles.call({ from: 1962 })` to a `string[]`.

An array is a list of values of one shape. `of` declares what one element is, in either of the two forms of a function's `input`: one value factory, such as `of: createNumber()`, or values by name, such as `of: { title: createString(), year: createNumber() }`, in which case an element is an object with each of the names exactly once and nothing else. An array is itself a value factory, so it can be the `of` of another array. Unlike a value of the type `any`, an array is validated: a value is accepted if it is a list and every element matches `of`, and anything else is rejected with `failed`, as a value of another type is. The element type follows from `of`: below, `books` is a `{ title: string; year: number }[]`. `store`, `get`, `set` and `call` use that type, and so does `proxy` on the visitor's side. Here are the books on a shelf, and a function that returns a list of strings:

```ts
import { createSpace, createArray, createFunction, createNumber, createString } from "@ceil-portals/space";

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

const shelf = createSpace({ id: "shelf", properties });

shelf.store.books = [...shelf.store.books, { title: "Dune", year: 1965 }];
console.log(JSON.stringify(await shelf.actions.get(["books"])));            // [{"title":"Solaris","year":1961},{"title":"Dune","year":1965}]
console.log(JSON.stringify(await shelf.actions.call([["titles"], 1962])));  // ["Dune"]
console.log(await shelf.actions.set([["books"], [{ title: "Ubik" }]]).catch((error) => error.code)); // failed: a book with no year is rejected
console.log(JSON.stringify((await shelf.actions.schema()).children?.[0]));  // the node of `books`, as the schema section shows it
```

On the visitor's side, `spaceFromActions<typeof properties>` has the same types: `remote.proxy.books.get()` resolves to a `{ title: string; year: number }[]`, and `remote.proxy.titles.call(1962)` to a `string[]`.

A value can also have a custom type, created with `createCustom`. `type` is the type name reported in the schema. Its meaning is for the two sides to agree on: the space stores the value and the name without interpreting either. It treats the value as it treats a value of the type `any`: whatever a payload can carry, stored and passed along as one value, with nothing checked. The type parameter declares the type that you expect the value to have, as with `createAny`. A side that does not know the type name can still read the value. The name cannot be one of the space's built-in types (`number`, `string`, `boolean`, `any`, `array`, `function`, `object`), and it cannot be empty; otherwise `createCustom` throws a `TypeError`. Here is the colour that a lamp is set to, which another program can display as that colour:

```ts
import { createSpace, createCustom } from "@ceil-portals/space";

const properties = {
  color: createCustom<string>({ type: "color", value: "#ff8800", writable: true, description: "the colour of the light" }),
};

const lamp = createSpace({ id: "lamp", properties });

console.log(JSON.stringify((await lamp.actions.schema()).children?.[0]));  // {"key":"color","type":"color","meta":{"description":"the colour of the light","writable":true}}
await lamp.actions.set([["color"], "#0088ff"]);
console.log(await lamp.actions.get(["color"]));                            // #0088ff
```

## Values: stored by the space, with optional `get` and `set`

`value` is the initial value. If it is omitted, the initial value is 0, the empty string, false or null, or, for an array, its own empty list.

- **Stored by the space.** The space stores every value that has no `get`: a number, a string, a boolean, an array, or a value of the type `any` or of a custom type as one value. A value that is set replaces it. The initial value is set when the space is created, and is not passed to `set`.
- **`get`.** It is called each time the value is read, and its return value is the value. Nothing is stored for such a value: it has no `value`, and it is not in `store`.
- **`set`.** It is called with a value that a visitor sets, before the space stores it. To reject the value, it throws: the visitor receives `failed` with the thrown message, or the code and the message of a thrown `PortalError`, and the stored value stays unchanged. It returns nothing.

`get`, `set` and `call` may return a promise. The space waits for it, and a promise that rejects counts as a throw.

## What can be set

A visitor may set a value if the value has `writable: true` and is one of these:

- a value with no `get`: the space stores it, after calling `set` if there is one;
- a value with `get` and `set`: the value is passed to `set`.

So a value with `get` and no `set` cannot be set, even with `writable`. `writable` in the schema reports exactly this, and a `set` of something that cannot be set fails with `denied`.

An array is a value like the others here: it is set as a whole, by the same rules.

## Direct access: `store`

`space.store` contains what the space stores: each value that has no `get`, by name, and each object as a nested store.

```ts
thermostat.store.celsius += 1;
const high: number = thermostat.store.limits.high;
```

Reading returns the stored value. Assigning sets it without calling `set`, and visitors can read the new value immediately. Observers are notified, as described in [Change notifications: `observe`](#change-notifications-observe). `store` has the types of the factories: `store.limits.high` is a `number`, a wrong name does not compile, and neither does a value with `get` or a function. An object is not assigned as a whole: its values are. A value of the type `any` is assigned as a whole, whatever it contains. So is an array, and its elements have the type that `of` declares. A value of a custom type is assigned like a value of the type `any`.

A stored array, or a stored value of the type `any`, is the space's own list or record: when you change it in place, such as with `push`, visitors can read the change immediately. Observers are not notified of such a change until you report it with `space.changed`.

## Functions

A function has `call`, and `input` declares its input:

- No `input`: `call` receives `undefined` as its input, and any payload that was sent is ignored.
- One value factory, such as `input: createNumber({ unit: "°C" })`: `call` receives one value of its type. The payload must be that one value. With `createAny` it may be anything, or absent: `call` receives the payload unchanged, and `undefined` when the call sent no payload. `createCustom` is treated as `createAny` is. With `createArray` it must be a list in which every element matches the array's `of`, both here and among values by name.
- An object of value factories, such as `input: { celsius: createNumber(), label: createString() }`: `call` receives one object with those names. The payload must be an object with each of the names exactly once and nothing else, each with a value of its type, in any order.

A payload that does not match is rejected with `failed` and the message "the payload does not match the expected type", and `call` does not run.

`call` receives the caller as its second argument, after the input: `call: (input, caller) => …`. The caller is the side that made the call, as the portals core passes it to an action: `caller.who` is the sender's identity, as reported by the ether, `caller.connection` is the connection's id, and `caller.call` calls the visitor back. A function with no `input` receives `undefined` first:

```ts
greet: createFunction({ output: createString(), call: (_input, caller): string => `hello, ${caller.who}` }),
```

The return value of `call` is the result, of the type of `output`. With no `output`, the call has no result, and the return value is ignored. With `createAny` as `output`, the return value is the result as it is, and when `call` returns nothing, the call has no result. An error that `call` throws is handled like one from `set`: `failed` with the message, or the code of a thrown `PortalError`. A code that is not one of `denied`, `unknown`, `failed`, `gone` and `timeout` becomes `failed`.

A `call` or a `get` that is written inside the space's own definition and returns a value read from that space must declare its return type, as `(degrees): number =>` does above, or `get: (): number => thermostat.store.target + 1` for a `get`. TypeScript cannot infer the space's type from inside its own definition, and without the annotation it stops with the errors TS7022 and TS7023, also when the body is in braces. A `call` that returns nothing, or a value that it computes from its arguments, needs no annotation, and neither does `set`.

## The actions

A path is a list of names from the space down, such as `["limits", "high"]`. The empty list `[]` is the space itself.

| Action | Payload | Result | Errors |
| --- | --- | --- | --- |
| `schema` | None: any payload is ignored | The space's schema, as one node | |
| `get` | A path | The value at the path. For an object, a map of its properties' values by name, recursively | `unknown`, `denied` |
| `set` | `[path, value]` | Nothing | `unknown`, `denied`, `failed` |
| `call` | `[path]` or `[path, payload]` | What the function returns, or nothing | `unknown`, `denied`, `failed`, or the error that the function threw |
| `observe` | `[path]` starts, `[path, true]` stops | Nothing | `unknown`, `denied` |

- `unknown`: no property is at the path, the path is not a list of strings, or the payload has the wrong form.
- `denied`: the action is not possible on the property at the path. A function has no value to get, set or observe, an object cannot be set as a whole, a value that cannot be set is not set, and only a function can be called.
- `failed`: the value is not of the property's type, the payload does not match the function's input, or your own function threw an error. A list with an element that does not match `of` is not of its array's type.

A map of values omits functions, since a function has no value. A name in a path must match a property name exactly, and is compared only with the names of the properties: `["limit"]` and `["constructor"]` find nothing.

A value of the type `any` appears in a map of values under its name, unchanged, and `get` and `set` at its path handle it as a whole. A path does not go into it: with a record at `["settings"]`, `["settings", "mode"]` finds nothing. The same applies to an array: with a list at `["books"]`, `["books", "0"]` finds nothing. It also applies to a value of a custom type.

## The schema

The schema is one node, for the space itself. A node has:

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
| `writable` | `true` if a visitor may set the value |
| `input` | With a function: its input, as a node |
| `output` | With a function: its output, as a node |

A node under `input` or `output` describes a value that is passed, not a property. It has `type`, a `meta` with `description` and `unit` when either is set, and `children` when the input is values by name. It has no `key`, and its `meta` has no `writable`, `input` or `output`.

The node under `of` has the same form, since an element is a value and not a property, and it has its own `of` when an element is an array.

For the thermostat above, the schema is:

```json
{ "type": "object", "children": [
  { "key": "celsius", "type": "number", "meta": { "description": "the temperature now", "unit": "°C" } },
  { "key": "target", "type": "number", "meta": { "description": "the target temperature", "unit": "°C", "writable": true } },
  { "key": "name", "type": "string", "meta": { "description": "the name of this thermostat", "writable": true } },
  { "key": "limits", "type": "object", "children": [
    { "key": "low", "type": "number", "meta": { "unit": "°C", "writable": true } },
    { "key": "high", "type": "number", "meta": { "unit": "°C", "writable": true } }
  ] },
  { "key": "uptime", "type": "number", "meta": { "description": "seconds since it started", "unit": "s" } },
  { "key": "nudge", "type": "function", "meta": {
    "description": "moves the target up, and returns the new target",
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

`createSpace({ id, description, properties })` returns the space: `{ id, description, type, actions, store, changed, onClose }`. For `core.expose`, it provides its id, description, type and five actions, which are the actions of its type, and `onClose`, which removes the observer of a connection that has ended. You add `allow` next to it: `core.expose({ ...thermostat, allow: () => true })` accepts every visitor. To `@describe`, it replies `{ id, description, type: "space", actions: {} }`: a space lists no actions, since its type defines them.

Any other option of `expose` goes next to it as well: `core.expose({ ...thermostat, allow: (caller) => caller.who === "alice" })`. Your own `onClose` replaces the space's, so call the space's from it, as shown in [On the host's side](#on-the-hosts-side).

## The visitor's side: `spaceFromActions`

`spaceFromActions(space)` accepts what `core.open` resolves to, or anything else with `call(action, payload)`. It returns an object with the type's five actions, each of which accepts a path (for `observe`, see [Change notifications: `observe`](#change-notifications-observe)), and `proxy`:

```ts
const remote = spaceFromActions<typeof properties>(await visitor.open("thermostat"));

await remote.schema();             // the whole node; remote.schema(["target"]) is the node at that path
await remote.get();                // everything; remote.get(["limits", "high"]) is the value at that path
await remote.set(["target"], 25);
await remote.call(["nudge"], 2);   // 27
```

Each sends its action with the payload from the table in [The actions](#the-actions): `get` sends the path, `set` sends `[path, value]`, and `call` sends `[path]` when there is no payload, and `[path, payload]` otherwise. `schema` returns the node at the path, found by `key`, and rejects with `unknown` when no property is at the path, as `get` does. Errors from the space arrive unchanged.

Under `proxy` are the space's properties, one step per name. The last name is one of the five actions, performed on the property before it:

```ts
await remote.proxy.target.set(25);      // remote.set(["target"], 25)
await remote.proxy.limits.high.get();   // remote.get(["limits", "high"])
await remote.proxy.nudge.call(2);       // remote.call(["nudge"], 2)
await remote.proxy.get();               // remote.get([]): everything
await remote.proxy.target.schema();     // remote.schema(["target"])
await remote.proxy.limits.observe(fn);  // remote.observe(["limits"], fn)
```

A property named after one of the five is one more step: for a property called `set`, `remote.proxy.limits.set.set(5)` sets it. `then` cannot be reached with dots, so that a property under `proxy` is never mistaken for a promise: use a path instead, `remote.get(["then"])`. A call that ends in any other name, such as `remote.proxy.nudge(2)`, immediately throws a `PortalError` with the code `unknown`, and nothing is sent. So does converting a property under `proxy` to a string or to JSON, since `toString` and `toJSON` are names like any other. Nothing is sent until the call at the end, and the same property is the same object each time.

The type parameter declares what the space contains. It is either the space's properties object, `typeof properties`, which you can import into a separate program with a type-only import (`import type { properties } from "./thermostat.ts"`), or a shape written by hand, such as `{ target: number; limits: { low: number; high: number }; nudge(degrees: number): number }`. With it:

- Under `proxy`, a value has `get`, `set`, `observe` and `schema`, an object has `get`, `observe`, `schema` and its properties, and a function has `call` and `schema`, all with the types of the space. A wrong name, a value of another type, `set` on an object, `observe` on a function, and a function called with an argument that it does not accept do not compile.
- A value of the type `any` is one value, whatever it contains, and `proxy` has no names inside it. The same applies to an array and to a value of a custom type.
- In a shape written by hand, an object is an object of the space, and an array type is a value: `{ books: Book[] }` makes `proxy.books.get()` resolve to a `Book[]`, with no names under it. So in such a shape, write a value of the type `any` that contains a record as `unknown`, and one that contains a list as the list's type.
- Whether a value can be set is up to the space.

With no type parameter, any name is accepted and everything is `unknown`.

## Change notifications: `observe`

A caller can be notified when a value of the space changes. It observes a path with the action `observe`, and from then on the space calls the caller's action `changed` with the path of each change there. The caller then reads what it needs with `get`.

### On the host's side

The payload of `observe` is `[path]` to start and `[path, true]` to stop: `[["limits"]]` observes both limits, and `[[]]` the whole space. `[path, false]` is the same as `[path]`. The action returns nothing. A path that leads to no property, or a payload of the wrong form, results in `unknown`, and a path that leads to a function, which has no value, results in `denied`. Starting twice counts as one observation, and stopping what is not observed does nothing. `allow` is called for `observe` as for any action.

The observer is the caller's connection. When a value changes, the space calls `caller.call("changed", path)` for every observer of the path that changed, of a path above it, or of a path under it: an observer of `["limits"]` is notified of a change at `["limits", "high"]`, an observer of `["limits", "high"]` of one at `["limits"]`, and neither of one at `["celsius"]`. Each observer is notified once per change, including the caller that set the value. The payload of the notification is the path that changed, a list of names, and never the value.

The core cannot queue a call while too many calls and replies of the connection wait (see `entries` in [the core's limits](../core/README.md#limits)). The space then makes the call again until the core can queue it, so the observer is notified later, but still once per change.

A change is:

- a successful `set` by a visitor;
- an assignment through `store` by your code;
- a call to `space.changed(path)` by your code: for a value with a `get`, whose changes the space cannot see, or after your code has changed a stored array or a stored value of the type `any` in place. A path that leads to no property is an invalid argument: `changed` throws a `TypeError`.

Values are not compared: assigning the current value again is also a change. Nothing waits for a notification either: the action or the assignment that caused it continues immediately.

An observer is removed when its connection ends. The space's `onClose` does this, and `core.expose({ ...thermostat, allow })` passes it to the core. If you provide your own `onClose`, call the space's from it:

```ts
core.expose({
  ...thermostat,
  allow: () => true,
  onClose: (caller, error) => {
    thermostat.onClose(caller);
    console.log(caller.connection, "is gone:", error.code);
  },
});
```

An observer whose notification fails with `gone` or `unknown` is removed too. So a visitor that did not provide `changed` is removed at the first change that it observes, and if you do not call the space's `onClose`, a visitor that left is removed in the same way. Any other response is ignored.

Nothing indicates whether a space has `observe`: `@describe` replies as it does for any space, and a space without `observe` replies `unknown` to it.

### On the visitor's side: `openSpace`, and `observe(fn)`

For notifications to arrive, the visitor must provide the action `changed` when it enters. `openSpace(core, target)` enters this way: `target` is the same as for `core.open`, an id or its options, and any actions in the options are provided along with `changed`. It returns a promise that resolves to what `spaceFromActions` returns, plus `close()`, which closes the connection. Options whose `actions` include `changed` are an invalid argument: the promise rejects with a `TypeError`. With types: `await openSpace<typeof properties>(visitor, "thermostat")`.

Under `proxy`, a value and an object have `observe(fn)`, but a function does not. `remote.observe(path, fn)` does the same at a path. Each returns a promise that resolves to a function that stops the notifications for that `fn`:

```ts
const stop = await remote.proxy.celsius.observe((celsius) => console.log(celsius));
```

- After each notification for the path, `fn` is called with what `get` returns there at that moment. It is not called at the start.
- Notifications that arrive together for one path lead to one read, and one call of each function.
- Several functions that observe one path share one observation: `observe` is sent for the first, and `[path, true]` when the last one stops.
- After `stop()`, its `fn` is not called any more. `stop()` returns a promise that settles when there is nothing more to wait for, and it never rejects.
- A read that your core cannot queue, because too many calls and replies of the connection wait, is made again until the core can queue it. Any other read that fails after a notification calls no function, and leaves no unhandled rejection.
- An error thrown by `fn` is your code's own error. It is not returned to the space: it is rethrown separately, as an uncaught error.

A remote created by calling `spaceFromActions` directly receives no notifications: its `observe` rejects with a `PortalError` with the code `unknown`, whose message refers to `openSpace`, and nothing is sent.

Over a local ether, with a `fn` that passes each value on to the code that waits for it:

```ts
import { createCore } from "@ceil-portals/core";
import { createLocalEther } from "@ceil-portals/ether";
import { createSpace, createNumber, createObject, openSpace } from "@ceil-portals/space";

const properties = {
  celsius: createNumber({ value: 18, unit: "°C" }),
  limits: createObject({ low: createNumber({ value: 5, writable: true }), high: createNumber({ value: 30, writable: true }) }),
};
const thermostat = createSpace({ id: "thermostat", properties });

const ether = createLocalEther();
const home = createCore({ ether });
home.expose({ ...thermostat, allow: () => true });

// The visitor enters with `openSpace`, which provides the action `changed` for the space to call.
const visitor = createCore({ ether: ether.peer() });
const remote = await openSpace<typeof properties>(visitor, "thermostat");

// After each change under `limits`, `fn` is called with what `get` returns there at that moment. Here it resolves, with
// that value, the promise that `next()` returned.
type Limits = { low: number; high: number };
let resolveNext = (limits: Limits): void => {};
const next = () => new Promise<Limits>((resolve) => (resolveNext = resolve));
const stop = await remote.proxy.limits.observe((limits) => resolveNext(limits));

let update = next();
thermostat.store.limits.high = 28;          // your own code changes a value under `limits`
console.log(JSON.stringify(await update));  // {"low":5,"high":28}

update = next();
await remote.proxy.limits.low.set(10);      // the visitor sets one itself, and is notified too
console.log(JSON.stringify(await update));  // {"low":10,"high":28}

// `fn` is not called any more, and the space stops notifying the visitor. Then both programs end.
await stop();
remote.close();
home.close();
```

## Using a space without a core

The five actions are plain functions in `space.actions`, and need no core. The second parameter of `observe` is the caller, as the portals core passes it to an action: anything with a `connection` and a `call`, which the space calls with `"changed"` and the path. `space.onClose(caller)` removes the observer again. The caller is an optional second parameter of `call`, which passes it on to the function: a function that reads the caller needs one.

For example:

```ts
await thermostat.actions.schema();
await thermostat.actions.get(["limits", "high"]);   // 30
await thermostat.actions.set([["target"], 25]);
await thermostat.actions.call([["nudge"], 2]);      // 27
await thermostat.actions.observe([["target"]], { connection: "alice", call: async (action, path) => console.log(action, path) });
```

Each returns a promise. An error from the space itself rejects it with a `PortalError`: its code, with the code as its message, or `failed` with "the payload does not match the expected type". An error thrown by your own `get`, `set` or `call` rejects it unchanged. Through the portals core, the core replies to that error as it does for any action that throws.

## Exports

| Name | Description |
| --- | --- |
| `createSpace` | The space, from `{ id, description, properties }` |
| `createNumber`, `createString`, `createBoolean`, `createAny`, `createArray`, `createCustom` | The factory functions for values |
| `createFunction`, `createObject` | The factory functions for functions and objects |
| `spaceFromActions` | The visitor's side of a space, from what `open` resolves to |
| `openSpace` | The visitor's side of a space that it enters, notified of changes |
| `Space`, `Store`, `SpaceActions`, `Path`, `Node` | The space, its store, its actions, a path, a node of the schema |
| `Remote`, `RemoteProperty` | What `spaceFromActions` and `openSpace` return, and a property under its `proxy` |
| `Property`, `Properties`, `ValueProperty`, `ObjectProperty`, `FunctionProperty`, `Input`, `Values`, `Factory` | A property as its factory function returns it, the input of a function, and a factory function |

## Files

| File | Description |
| --- | --- |
| `src/index.ts` | The factory functions, the space, `spaceFromActions` and `openSpace`, and their types |
| `example.ts` | The example above |
| `tests/alone.ts` | The space without a core: every result and every error, `store`, arrays, custom types, and `observe` with stubs for the callers |
| `tests/core.ts` | The space through the portals core over a local ether, as in the example: the description, the schema, the results and the error codes. Also values of the type `any` and arrays over `json` and over `cbor`, and `observe` |
| `tests/remote.ts` | The visitor's side through `spaceFromActions`, over a local ether: what each call sends and its result, the errors, and the properties under `proxy`. Also `openSpace`, with `observe` at a path |
| `tests/types.ts` | What the types reject: the compiler checks it, and it is never run |
| `tests/support/ask.ts` | The table of calls that `alone.ts` and `core.ts` share, and how a call's result is shown |

## Testing

Run the tests in the repository, after `pnpm install` at its root, which links the packages to each other by name. There, a package that imports another one gets that package's source, not its built `dist`: `--conditions=source` tells Node to do so.

From this folder:

```sh
for check in alone core remote; do
  node --conditions=source tests/$check.ts
done
```

Each file prints a line for each check and ends with `PASS, n checks` or `FAIL, k of n checks`. When `FRAMES_OUT` is set to a file path, `tests/core.ts` appends every frame that was sent to that file, one per line, for `check.mjs` of the portals paradigm.

`tests/types.ts` is checked by the compiler: each line under `// @ts-expect-error` is one expected type error, and the compiler fails when the error it expects is missing. From the root of the repository:

```sh
pnpm typecheck
```
