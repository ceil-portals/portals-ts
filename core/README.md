# The portals core

Portals lets one compute environment reach another: a browser page, a server, a phone app, a microcontroller. One side exposes actions under a name, and the other enters that name and calls them. The side that enters is the visitor, and the side that exposes is the host, which can call the visitor back. This package is the core that does the work: you provide an ether, which carries frames over your medium, and the core gives you the actions of other programs to call.

It complies with CEIL Portals, version 1, as defined by [the portals paradigm](https://github.com/ceil-portals/portals-paradigm).

The package ships compiled JavaScript with type declarations, as an ES module. TypeScript resolves the types when your project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that sets `module: commonjs` without setting `moduleResolution` does not find them. In the repository, the source files are TypeScript, which Node 22.18 or later runs directly. The package has no dependencies.

Install it from npm:

```sh
npm install @ceil-portals/core
```

## An example

```ts
import { createPortal } from "@ceil-portals/core";
import { createLocalEther } from "@ceil-portals/ether";

// Two ends of one medium. Over a real medium, each program has its own ether.
const ether = createLocalEther();

// One program exposes actions under a name.
const home = createPortal({ ether });
home.expose({
  id: "sensor",
  actions: {
    read: () => ({ celsius: 21 }),
    rename: (name: string, caller) => `${name}, as ${caller.who} asked`,
  },
  allow: () => true,
});

// Another program enters the name and calls its actions.
const portal = createPortal({ ether: ether.peer({ who: "alice" }) });
const sensor = await portal.open("sensor");
const { celsius } = await sensor.call("read");
console.log(`the sensor reads ${celsius} degrees`);
console.log(await sensor.call("rename", "attic"));
sensor.close();
```

In the repository this is `example.ts`, which imports the packages by path. After `pnpm install` at the repository root, `node --conditions=source example.ts` prints:

```
the sensor reads 21 degrees
attic, as alice asked
```

## A portal

`createPortal({ ether, packager, extend })` returns a portal. Each portal serves one ether. It can expose actions under names, enter names that others expose, or both.

| Option | Description |
| --- | --- |
| `ether` | How frames travel over your medium. See [An ether](#an-ether) |
| `packager` | How a frame is represented as data. Default: `json`. See [A packager](#a-packager) |
| `extend` | Replaces or adds any member of the portal. See [`extend`](#extend) |

The portal sends automatically, in a microtask, as soon as the code that is running now finishes: one frame for each connection that has something to send. Calls made before then travel in one frame.

`portal.close()` removes everything that the portal exposes, leaves every visit, and detaches the ether. A later `expose` or `open` attaches the ether again.

## Exposing actions under a name

```ts
portal.expose({
  id: "sensor",
  description: "A temperature sensor",
  actions: { read: () => ({ celsius: 21 }) },
  allow: (caller, action) => caller.who === "alice" || action === "@enter" || action === "read",
  onOpen: (caller) => console.log(caller.connection, "came in"),
  onClose: (caller, error) => console.log(caller.connection, "is gone:", error.code),
});
```

| Key | Description |
| --- | --- |
| `id` | The name that visitors enter. It is a fixed id of 1 to 36 visible ASCII characters, each from `!` to `~`. Put a human-readable name in `description` |
| `actions` | An object of functions, keyed by name. A name cannot start with `@` |
| `description` | A string. Optional |
| `type` | The name of a type that the exposed actions implement, such as `env`, the type of `@ceil-portals/env`. Optional. When it is set, `@describe` returns `{ id, description, type, actions }`, with no actions in `actions` |
| `allow(caller, action)` | Returns whether this caller may use this action. It is called for every call, including `@enter` and `@describe`. If it denies `@enter`, the caller cannot enter, whatever other actions it would allow. Above, `alice` may call everything, and anyone else may enter and call `read`. If `allow` is omitted, no visitor is accepted. To accept every visitor, say so explicitly: `allow: () => true` |
| `onOpen(caller)` | Called when a visitor's connection opens |
| `onClose(caller, error)` | Called when a connection that had opened ends, whichever side ended it |

An action is `(payload, caller) => value`, where the value may be a promise. What it returns, or what its promise resolves to, is the result of the call. An action that returns a value is replied to immediately, and one that returns a promise is replied to when the promise settles.

`caller` is the other side of the connection, `{ connection, who, call, close }`:

- `connection`: the connection's id, which is the visitor's id in that connection. The visitor creates a new one each time it enters, and it is the same on both sides.
- `who`: the sender's identity, as reported by the ether. It can be any value, and it is `undefined` when the ether identifies nobody. The core passes it on, and drops any frame of the connection that comes from anyone else.
- `call`: `caller.call("name", payload)` calls the visitor back.
- `close`: `caller.close()` ends the connection.

When `allow` is called for `@enter`, there is no connection yet. `caller.call` still exists, but a call through it rejects with `gone`.

Exposing an id that is already exposed throws, and so do invalid arguments. `portal.unexpose(id)` removes what is exposed under the id: nobody can enter it any more, and its visitors are notified that it is gone.

## Entering a name

```ts
const sensor = await portal.open("sensor");

const shop = await portal.open({
  id: "shop",
  actions: { progress: (step) => console.log(step) },
  onClose: (error) => console.log("the shop is gone:", error.code),
  timeout: 5000,
});
```

`open` returns a promise that resolves to the host's side once the visitor is accepted.

| Key | Description |
| --- | --- |
| `id` | The name to enter |
| `actions` | Actions that you provide for the host to call back |
| `onClose(error)` | Called when the connection ends after it had opened, whichever side ended it |
| `timeout` | How many milliseconds to wait to be accepted. After that, the promise rejects with `timeout`, and the visitor leaves. If omitted, the visitor waits indefinitely |
| `link` | The link of the ether to enter over, for an ether that has several |

A rejected visitor gets the error that the other side sent: the promise rejects with `denied` when the visitor is denied, and with `gone` when the other side reports that it exposes nothing under the name. Invalid arguments reject with a `TypeError`. A `timeout` must be a number of milliseconds from 0 to 2147483647, and anything else is an invalid argument.

`await portal.describe(id)` enters, asks what is exposed under the id, and leaves. It resolves to `{ id, description, actions }`, where `actions` has one `{}` for each action name. For what is exposed with a `type`, it resolves to `{ id, description, type, actions }`, and `actions` is empty.

## Calling

The host's side is `{ id, call, close }`.

```ts
const reading = await sensor.call("read");
const order = await shop.call("checkout", { card: "tok_81" }, { timeout: 3000 });
sensor.close();
```

`call(action, payload, { timeout })` returns a promise that resolves to the action's result. Without a `timeout`, the call waits for its reply indefinitely. The payload can be any value that the packager can carry: any JSON value with `json`, and plain data and bytes with `cbor`. No payload and `null` are distinct: an action that is called with no payload receives `undefined`, and a call to an action that returns nothing resolves to `undefined`.

The payload is copied when `call` is made, so later changes to it do not change what is sent. If the payload cannot be packed, `call` rejects with a `TypeError`, and the connection is unchanged. If an action returns a value that cannot be packed, the call is replied to with `failed`.

`close()` leaves, and the connection ends on both sides.

A visitor's actions are called the same way, with a `caller` that is the host. Its `connection` is the same one that the host's actions see, and its `call` calls the host's actions. Its `who` is `undefined`, because the core records who began a connection only on the host's side.

## Errors

A call that does not produce a value rejects with a `PortalError`, which is an `Error` with a `code`.

| Code | Meaning |
| --- | --- |
| `denied` | The host does not allow this caller to call this action, or does not accept the visitor |
| `unknown` | The other side has no such action |
| `failed` | The action threw, its value could not be packed, or something in a frame could not be read |
| `gone` | The connection has ended because a side left, what was exposed was removed, or the other side does not know the connection |
| `timeout` | The call, or `open`, waited longer than its `timeout` |

With `gone` and `timeout`, the result of the call is unknown. A call that is still waiting when its connection ends rejects with `gone`.

An action that throws a `PortalError` replies with the error's code and message. A `PortalError` created without a message replies with its code alone. Anything else that an action throws produces the reply `failed`, with the thrown message.

```ts
import { PortalError } from "@ceil-portals/core";

const actions = {
  pay: (cart: { items: unknown[] }) => {
    if (cart.items.length === 0) throw new PortalError("denied", "the cart is empty");
    return charge(cart);
  },
};
```

`allow`, `onOpen` and `onClose` are your code. When one of them throws, the error propagates to whoever called the portal. For a frame that arrived, that is the ether. The portal writes its state before it calls them. When `allow` throws during a call, the call is replied to first, as if its action had thrown: with the code of a `PortalError`, or with `failed`.

## Pluggable parts

A portal is a flat list of named functions, its members, and nothing else. Each member takes one payload and the portal, `(payload, portal)`, and reaches every other member through the portal, as in `portal.say({ ... })`. `expose`, `open` and the other functions that you call are members too, so the portal that `createPortal` returns is that list itself.

A packager, an ether and `extend` all add more members. `createPortal` assembles the list in this order: the core's own members, the packager's two, the ether's, then the ones from `extend`. A later member replaces an earlier one with the same name. A member is a plain function with no `this`: anything it needs other than its payload, it reaches through the portal or keeps in its own closure.

### A packager

A packager is two members, and each has one job. Only the packager knows how a frame is represented as data. The core comes with three:

| Packager | Data |
| --- | --- |
| `json` | The JSON text of a frame, as a string |
| `jsonBytes` | The UTF-8 bytes of the same text, as a `Uint8Array` |
| `cbor` | The frame as CBOR, in the bytes that the portals library in C writes and reads, as a `Uint8Array` |

Both ends of a link must use the same packager. Use `cbor` to talk with a program that runs the portals library in C, such as the firmware of a small device. Use `json` or `jsonBytes` to talk with one that sends JSON text, such as a portal over HTTP. You can also write your own packager: an object with the two functions described below, `pack` and `unpack`, passed to `createPortal` as `packager`.

`json` writes a payload as `JSON.stringify` does. It rejects only what `JSON.stringify` rejects, such as a `bigint` or a value with a circular reference, and a payload that `JSON.stringify` turns into nothing, such as a function. Other values that are not JSON change on the way, with no error: a `Uint8Array` arrives as an object keyed by its indexes, a `Date` as a string, a `Map` as an empty object, `NaN` as `null`, `undefined` in an array as `null`, and a function inside an object is omitted. To carry bytes, use `cbor`.

`pack(frame)` returns the data of an entire frame. A frame is `{ from, to, sync, queue: [entry, ...] }` or `{ from, to, error: { code, message } }`, and an entry is `{ index, call, payload }`, `{ index, reply, payload }` or `{ index, reply, error }`. A payload of `undefined` means no payload, and `null` is a value in its own right.

`unpack(data)` returns the frame as plain data: objects with their own keys, arrays, strings, numbers, `true`, `false` and `null`, and, with `cbor`, bytes as a `Uint8Array`. If the data cannot be read at all, such as a string that is not JSON, bytes that are not UTF-8, or bytes that are not a `cbor` frame, it returns `undefined`.

A packager does not validate what it unpacks. The core unpacks each arriving frame once, and decides itself how each part is read: it drops data that is not a frame, and it reads an entry in full only when that entry is the next one to accept. The core also unpacks a frame that it has just packed. When it queues an entry of its own, it packs a frame around that entry and unpacks it again, to copy the entry and to detect a value that cannot be packed.

The ether and the packager must agree on the data, and the compiler checks that: an `Ether<string>` goes with `json`, and an `Ether<Uint8Array>` with `jsonBytes` or `cbor`.

#### `cbor`

`cbor` writes a frame as CBOR arrays in a fixed order, which the portals paradigm defines under "The frame as text and as bytes", byte for byte as the C library writes it.

A payload is plain data: integers, other numbers, strings, `true`, `false`, `null`, arrays, maps with string keys, and bytes as a `Uint8Array`. An integer whose absolute value is below 2^53 is written as an integer, and any other number as a 64-bit float. It also reads 16-bit and 32-bit floats from the other end. A key whose value is `undefined` is omitted, as `json` omits it. Anything that is not plain data, such as a function, a `bigint`, `undefined` in an array, or a string with a lone surrogate, cannot be packed, and `call` rejects with a `TypeError`. An instance of a class is written as a map of its own keys, so a `Date` and a `Map` both arrive as `{}`. The keys of a map come back in the order that JavaScript keeps for an object, with integer keys first.

When `unpack` cannot read a part, it returns that part in a form that the core handles as it would handle the same problem in JSON text, so the core behaves as the C library does:

- Bytes that are not an array starting with 0 or 3, with a `from` and a `to` as strings, are not a frame. The portal drops them.
- A `sync` or a `queue` that cannot be read, such as a number written in 9 bytes or an indefinite-length array, is `null`. The connection ends with `failed`.
- An entry whose index cannot be read is `null`. The connection ends with `failed` when the core reaches it.
- An entry that cannot be read in full keeps its index, and the index it replies to if that could be read, with `error: null` in place of the rest. The core skips it by its index when it is not the next one, and ends the connection with `failed` when it is. A payload that holds anything other than plain data, such as a tag or a map with a key that is not a string, turns its entry into one of these.
- In the ended frame, a code or a message that cannot be read is `null`, and a code that has no name is returned as its number. The core reads such a code as `failed`, and omits such a message.
- Items after the ones that the layout names are not read. A payload wrapped in zero bytes means no payload. An invalid UTF-8 byte in a string is read as U+FFFD.

### An ether

An ether is a set of functions for one medium. Every function of an ether joins the portal as a member, under its own name. The core calls three of them:

| Member | Description |
| --- | --- |
| `etherAttach(_, portal)` | Called at the portal's first `expose` or `open`, and again at the first one after `portal.close()`. Until then, the portal receives nothing from the medium. From then on, the ether passes every frame that arrives to `portal.receive({ data, link, who, shared })` |
| `etherSend({ data, link })` | Sends one frame. It must not throw: a frame that it cannot send is lost |
| `etherDetach()` | Called by `portal.close()`. Optional |

An ether can add any other members that its medium needs, and the core never calls them. For example, an ether whose medium must be polled adds a `poll` member: it is `(_, portal)` like any member, passes what arrived to `portal.receive`, and your code calls `portal.poll()`. A function of an ether with the same name as a member of the core replaces that member.

What an ether reports about a frame that arrived:

- `link`: which of its links the frame came on, as any value the ether chooses. The core stores it, and passes it back to `etherSend` with the frames of that connection. A visitor chooses the link to enter over with `open({ id, link })`.
- `who`: the sender's identity, as reported by the ether. It can be any value, and it is omitted when the ether identifies nobody. The core compares two of them with `===`, so the ether must give the same value for the same sender.
- `shared: true`: the frame came over a medium that other ends share, so it may have been meant for somebody else. The core then responds with the ended frame to a frame of an unknown connection only when that frame is addressed to a name that the core exposes.

A frame arrives whole or not at all. Each arrival is a separate value: an ether must not overwrite data that it has passed to `receive`.

The core has no timer for resending. Every frame carries all the unacknowledged entries, and when a frame arrives while some of the core's own entries are unacknowledged, the core resends them. When to resend after a silence is up to the medium. An ether whose medium can lose a frame without reporting it calls `portal.send()` from its own timer. Every connection that has unacknowledged entries then resends its frame:

```ts
const timer = setInterval(() => portal.send(), 2000);
```

The test `tests/lossy.ts` shows this, with a timer.

An ether over one `WebSocket`, with frames as text:

```ts
import type { Ether } from "@ceil-portals/core";

const socketEther = (socket: WebSocket): Ether<string> => ({
  etherAttach: (_, portal) => {
    socket.onmessage = (message) => portal.receive({ data: message.data });
  },
  etherSend: ({ data }) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(data);
  },
  etherDetach: () => socket.close(),
});

const socket = new WebSocket("wss://example.com/portal");
socket.onopen = async () => {
  const portal = createPortal({ ether: socketEther(socket) });
  const sensor = await portal.open("sensor");
};
```

A socket loses nothing while it is open, so this ether never resends. The portal is created once the socket is open, because a frame that is sent before then is lost. On a server, each socket is a link: the ether passes the socket as `link`, and sends each frame on the socket that `etherSend` receives.

### `extend`

`extend` replaces or adds any member. It is an object of members, or a function that takes the members so far and returns such an object, so that a replacement can reach the member it replaced:

```ts
const portal = createPortal({
  ether,
  extend: (base) => ({
    receive: (arrival, portal) => {
      console.log("in", arrival.data);
      return base.receive(arrival, portal);
    },
  }),
});
```

With this, every member that passes a frame to `receive` goes through the replacement. Some members are designed to be replaced:

- `random`: returns the 32 bits behind a visitor's id and behind the index that a host counts from.
- `allow`: called for every call into every name that the portal exposes. The core's version calls the `allow` that the name was exposed with.
- `soon`: decides when a connection's frame leaves. It receives a function, and the core's version runs it once, in a microtask. Replace it with a timer to send in batches, or store the functions and run them yourself to drive the portal manually. A replacement must not run the function during the call, because the member that called `soon` may still be changing a record. The frame that ends a connection does not wait for `soon`: it leaves immediately.
- `state`: where the state is kept. See [The state](#the-state).

A member under a new name is added the same way, and is reached through the portal like any other. It declares its own payload type:

```ts
type Counting = Portal & { count(what: string): number };
const counts: { [what: string]: number } = {};

const portal = createPortal({
  ether,
  extend: (base) => ({
    count: (what: string) => (counts[what] = (counts[what] ?? 0) + 1),
    etherSend: (frame, portal) => {
      (portal as Counting).count("frames");
      return base.etherSend(frame, portal);
    },
  }),
}) as Counting;
```

### The members

A `connection` is the record of one connection, as stored in the state.

| Member | Payload | Returns |
| --- | --- | --- |
| `expose` | `{ id, actions, description, type, allow, onOpen, onClose }` | Nothing |
| `unexpose` | An id | Nothing |
| `open` | An id, or `{ id, actions, onClose, timeout, link }` | A promise that resolves to the host's side |
| `describe` | An id | A promise that resolves to `{ id, description, actions }`, with `type` if what is exposed has one |
| `close` | Nothing | Nothing |
| `pack` | A frame | Its data |
| `unpack` | The data of a frame | The frame as plain data, or `undefined` if the data cannot be read |
| `etherAttach` | Nothing | Nothing |
| `etherSend` | `{ data, link }` | Nothing |
| `etherDetach` | Nothing | Nothing |
| `state` | Nothing | `{ exposed, connections, attached }`, everything that the portal remembers |
| `random` | Nothing | An unpredictable integer from 0 to 4294967295 |
| `allow` | `{ id, caller, action }`, where `id` is the name that the actions are exposed under | Whether the caller may use the action |
| `soon` | A function | Nothing. The function runs once, in a microtask |
| `receive` | `{ data, link, who, shared }`, a frame that arrived | Nothing |
| `begin` | `{ mine, theirs, host, link, who, actions, onClose }` | The record of a new connection, with the other side in it as `caller`. It is not stored yet |
| `take` | `{ connection, entry }`, the other side's next entry | Nothing. A call runs its action and queues the reply, and a reply settles the waiting call |
| `say` | `{ connection, entry }`, where the entry has no index yet | The entry's index, or nothing if nothing was queued |
| `send` | A connection, or nothing | Nothing. The connection's frame leaves soon. With no connection, every connection that has unacknowledged entries sends its frame |
| `end` | `{ connection, error }` | Nothing. The ended frame leaves, then `forget` runs |
| `forget` | `{ connection, error }` | Nothing. The record is removed, and everything that was waiting is rejected |
| `call` | `{ connection, action, payload, timeout }` | A promise that resolves to the reply's payload |

`src/types.ts` declares each of them with its types, as `Portal`.

## The state

Everything that a portal remembers is in two Maps and a flag, and the member `state` returns them: what the portal exposes, by id; its connections, by key; and `attached`, whether the ether is attached.

```ts
const { exposed, connections, attached } = portal.state();
exposed.get("sensor"); // what is exposed under "sensor", as `expose` recorded it
for (const connection of connections.values()) {
  console.log(connection.theirs, connection.queue.length); // the other side's id, and the number of this side's unacknowledged entries
}
console.log(attached); // true from the portal's first `expose` or `open` until `close()`
```

A connection is one plain record, and the members change it in place. It holds everything about the connection: its key, the two ids, whether this side is the host, the indexes, the unacknowledged entries, the calls that wait for a reply, its link, who began it, and the other side as the caller. A connection lasts for as long as `connections` holds its record. A member that receives a record checks that it is still there before going on, and a call through a record that is not there rejects with `gone`.

Replace `state` through `extend` to keep the state yourself. Your state may start without `attached`: the core treats that as not attached, and sets `attached` itself. A record holds functions, the resolve and reject functions of promises, and your own actions, so it cannot be written to disk as it is.

## Not included

- **Properties and a store.** These are in [`@ceil-portals/env`](../env/README.md): the env, a type of what is exposed, with the actions `schema`, `get`, `set`, `call` and `observe`, built on top of this package.
- **Typed actions.** A payload is whatever the packager carries, and `call` resolves to it as it arrives.
- **Limits, and expiry of quiet connections.** Nothing limits the size of a frame, the number of unacknowledged entries, or the number of visitors, and a visitor that disappears without leaving keeps its connection until what it entered is unexposed.
- **Automatic re-entry after `gone`.** Your code decides, and calls `open` again.
- **Resending on a timer.** The core has no timer for resending. When to resend after a silence is up to the ether.
- **Ethers.** The local ether, which connects portals in one process, and the two ethers for a request-response medium, such as HTTP, are in [`@ceil-portals/ether`](../ether/README.md). HTTP itself, built on those two, is in [`@ceil-portals/http`](../http/README.md). For any other medium, write an ether, as described in [An ether](#an-ether).

## Files

| File | Description |
| --- | --- |
| `src/index.ts` | The entry point: `createPortal`, the packagers, `PortalError` and the types |
| `src/types.ts` | All the types |
| `src/members.ts` | The core's own members, in the order a frame passes through them |
| `src/helpers.ts` | Pure functions that only compute a result from their arguments, and `PortalError` |
| `src/packagers/json.ts` | `json` and `jsonBytes` |
| `src/packagers/cbor.ts` | `cbor` |
| `example.ts` | The example above |
| `tests/` | The tests, and `support/harness.ts`, which they share |

## Testing

Run the tests in the repository, after `pnpm install` at its root, which links the packages to each other by name. There, a package that imports another of the four gets that package's source, not its built `dist`: `--conditions=source` tells Node to do so.

From this folder:

```sh
for check in rules paradigm face extend packagers cbor lossy; do
  node --conditions=source tests/$check.ts
done
```

Each file prints a line for each check and ends with `PASS, n checks` or `FAIL, k of n checks`. `tests/paradigm.ts` reads the paradigm's test cases from the paradigm's repository, `portals-paradigm`, next to this one, or from the folder that `PARADIGM` points to.

| File | Description |
| --- | --- |
| `tests/rules.ts` | The 19 rules of the frames, one by one. The test acts as the ether, and passes a portal hand-written frames |
| `tests/paradigm.ts` | The test cases of the portals paradigm, which every portals library is tested against: each valid frame is read from its text, and is packed to exactly its bytes and unpacked from them; no invalid frame is accepted; each byte string that is not a frame is dropped |
| `tests/face.ts` | The code that you write, end to end, over the local ether |
| `tests/extend.ts` | Members replaced, wrapped and added, a custom state, and a portal driven manually |
| `tests/packagers.ts` | `json`, `jsonBytes` and `cbor`: a frame packed and unpacked, data that is not a frame, and two portals end to end over bytes |
| `tests/cbor.ts` | `cbor` against the bytes of the C library: frames that two programs using it sent each other, payloads of every kind, and what a portal does with a part that it cannot read |
| `tests/lossy.ts` | Many calls each way while frames are lost, duplicated and reordered on their way to a local ether, and unacknowledged entries are resent |

If `FRAMES_OUT` is set to a file path, each test file appends to it every frame that a portal sent, one per line, as JSON text. The `check.mjs` of the portals paradigm then checks each frame against the frame's JSON Schema:

```sh
FRAMES_OUT=/tmp/frames.jsonl node --conditions=source tests/rules.ts
node ../../portals-paradigm/check.mjs /tmp/frames.jsonl
```
