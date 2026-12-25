# The portals core

Portals lets one compute environment reach another: a browser page, a server, a phone app, a microcontroller. One side exposes actions under a name, and the other enters that name and calls them. The side that enters is the visitor, and the side that exposes is the host, which can call the visitor back. One connection between a visitor and a host is a portal. This package is the core that does the work: you provide an ether, which carries frames over your medium, and the core gives you the actions of other programs to call.

It complies with CEIL Portals, version 1, as defined by [the portals paradigm](https://github.com/ceil-portals/portals-paradigm).

The package ships compiled JavaScript with type declarations, as an ES module. TypeScript resolves the types when your project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that sets `module: commonjs` without setting `moduleResolution` does not find them. In the repository, the source files are TypeScript, which Node 22.18 or later runs directly. The package has no dependencies.

Install it from npm:

```sh
npm install @ceil-portals/core@beta
```

## An example

```ts
import { createCore } from "@ceil-portals/core";
import { createLocalEther } from "@ceil-portals/ether";

// Two ends of one medium. Over a real medium, each program has its own ether.
const ether = createLocalEther();

// One program exposes actions under a name.
const home = createCore({ ether });
home.expose({
  id: "sensor",
  actions: {
    read: () => ({ celsius: 21 }),
    rename: (name: string, caller) => `${name}, as ${caller.who} asked`,
  },
  allow: () => true,
});

// Another program enters the name and calls its actions.
const core = createCore({ ether: ether.peer({ who: "alice" }) });
const sensor = await core.open("sensor");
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

## A core

`createCore({ ether, packager, extend, limits })` returns a core, the object that does the work in your program. Each core serves one ether. It can expose actions under names, open portals to names that others expose, or both.

| Option | Description |
| --- | --- |
| `ether` | How frames travel over your medium. See [An ether](#an-ether) |
| `packager` | How a frame is represented as data. Default: `json`. See [A packager](#a-packager) |
| `extend` | Replaces or adds any member of the core. See [`extend`](#extend) |
| `limits` | How many connections and unacknowledged entries the core can have, how long a frame can be, and how deep a payload can be nested. See [Limits](#limits) |

The core sends automatically, in a microtask, as soon as the code that is running now finishes: one frame for each connection that has something to send. Calls made before then travel in one frame.

`core.close()` removes everything that the core exposes, leaves every visit, and detaches the ether. A later `expose` or `open` attaches the ether again.

## Exposing actions under a name

```ts
core.expose({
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
| `actions` | An object of functions, keyed by name. A name cannot be empty or start with `@` |
| `description` | A string. Optional |
| `type` | The name of a type that the exposed actions implement, such as `space`, the type of `@ceil-portals/space`. Optional. When it is set, `@describe` returns `{ id, description, type, actions }`, with no actions in `actions` |
| `allow(caller, action)` | Returns whether this caller may use this action. To allow it, `allow` must return `true` synchronously. Any other value denies it, including a promise, so an async function denies everyone. `allow` is called for every call, including `@enter` and `@describe`. If it denies `@enter`, or throws for it, the caller cannot enter, whatever other actions it would allow. Above, `alice` may call everything, and anyone else may enter and call `read`. If `allow` is omitted, no visitor is accepted. To accept every visitor, say so explicitly: `allow: () => true` |
| `onOpen(caller)` | Called when a visitor's connection opens |
| `onClose(caller, error)` | Called when a connection that had opened ends, whichever side ended it |

An action is `(payload, caller) => value`, where the value may be a promise. What it returns, or what its promise resolves to, is the result of the call. An action that returns a value is replied to immediately, and one that returns a promise is replied to when the promise settles.

`caller` is the other side of the connection, `{ connection, who, call, close }`:

- `connection`: the connection's id, which is the visitor's id in that connection. The visitor creates a new one each time it enters, and it is the same on both sides.
- `who`: the sender's identity, as reported by the ether. It can be any value, and it is `undefined` when the ether identifies nobody. The core passes it on, and drops any frame of the connection that comes from anyone else.
- `call`: `caller.call("name", payload)` calls the visitor back.
- `close`: `caller.close()` ends the connection.

When `allow` is called for `@enter`, there is no connection yet. `caller.call` still exists, but a call through it rejects with `gone`.

Exposing an id that is already exposed throws, and so do invalid arguments. `core.unexpose(id)` removes what is exposed under the id: nobody can enter it any more, and its visitors are notified that it is gone.

## Entering a name

```ts
const sensor = await core.open("sensor");

const shop = await core.open({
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
| `actions` | Actions that you provide for the host to call back, as an object like the `actions` of `expose` |
| `description` | A description of what you provide, as a string. Optional. The host gets it when it calls `@describe` on you |
| `type` | The name of a type that your actions implement, such as `space`. Optional. When it is set, your description lists no actions |
| `onClose(error)` | Called when the connection ends after it had opened, whichever side ended it |
| `timeout` | How many milliseconds to wait to be accepted. After that, the promise rejects with `timeout`, and the visitor leaves. If omitted, the visitor waits indefinitely |
| `link` | The link of the ether to enter over, for an ether that has several |

A rejected visitor gets the error that the other side sent: the promise rejects with `denied` when the visitor is denied, with `failed` when the host has no slot for another visitor, and with `gone` when the other side reports that it exposes nothing under the name. It also rejects with `failed` when your core already has its largest number of visits. [Limits](#limits) explains both. When the host responds with a frame of [another version](https://github.com/ceil-portals/portals-paradigm#frames-of-another-version), the promise rejects with `failed` too. Invalid arguments reject with a `TypeError`. A `timeout` must be a number of milliseconds from 0 to 2147483647, and anything else is an invalid argument.

`await core.describe(id)` enters, asks what is exposed under the id, and leaves. It resolves to `{ id, description, actions }`, where `actions` has one `{}` for each action name. For what is exposed with a `type`, it resolves to `{ id, description, type, actions }`, and `actions` is empty.

A host can ask its visitor the same question: in an action, `await caller.call("@describe")` resolves to `{ description, type, actions }` for what the visitor provided with `open`. A visitor has no name, so its description has no `id`. A host can call no other name that starts with `@`: `caller.call` rejects with a `TypeError`.

## Calling

The host's side is `{ id, call, close }`.

```ts
const reading = await sensor.call("read");
const order = await shop.call("checkout", { card: "tok_81" }, { timeout: 3000 });
sensor.close();
```

`call(action, payload, { timeout })` returns a promise that resolves to the action's result. Without a `timeout`, the call waits for its reply indefinitely. The payload can be any value that the packager can carry: any JSON value with `json`, and plain data and bytes with `cbor`. By default, it can have at most 64 arrays and maps inside each other. To change this, set the [limit](#limits) `depth`. No payload and `null` are distinct: an action that is called with no payload receives `undefined`, and a call to an action that returns nothing resolves to `undefined`.

The payload is copied when `call` is made, so later changes to it do not change what is sent. If the payload cannot be packed, or is too long for a frame, `call` rejects with a `TypeError`, and the connection is unchanged. If an action returns a value that cannot be packed, or is too long, the call is replied to with `failed`. `call` also rejects with `failed`, and sends nothing, while too many of your calls in the connection wait for a reply. See [Limits](#limits).

`close()` leaves, and the connection ends on both sides.

A visitor's actions are called the same way, with a `caller` that is the host. Its `connection` is the same one that the host's actions see, and its `call` calls the host's actions. Its `who` is the identity of the sender that accepted you, as reported by the ether. From then on, the core drops any frame of the connection that comes from anyone else.

## Errors

A call that does not produce a value rejects with a `PortalError`, which is an `Error` with a `code`.

| Code | Meaning |
| --- | --- |
| `denied` | The host does not allow this caller to call this action, or does not accept the visitor |
| `unknown` | The other side has no such action |
| `failed` | The action threw, its value could not be packed or was too long for a frame, something in a frame could not be read, a frame of another version arrived, or a [limit](#limits) was reached |
| `gone` | The connection has ended because a side left, what was exposed was removed, the host ended the visitor's connection to accept another visitor, or the other side does not know the connection |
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

`allow`, `onOpen` and `onClose` are your code. When one of them throws, the error propagates to whoever called the core. For a frame that arrived, that is the ether. The core writes its state before it calls them. `unexpose` and `close` complete their work even if an `onClose` throws: every connection ends, the other `onClose` callbacks are called too, and then the first error is thrown. When `allow` throws while a visitor enters, the visitor is denied, as if `allow` had returned false. This error does not propagate, so catch it in `allow` if you want to log it. When `allow` throws during a call, the call is replied to first, as if its action had thrown: with the code of a `PortalError`, or with `failed`. When `allow` ends the connection, for example with `caller.close()`, the action does not run, whatever `allow` returns.

## Limits

A core limits how much other programs can make it store, how long a frame can be, and how deep a payload can be nested. Every limit has a default, and you can set each one:

```ts
const core = createCore({ ether, limits: { connections: 1000, frame: 65536 } });
```

| Limit | Default | Description |
| --- | --- | --- |
| `connections` | 64 | How many visitors the core can have at the same time, for all the names that it exposes together. It can also have that many visits, which are counted separately |
| `entries` | 256 | The limit in one connection for each of three numbers: the core's calls that wait for a reply, its unacknowledged entries, which are its calls and replies, and, if it is the host, the visitor's calls that run at the same time. An entry is acknowledged when a frame from the other side confirms that it arrived |
| `frame` | 1048576 | The length of the longest frame: in characters if the packager returns a string, as `json` does, and in bytes if it returns a `Uint8Array`, as `jsonBytes` and `cbor` do. Other data is not measured |
| `depth` | 64 | How many arrays and maps a payload can have inside each other. The packagers `json`, `jsonBytes` and `cbor` apply this limit. A custom packager is not bound by it |
| `quiet` | 60000 | For how many milliseconds a visitor must have been quiet before another visitor can get its slot. A visitor is quiet while no frame from it arrives |

`Infinity` switches a limit off, except `depth`. Its largest value is 512, because packing and unpacking nested data uses the stack of the JavaScript engine, which is limited. `createCore` throws a `TypeError` for a limit that is not a number, is too small or is too large. The smallest value is 256 for `frame` and 1 for the others.

What happens at each limit:

- **A visitor enters, and the core already has `connections` visitors.** If `allow` accepts the new visitor, it gets the slot of another one: the oldest visitor whose connection has not opened yet, or else the one that has been quiet longest, if that is at least `quiet` milliseconds. That visitor's connection ends with `gone`. If there is no such visitor, the new one is rejected with `failed`.
- **You enter a name, and the core already has `connections` visits.** `open` and `describe` reject with `failed`. No other visit ends.
- **You call, and `entries` of your calls in the connection wait for a reply.** `call` rejects with `failed` and the message "too many waiting calls or replies", and nothing is sent. The connection stays, and you can call again when one of the calls has ended. The same happens while `entries` of your entries in the connection are unacknowledged.
- **A visitor calls, and `entries` of its calls are running.** The host replies with `failed` immediately, and the action does not run. A call that is denied, or that names no action, gets its usual reply.
- **A visitor calls, and `entries` of the host's entries in the connection are unacknowledged.** The host defers the call. The visitor's next frame acknowledges those entries and carries the call again. The replies to running calls are always queued, so a host has at most twice `entries` unacknowledged entries in a connection. A visitor accepts and runs every call from its host, so `entries` does not limit how many replies it queues.
- **A frame that arrives is longer than `frame`.** The core drops it without unpacking it, as if the frame had been lost.
- **The entries to send do not fit in one frame.** The frame carries the oldest ones, and the others follow when those are acknowledged. An entry that does not fit in a frame by itself is not queued: `call` rejects with a `TypeError`, and a call whose result is too long is replied to with `failed`.
- **A payload has more than `depth` arrays and maps inside each other.** Only its call fails, and the connection stays open. The core does not send such a payload: `call` rejects with a `TypeError`, and a call with such a result is replied to with `failed`. When one arrives in a call, the core replies with `failed`, and the action does not run. When one arrives in a reply, the call that waits for it rejects with `failed`.

What to consider when you set them:

- A quiet visitor keeps its slot until another visitor needs it. A visitor is also quiet when it has nothing to send, or waits for the reply to a long call, unless its ether polls, as the client side of [`@ceil-portals/http`](../http/README.md) does. When its connection has ended, it can enter again.
- Set the same `frame` on both sides. If one side has a larger value, it can send a frame that the other side drops every time, and the entries in it never arrive. The portals library in C reads each frame into a buffer of a fixed size. To communicate with a program that uses it, set `frame` to the size of that buffer.
- Set the same `depth` on both sides too. If one side has a larger value, it can send a payload that the other side cannot read, and that call fails. The default is the same as in the portals libraries in C, Rust and Swift. The reply to `@describe` has up to 3 arrays and maps inside each other, so `describe` can fail if `depth` is less than 3 on either side.
- A call counts toward `entries` until its reply arrives or its `timeout` ends it, and an action that waits for its visitor, with `await caller.call(...)`, counts as a running call. So pass a `timeout` if the other side may never reply.

## Pluggable parts

A core is a flat list of named functions, its members, and nothing else. Each member takes one payload and the core, `(payload, core)`, and reaches every other member through the core. A name may contain a dot, as in `ether.send`: it is one member, called as `core["ether.send"]({ data, link })`. The part before the dot says where the member belongs: `packager` and `ether` are the two parts that plug in, `local` is what arrives for this side, and `remote` is what this side sends to the other side. `expose`, `open` and the other functions that you call are members too, so the core that `createCore` returns is that list itself.

A packager, an ether and `extend` all add more members. `createCore` assembles the list in this order: the core's own members, the packager's two as `packager.pack` and `packager.unpack`, the ether's as `ether.<name>`, then the ones from `extend`. A later member replaces an earlier one with the same name. A member is a plain function with no `this`: anything it needs other than its payload, it reaches through the core or keeps in its own closure.

### A packager

A packager is two members, `core["packager.pack"]` and `core["packager.unpack"]`, and each has one job. Only the packager knows how a frame is represented as data. The core comes with three:

| Packager | Data |
| --- | --- |
| `json` | The JSON text of a frame, as a string |
| `jsonBytes` | The UTF-8 bytes of the same text, as a `Uint8Array` |
| `cbor` | The frame as CBOR, in the bytes that the portals library in C writes and reads, as a `Uint8Array` |

Both ends of a link must use the same packager. Use `cbor` to talk with a program that runs the portals library in C, such as the firmware of a small device. Use `json` or `jsonBytes` to talk with one that sends JSON text, as a core over HTTP does by default. You can also write your own packager: an object with the two functions described below, `pack` and `unpack`, passed to `createCore` as `packager`.

`json` writes a payload as `JSON.stringify` does. It rejects only three kinds of payload: one that is nested deeper than the [limit](#limits) `depth` allows, one that `JSON.stringify` rejects, such as a `bigint` or a value with a circular reference, and one that `JSON.stringify` turns into nothing, such as a function. Other values that are not JSON change on the way, with no error: a `Uint8Array` arrives as an object keyed by its indexes, a `Date` as a string, a `Map` as an empty object, `NaN` as `null`, `undefined` in an array as `null`, and a function inside an object is omitted. To carry bytes, use `cbor`.

`pack(frame)` returns the data of an entire frame. A frame is `{ from, to, sync, queue: [entry, ...] }` or `{ from, to, error: { code, message } }`, and an entry is `{ index, call, payload }`, `{ index, reply, payload }` or `{ index, reply, error }`. A payload of `undefined` means no payload, and `null` is a value in its own right.

`unpack(data)` returns the frame as plain data: objects with their own keys, arrays, strings, numbers, `true`, `false` and `null`, and, with `cbor`, bytes as a `Uint8Array`. If the data cannot be read at all, such as a string that is not JSON, bytes that are not UTF-8, or bytes that are not a `cbor` frame, it returns `undefined`. For a frame of [another version](https://github.com/ceil-portals/portals-paradigm#frames-of-another-version), every packager, including a custom one, must return an object with `from`, `to` and the key `v`, which can have any value except `undefined`. If only the payload of an entry cannot be read, it returns the entry with `UNREADABLE`, a symbol that this package exports, as its payload. The core accepts such an entry, and only its call fails: the action is not called, and the reply is `failed`. If the entry is a reply, the call that waits for it rejects with `failed`.

With each of the three packagers above, a payload that is nested deeper than the core's [limit](#limits) `depth` allows is `UNREADABLE`. So `call` rejects such a payload with a `TypeError`, and a call whose result is nested too deep is replied to with `failed`. `depth` has no effect on a custom packager. Its two functions receive the core as their second argument, like every member, and can read the limits from `core.state()`.

Apart from this limit, a packager does not validate what it unpacks. The core unpacks each arriving frame once, and decides itself how each part is read: it drops data that is not a frame, it reads only the ids of a frame of another version, and it reads an entry in full only when that entry is the next one to accept. The core also unpacks a frame that it has just packed. When it queues an entry of its own, it packs a frame around that entry and unpacks it again, to copy the entry, to detect a value that cannot be packed, and to measure the frame.

The core adds up the lengths of these frames to decide how many entries one frame can carry. So the output of a packager must grow with its input: the data of a frame with several entries must not be longer than the data of separate frames with one entry each, added together. The three packagers above have this property, and a packager of your own must have it too. If `pack` throws for a frame that the core has to send, the connection ends with `failed`.

The ether and the packager must agree on the data, and the compiler checks that: an `Ether<string>` goes with `json`, and an `Ether<Uint8Array>` with `jsonBytes` or `cbor`.

#### `cbor`

`cbor` writes a frame as CBOR arrays in a fixed order, which the section [The frame as text and as bytes](https://github.com/ceil-portals/portals-paradigm#the-frame-as-text-and-as-bytes) of the portals paradigm defines, byte for byte as the C library writes it.

A payload is plain data: integers, other numbers, strings, `true`, `false`, `null`, arrays, maps with string keys, and bytes as a `Uint8Array`. An integer whose absolute value is below 2^53 is written as an integer, and any other number as a 64-bit float. It also reads 16-bit and 32-bit floats from the other end. A key whose value is `undefined` is omitted, as `json` omits it. Anything that is not plain data cannot be packed, such as a function, a `bigint`, `undefined` in an array, or a string with a lone surrogate: `call` rejects with a `TypeError`. An instance of a class is written as a map of its own keys, so a `Date` and a `Map` both arrive as `{}`. The keys of a map come back in the order that JavaScript keeps for an object, with integer keys first.

When `unpack` cannot read a part, it returns that part in a form that the core handles as it would handle the same problem in JSON text, so the core behaves as the C library does:

- Bytes that are not an array starting with an unsigned integer, with a `from` and a `to` as strings, are not a frame. The core drops them.
- An array that starts with an unsigned integer other than 0 and 3 is a frame of another version. It is returned as `{ from, to, v }`, where `v` is that integer, and nothing after the ids is read. The connection ends with `failed`.
- A `sync` or a `queue` that cannot be read, such as a number written in 9 bytes or an indefinite-length array, is `null`. The connection ends with `failed`.
- An entry whose index cannot be read is `null`. The connection ends with `failed` when the core reaches it.
- An entry that cannot be read in full keeps its index, and the index it replies to if that could be read, with `error: null` instead of the rest. The core skips it by its index when it is not the next one, and ends the connection with `failed` when it is.
- A payload that holds anything other than plain data, such as a tag or a map with a key that is not a string, or that is nested too deep, is `UNREADABLE`. Only its call fails.
- In the ended frame, a code or a message that cannot be read is `null`, and a code that has no name is returned as its number. The core reads such a code as `failed`, and omits such a message.
- Items after the ones that the layout names are not read. A payload wrapped in zero bytes means no payload. An invalid UTF-8 byte in a string is read as U+FFFD.

### An ether

An ether is a set of functions for one medium. Every function of an ether joins the core as a member, under `ether.` and its own name. The core calls three of them:

| Member | Description |
| --- | --- |
| `attach(_, core)` | Called at the core's first `expose` or `open`, and again at the first one after `core.close()`. Until then, the core receives nothing from the medium. From then on, the ether passes every frame that arrives to `core["local.receive"]({ data, link, who, shared, onlyResponds })` |
| `send({ data, link })` | Sends one frame. It must not throw: a frame that it cannot send is lost |
| `detach()` | Called by `core.close()`. Optional: without it, `core["ether.detach"]()` does nothing |

An ether can add any other members that its medium needs, and the core never calls them. For example, an ether whose medium must be polled adds a `poll` member: it is `(_, core)` like any member, passes what arrived to `core["local.receive"]`, and your code calls `core["ether.poll"]()`. Every function of an ether is under `ether.<name>`, so an ether never replaces a member of the core. To replace one, use [`extend`](#extend).

What an ether reports about a frame that arrived:

- `link`: which of its links the frame came on, as any value the ether chooses. The core stores it, and passes it back to `send` with the frames of that connection. A visitor chooses the link to enter over with `open({ id, link })`.
- `who`: the sender's identity, as reported by the ether. It can be any value, and it is omitted when the ether identifies nobody. The core compares two of them with `===`, so the ether must give the same value for the same sender.
- `shared: true`: the frame came over a medium that other ends share, so it may have been meant for somebody else. The core then responds with the ended frame to a frame of an unknown connection only when that frame is addressed to a name that the core exposes.
- `onlyResponds: true`: the core can send over this link only in response to a frame, as a server can over HTTP. While some of its entries in a connection are unacknowledged, the core then responds to every frame of that connection.

A frame arrives whole or not at all. Each arrival is a separate value: an ether must not overwrite data that it has passed to `local.receive`.

The core sends a frame when a call or a reply is queued, and when it has accepted entries of a frame that arrived, which its own frame then acknowledges. A frame that only acknowledges entries gets no frame in return. Every frame carries all the unacknowledged entries, or the oldest ones that fit in a frame. So an ether can replace a frame that is not sent yet with the connection's next one, and the next frame makes up for one that was lost.

The core has no timer for resending. When to resend after a silence is up to the medium. An ether whose medium can lose a frame without reporting it calls `core["remote.send"]()` from its own timer, at an interval that must be longer than the round-trip time. Both sides need such a timer, because a core that has unacknowledged entries itself does not respond to a frame that is only resent. Every connection that has unacknowledged entries then resends its frame:

```ts
const timer = setInterval(() => core["remote.send"](), 2000);
```

The test `tests/lossy.ts` shows this, with a timer.

An ether over one `WebSocket`, with frames as text:

```ts
import type { Ether } from "@ceil-portals/core";

const socketEther = (socket: WebSocket): Ether<string> => ({
  attach: (_, core) => {
    socket.onmessage = (message) => core["local.receive"]({ data: message.data });
  },
  send: ({ data }) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(data);
  },
  detach: () => socket.close(),
});

const socket = new WebSocket("wss://example.com/portal");
socket.onopen = async () => {
  const core = createCore({ ether: socketEther(socket) });
  const sensor = await core.open("sensor");
};
```

A socket loses nothing while it is open, so this ether never resends. The core is created once the socket is open, because a frame that is sent before then is lost. On a server, each socket is a link: the ether passes the socket as `link`, and sends each frame on the socket that `send` receives.

### `extend`

`extend` replaces or adds any member. It is an object of members, or a function that takes the members so far and returns such an object, so that a replacement can reach the member it replaced:

```ts
const core = createCore({
  ether,
  extend: (base) => ({
    "local.receive": (arrival, core) => {
      console.log("in", arrival.data);
      return base["local.receive"](arrival, core);
    },
  }),
});
```

With this, every member that passes a frame to `local.receive` goes through the replacement. Some members are designed to be replaced:

- `random`: returns the 32 bits behind a visitor's id and behind the index that a host counts from.
- `allow`: called for every call into every name that the core exposes. The core's version calls the `allow` that the name was exposed with, and returns whether that returned `true`. Only `true` allows, also from a replacement: any other value denies, including a promise.
- `schedule`: decides when a connection's frame leaves. It receives a function, and the core's version runs it once, in a microtask. Replace it with a timer to send in batches, or store the functions and run them yourself to drive the core manually. A replacement must not run the function during the call, because the member that called `schedule` may still be changing a record. The frame that ends a connection does not wait for `schedule`: it leaves immediately.
- `state`: where the state is kept. See [The state](#the-state).

A name with a dot is replaced like any other: `extend: { "ether.send": send }` replaces the ether's `send`, and its `attach`, `detach` and other functions stay. A replacement reaches the member it replaced as `base["ether.send"]` or `base["packager.pack"]`.

A call that the core accepted counts as running until the core's own `remote.reply` is called for it. So if you replace `local.dispatch`, `local.call` or `remote.reply`, make sure that each call still reaches the core's own `remote.reply` once. Otherwise, the number of running calls never goes down, and a host that has reached its [limit](#limits) runs no further call in that connection.

A member under a new name is added the same way, and is reached through the core like any other. It declares its own payload type:

```ts
type Counting = Core & { count(what: string): number };
const counts: { [what: string]: number } = {};

const core = createCore({
  ether,
  extend: (base) => ({
    count: (what: string) => (counts[what] = (counts[what] ?? 0) + 1),
    "ether.send": (frame, core) => {
      (core as Counting).count("frames");
      return base["ether.send"](frame, core);
    },
  }),
}) as Counting;
```

A new member may have a dot in its name too: a member `counter.count` is called as `core["counter.count"]("frames")`.

### The members

A `connection` is the record of one connection, as stored in the state. A name with a dot is called with brackets: `core["ether.send"]({ data, link })`.

| Member | Payload | Returns |
| --- | --- | --- |
| `expose` | `{ id, actions, description, type, allow, onOpen, onClose }` | Nothing |
| `unexpose` | An id | Nothing |
| `open` | An id, or `{ id, actions, description, type, onClose, timeout, link }` | A promise that resolves to the host's side |
| `describe` | An id | A promise that resolves to `{ id, description, actions }`, with `type` if what is exposed has one |
| `close` | Nothing | Nothing |
| `packager.pack` | A frame | Its data |
| `packager.unpack` | The data of a frame | The frame as plain data, or `undefined` if the data cannot be read |
| `ether.attach` | Nothing | Nothing |
| `ether.send` | `{ data, link }` | Nothing |
| `ether.detach` | Nothing | Nothing |
| `state` | Nothing | `{ exposed, connections, attached, limits }`, everything that the core remembers |
| `random` | Nothing | An unpredictable integer from 0 to 4294967295 |
| `allow` | `{ id, caller, action }`, where `id` is the name that the actions are exposed under | Whether the caller may use the action |
| `schedule` | A function | Nothing. The function runs once, in a microtask |
| `local.receive` | `{ data, link, who, shared, onlyResponds }`, a frame that arrived | Nothing |
| `begin` | `{ ownId, otherId, host, link, who, actions, description, type, onClose }` | The record of a new connection, with the other side in it as `caller`. It is not stored yet |
| `local.dispatch` | `{ connection, entry }`, the other side's next entry | Nothing. A reply goes to `local.reply`, and a call to `local.call` |
| `local.call` | `{ connection, entry }`, a call from the other side | Nothing. The action runs, and `remote.reply` queues its result |
| `local.reply` | `{ connection, entry }`, a reply from the other side | Nothing. The waiting call is settled |
| `remote.reply` | `{ connection, entry }`, the reply to a call from the other side | Nothing. The reply is queued, with `failed` in its place if its value cannot be packed or is too long, and the call no longer counts as running |
| `remote.enqueue` | `{ connection, entry }`, where the entry has no index yet | The entry's index, or nothing if nothing was queued |
| `remote.send` | A connection, or nothing | Nothing. The connection's frame leaves soon. With no connection, every connection that has unacknowledged entries sends its frame |
| `end` | `{ connection, error }` | Nothing. The ended frame leaves, then `forget` runs |
| `forget` | `{ connection, error }` | Nothing. The record is removed, and everything that was waiting is rejected |
| `remote.call` | `{ connection, action, payload, timeout }` | A promise that resolves to the reply's payload |

`src/types.ts` declares each of them with its types, as `Core`.

## The state

The member `state` returns everything that a core remembers: what the core exposes, in a Map by id; its connections, in a Map by key; `attached`, whether the ether is attached; and `limits`, its [limits](#limits).

```ts
const { exposed, connections, attached } = core.state();
exposed.get("sensor"); // what is exposed under "sensor", as `expose` recorded it
for (const connection of connections.values()) {
  console.log(connection.otherId, connection.queue.length); // the other side's id, and the number of this side's unacknowledged entries
}
console.log(attached); // true from the core's first `expose` or `open` until `close()`
```

A connection is one plain record, and the members change it in place. It holds everything about the connection: its key, the two ids, whether this side is the host, the indexes, the unacknowledged entries, the calls that wait for a reply, the number of running calls, the time of the visitor's latest frame, its link, the sender whose frames it accepts, and the other side as the caller. A connection lasts for as long as `connections` holds its record. A member that receives a record checks that it is still there before going on, and a call through a record that is not there rejects with `gone`.

Replace `state` through `extend` to keep the state yourself. Your state may start without `attached`: the core treats that as not attached, and sets `attached` itself. The option `limits` of `createCore` has no effect on your state: it has its own `limits`, or the defaults if it has none. The core does not check these, so keep each one in the range that [Limits](#limits) states. A record holds functions, the resolve and reject functions of promises, and your own actions, so it cannot be written to disk as it is.

## Not included

- **Properties and a store.** These are in [`@ceil-portals/space`](../space/README.md): the space, a type of what is exposed, with the actions `schema`, `get`, `set`, `call` and `observe`, built on top of this package.
- **Typed actions.** A payload is whatever the packager carries, and `call` resolves to it as it arrives.
- **Automatic re-entry after `gone`.** Your code decides, and calls `open` again.
- **Resending on a timer.** The core has no timer for resending. When to resend after a silence is up to the ether.
- **Ethers.** The local ether, which connects cores in one process, and the two ethers for a request-response medium, such as HTTP, are in [`@ceil-portals/ether`](../ether/README.md). HTTP itself, built on those two, is in [`@ceil-portals/http`](../http/README.md). For any other medium, write an ether, as described in [An ether](#an-ether).

## Files

| File | Description |
| --- | --- |
| `src/index.ts` | The entry point: `createCore`, the packagers, `PortalError`, `UNREADABLE` and the types |
| `src/types.ts` | All the types |
| `src/members.ts` | The core's own members, in the order a frame passes through them |
| `src/helpers.ts` | Pure functions that only compute a result from their arguments, and `PortalError` |
| `src/packagers/json.ts` | `json` and `jsonBytes` |
| `src/packagers/cbor.ts` | `cbor` |
| `example.ts` | The example above |
| `tests/` | The tests, and what they share, in `support/` |

## Testing

Run the tests in the repository, after `pnpm install` at its root, which links the packages to each other by name. There, a package that imports another one gets that package's source, not its built `dist`: `--conditions=source` tells Node to do so.

From this folder:

```sh
for check in rules frames limits paradigm face extend packagers cbor lossy mutated sequences; do
  node --conditions=source tests/$check.ts
done
```

Each file prints a line for each check and ends with `PASS, n checks` or `FAIL, k of n checks`. `tests/paradigm.ts`, `tests/mutated.ts` and `tests/sequences.ts` read the paradigm's test cases from the paradigm's repository, `portals-paradigm`, next to this one, or from the folder that `PARADIGM` points to.

| File | Description |
| --- | --- |
| `tests/rules.ts` | The 20 rules of the frames, one by one. The test acts as the ether, and passes a core hand-written frames |
| `tests/frames.ts` | How many frames are sent, between two cores on a medium whose latency and losses the test sets: a call needs as many frames after 3,000 calls as after 300, and each call runs once and gets one reply, also when frames are lost or replaced by the next one, and when one side can send only in response to a frame |
| `tests/limits.ts` | The limits, one by one: what happens at each limit and just below it, with hand-written frames and between two cores |
| `tests/paradigm.ts` | The test cases of the portals paradigm, which every portals library is tested against: each valid frame is read from its text, and is packed to exactly its bytes and unpacked from them; no invalid frame is accepted; each frame of another version is read as one, with its two ids; each byte string that is not a frame is dropped |
| `tests/face.ts` | The code that you write, end to end, over the local ether |
| `tests/extend.ts` | Members replaced, wrapped and added, members with a dot in their names, a custom state, and a core driven manually |
| `tests/packagers.ts` | `json`, `jsonBytes` and `cbor`: a frame packed and unpacked, data that is not a frame, frames of another version, two cores end to end over bytes, and payloads nested to the limit and beyond it, with several values of `depth` and with up to 100,000 levels |
| `tests/cbor.ts` | `cbor` against the bytes of the C library: frames that two programs using it sent each other, payloads of every kind, and what a core does with a part that it cannot read |
| `tests/lossy.ts` | Many calls each way while frames are lost, duplicated and reordered on their way to a local ether, and unacknowledged entries are resent |
| `tests/mutated.ts` | Data that is almost a frame: the paradigm's test cases with flipped bits, cut, with changed lengths, with inserted bytes, and joined. For 5,000 of them per packager, it compares what `unpack` returns, and what a core does, with what the paradigm defines |
| `tests/sequences.ts` | 3,000 random sequences of 2 to 8 frames into one core, with `expose`, `unexpose`, `open`, `close` and calls between them. In each of them, the core throws nothing, accepts each entry once and in order, and calls `onClose` once for each connection that opened, and after `close()` every call and every `open` has settled |

The last two draw their inputs from a fixed seed, so every run is the same. `FUZZ_TIMES` multiplies the number of inputs:

```sh
FUZZ_TIMES=100 node --conditions=source tests/mutated.ts
```

If `FRAMES_OUT` is set to a file path, each test file appends to it every frame that a core sent, one per line, as JSON text. The `check.mjs` of the portals paradigm then checks each frame against the frame's JSON Schema:

```sh
FRAMES_OUT=/tmp/frames.jsonl node --conditions=source tests/rules.ts
node ../../portals-paradigm/check.mjs /tmp/frames.jsonl
```
