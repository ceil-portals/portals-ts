# The portals core

Portals lets one program call the named actions of another. A program exposes actions under a name. Another program enters the name as a visitor and calls them, and the host can call the visitor back. This is the core that does it: you give it an ether, which carries frames over your medium, and it gives you the actions of other programs to call.

It complies with CEIL Portals, version 1, as [the portals paradigm](https://github.com/ceil-portals/portals-paradigm) states it.

Built, the package is JavaScript with its types and no dependencies. It is an ES module. TypeScript finds its types when the project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that says `module: commonjs` and names no `moduleResolution` does not find them. In the repository, the files are TypeScript that Node 22.18 or later runs as they are.

The package is not on npm yet. [The repository's README](../README.md#taking-it) says more.

## An example

```ts
import { createPortal } from "@ceil-portals/core";
import { createLocalEther } from "@ceil-portals/ether";

// Two ends of one medium. Over a real medium, each program has an ether of its own.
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

// Another enters it, and calls its actions.
const portal = createPortal({ ether: ether.peer({ who: "alice" }) });
const sensor = await portal.open("sensor");
const { celsius } = await sensor.call("read");
console.log(`the sensor reads ${celsius} degrees`);
console.log(await sensor.call("rename", "attic"));
sensor.close();
```

In the repository this is `example.ts`, which reaches the packages by path. After `pnpm install` at the repository's root, `node --conditions=source example.ts` prints:

```
the sensor reads 21 degrees
attic, as alice asked
```

## A portal

`createPortal({ ether, packager, extend })` gives a portal. One portal serves one ether. It can expose actions under names, enter the names of others, or both.

| Option | What it is |
| --- | --- |
| `ether` | How frames travel over your medium. See "An ether" |
| `packager` | What a frame is as data. `json` when left out. See "A packager" |
| `extend` | Replaces or adds any member of the portal. See "`extend`" |

The portal sends by itself, soon after the current turn: one frame for each connection that has something to say. Calls made in one turn travel in one frame.

`portal.close()` takes back everything that is exposed, leaves every visit, and detaches the ether. An `expose` or `open` after it attaches the ether again.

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

| Key | What it is |
| --- | --- |
| `id` | The name that visitors enter, a fixed id: 1 to 36 visible ASCII characters, each from `!` to `~`. A name for people goes in `description` |
| `actions` | Functions by name. A name cannot start with `@` |
| `description` | Text. Left out when there is none |
| `type` | Text: the type of what is exposed, when it keeps an agreement that has a name, such as `env`, the type of `@ceil-portals/env`. `@describe` then answers `{ id, description, type, actions }`, with no actions in `actions` |
| `allow(caller, action)` | May this caller use this action. Asked for every call, and for `@enter` and `@describe` too: a caller it refuses `@enter` is not let in, whatever else it would let them call. Above, `alice` may call everything, and anyone else may enter and call `read`. Left out, nobody is let in. A program that lets everybody in says so: `allow: () => true` |
| `onOpen(caller)` | A visitor's connection has opened |
| `onClose(caller, error)` | A connection that had opened is over, whoever ended it |

An action is `(payload, caller) => value`, or a promise of a value. What it gives is what the call comes to. An action that gives its value at once is replied to at once, and one that gives a promise when the promise settles.

`caller` is the other side of the connection, `{ connection, who, call, close }`:

- `connection`: the connection's id, which is the visitor's id in it. The visitor makes a new one each time it enters, and it is the same on both sides.
- `who`: who the ether vouches for. The core hands it on, and drops a frame of the connection that comes from anybody else.
- `call`: `caller.call("name", payload)` calls the visitor back.
- `close`: `caller.close()` ends the connection.

When `allow` is asked about `@enter` there is no connection yet. `caller.call` is there all the same, and a call through it rejects with `gone`.

Exposing an id that is exposed already throws, and so do wrong arguments. `portal.unexpose(id)` takes back what is exposed under the id: nobody enters it any more, and its visitors are told that it is gone.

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

`open` gives a promise of the host's side, kept once the visitor is let in.

| Key | What it is |
| --- | --- |
| `id` | The name to enter |
| `actions` | What you bring, for the host to call back |
| `onClose(error)` | The connection had opened and is over, whoever ended it |
| `timeout` | Milliseconds to wait to be let in. After that the promise rejects with `timeout`, and the visitor leaves. Left out, the visitor waits for as long as it takes |
| `link` | Which link of the ether to enter over, for an ether that has several |

A visitor that is turned away gets the error of the answer: the promise rejects with `denied` when it is not let in, and with `gone` when the other side says that it exposes nothing under the name. Wrong arguments reject with a `TypeError`. A `timeout` is a number of milliseconds from 0 to 2147483647, and anything else is a wrong argument.

`await portal.describe(id)` enters, asks what is exposed under the id, and leaves. It gives `{ id, description, actions }`, where `actions` has one `{}` for each action name. For what is exposed with a `type`, it gives `{ id, description, type, actions }`, and `actions` is empty.

## Calling

The host's side is `{ id, call, close }`.

```ts
const reading = await sensor.call("read");
const order = await shop.call("checkout", { card: "tok_81" }, { timeout: 3000 });
sensor.close();
```

`call(action, payload, { timeout })` gives a promise of what the action came to. Without a `timeout`, the call waits for its reply for as long as it takes. The payload is any value that the packager can carry: with `json`, any JSON value, and with `cbor`, plain data and bytes. No payload and `null` are told apart: an action that is called with no payload gets `undefined`, and a call to an action that gives nothing comes to `undefined`.

The payload is copied when `call` is made, so what you change afterwards does not change what is sent. A payload that cannot be packed makes `call` reject with a `TypeError`, and the connection is as it was. A value from an action that cannot be packed is replied to as `failed`.

`close()` leaves: the connection is over on both sides.

A visitor's actions are called the same way, with a `caller` that is the host: its `connection` is the one the host's actions see, and its `call` calls the host's actions. Its `who` is `undefined`: the core keeps who began a connection on the host's side only.

## Errors

A call that does not come to a value rejects with a `PortalError`: an `Error` with a `code`.

| Code | What happened |
| --- | --- |
| `denied` | The host does not allow this caller this action, or does not let the visitor in |
| `unknown` | The other side has no such action |
| `failed` | The action threw, its value could not be packed, or something in a frame could not be read |
| `gone` | The connection is over: a side left, what was exposed was taken back, or the other side does not know the connection |
| `timeout` | The call, or `open`, waited longer than its `timeout` |

With `gone` and `timeout`, what the call came to is not known. A call that still waits when its connection ends rejects with `gone`.

An action that throws a `PortalError` replies with its code and message. A `PortalError` made with no message replies with its code alone. Anything else that it throws replies `failed`, with the thrown message.

```ts
import { PortalError } from "@ceil-portals/core";

const actions = {
  pay: (cart: { items: unknown[] }) => {
    if (cart.items.length === 0) throw new PortalError("denied", "the cart is empty");
    return charge(cart);
  },
};
```

`allow`, `onOpen` and `onClose` are your own code. When one of them throws, the error goes up to whoever called the portal: for a frame that arrived, that is the ether. The portal has written its state before it calls them. When `allow` throws at a call, the call is replied to first, like a call whose action threw: with the code of a `PortalError`, or with `failed`.

## The parts that plug in

A portal is a flat list of named functions, its members, and nothing else. Each member takes one payload and the portal, `(payload, portal)`, and reaches every other member through the portal: `portal.say({ ... })`. `expose`, `open` and the rest of what you call are members too, so the portal that `createPortal` gives is that list itself.

A packager, an ether and `extend` are all more members. `createPortal` puts the list together in this order: the core's own members, the packager's two, the ether's, then what `extend` gives. A later one takes the place of an earlier one with the same name. A member is a plain function: what it needs besides its payload it reaches through the portal, or keeps in a closure of its own, and it has no `this`.

### A packager

A packager is two members, and each has one job. It alone knows what a frame is as data. Three come with the core:

| Packager | Its data |
| --- | --- |
| `json` | The JSON text of a frame, as a string |
| `jsonBytes` | The UTF-8 bytes of the same text, as a `Uint8Array` |
| `cbor` | The frame as CBOR: the bytes that the portals library in C writes and reads, as a `Uint8Array` |

Both ends of a link use the same packager. Take `cbor` to talk with a program that runs the portals library in C, such as the firmware of a small device. Take `json` or `jsonBytes` to talk with one that sends JSON text, such as a portal over HTTP. A program may also write a packager of its own: an object with the two functions described below, `pack` and `unpack`, handed to `createPortal` as `packager`.

`json` writes a payload as `JSON.stringify` does, and refuses only what that refuses, such as a `bigint` or a value that holds itself, and a payload that comes out as nothing, such as a function. What is not JSON otherwise changes on the way, with no error: a `Uint8Array` arrives as an object of its indexes, a `Date` as its text, a `Map` as an empty object, `NaN` and an `undefined` in a list as `null`, and a function inside an object is left out. To carry bytes, take `cbor`.

`pack(frame)` gives the data of a whole frame. A frame is `{ from, to, sync, queue: [entry, ...] }` or `{ from, to, error: { code, message } }`, and an entry is `{ index, call, payload }`, `{ index, reply, payload }` or `{ index, reply, error }`. A payload of `undefined` is no payload, and `null` is a value of its own.

`unpack(data)` gives the frame back as plain data: objects with keys of their own, lists, texts, numbers, `true`, `false` and `null`, and with `cbor` bytes as a `Uint8Array`. When the data is no such thing at all, such as text that is not JSON, bytes that are not UTF-8, or bytes that are no frame of `cbor`, it gives `undefined`.

A packager does not judge what it unpacks. The core unpacks a frame that arrived once, and says itself what each part can be read as: it drops what is no frame, and it reads an entry in full only when that is the next one to take. The core also unpacks a frame that it has just packed: when it queues an entry of its own, it packs a frame around that entry and unpacks it again, to copy the entry and to find a value that cannot be packed.

The ether and the packager have to agree on the data, and the compiler checks that: an `Ether<string>` goes with `json`, an `Ether<Uint8Array>` with `jsonBytes` or `cbor`.

#### `cbor`

`cbor` writes a frame in the lists of a fixed order that the portals paradigm sets down under "The frame as text and as bytes", byte for byte as the C library writes it.

A payload is plain data: whole numbers, other numbers, texts, `true`, `false`, `null`, lists, maps with text keys, and bytes as a `Uint8Array`. A whole number up to 2^53 either way goes as a whole number, and any other number as a float of 64 bits. Floats of 16 and 32 bits from the other end are read too. A key whose value is `undefined` is left out, as `json` leaves it out. What is not plain data, such as a function, a `bigint`, `undefined` in a list, or a text with half of a pair of surrogates, cannot be packed: `call` rejects with a `TypeError`. An object of a class goes as a map of its own keys, so a `Date` and a `Map` both arrive as `{}`. The keys of a map come back in the order that JavaScript keeps for an object, keys that are whole numbers first.

What `unpack` cannot read it gives in a form that the core reads as it reads the same break in JSON text, so the core does what the C library does:

- Bytes that are not a list starting with 0 or 3, with a `from` and a `to` as text, are no frame. The portal drops them.
- A `sync` or a `queue` that cannot be read, such as a number in 9 bytes or a list that does not state its length, is `null`. The connection ends with `failed`.
- An entry whose index cannot be read is `null`. The connection ends with `failed` when the core comes to it.
- An entry that cannot be read in full keeps its index, and the index it replies to when that could be read, with `error: null` for the rest. The core skips it by its index when it is not the next one, and ends the connection with `failed` when it is. A payload that holds anything but plain data, such as a tag or a map with a key that is not text, makes its entry such an entry.
- In the ended frame, a code or a message that cannot be read is `null`, and a code that has no name is its number. The code is read as `failed`, and the message is left out.
- Items after the ones named are not read. A payload wrapped in no bytes is no payload. A byte of a text that begins no character is read as U+FFFD.

### An ether

An ether is a set of functions, and it knows its medium. Every function of an ether joins the portal as a member, under its own name. The core calls three of them:

| Member | What it does |
| --- | --- |
| `etherAttach(_, portal)` | Called at the portal's first `expose` or `open`, and again at the first one after `portal.close()`. Until then the portal takes nothing from the medium. From then on the ether hands every frame that arrives to `portal.receive({ data, link, who, shared })` |
| `etherSend({ data, link })` | Carries one frame out. It does not throw: a frame that it cannot send is lost |
| `etherDetach()` | Called by `portal.close()`. May be left out |

What else its medium needs, an ether brings as members of its own, and the core knows nothing of them. An ether whose medium has to be asked for what arrived brings a `poll`, for example: it is `(_, portal)` like any member, hands what arrived to `portal.receive`, and the program calls `portal.poll()`. A function of an ether that has the name of a member of the core takes that member's place.

What an ether says about a frame that arrived:

- `link`: which of its links the frame came on, as whatever value the ether likes. The core keeps it, and hands it back to `etherSend` with the frames of that connection. A visitor names the link to enter over with `open({ id, link })`.
- `who`: who the medium vouches for. The core compares two of them with `===`, so the ether gives the same value for the same sender.
- `shared: true`: the frame came over a medium that other ends share, so it may have been meant for somebody else. The core then answers a frame of a connection that it does not know only when it is addressed to a name that it exposes.

A frame arrives whole or not at all. Each arrival is a value of its own: an ether does not write over data that it has handed to `receive`.

The core keeps no clock of its own for sending again. Every frame carries all the entries that are not confirmed yet, and when a frame arrives while entries of its own are not confirmed, the core says them again. When to send again after silence is the medium's business. An ether whose medium can lose a frame without saying so calls `portal.send()` from a clock of its own. Every connection that has entries not confirmed then sends its frame again:

```ts
const timer = setInterval(() => portal.send(), 2000);
```

The check `tests/lossy.ts` shows it, on a timer.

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

A socket loses nothing while it is open, so this ether sends nothing again. The portal is made once the socket is open: a frame that is sent before that is lost. On a server, each socket is a link: the ether hands the socket over as `link`, and sends each frame on the socket that `etherSend` is given.

### `extend`

`extend` replaces or adds any member. It is an object of members, or a function of the members so far that gives one, so that a replacement can reach the member it replaced:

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

Every member that hands a frame to `receive` now goes through the new one. Some members are made to be replaced:

- `random`: the 32 bits behind a visitor's id and behind the index a host counts from.
- `allow`: asked for every call into every name that the portal exposes. The core's own asks the `allow` that the name was exposed with.
- `soon`: when a connection's frame leaves. It is handed a function, and the core's own runs it once, after the current turn. Replace it with a timer to send in batches, or keep the functions and run them yourself to drive the portal by hand. A replacement does not run the function inside the call: the member that asked may still be changing a record. The frame that ends a connection does not wait for `soon`: it leaves at once.
- `state`: where the state is kept. See "The state".

A member under a new name is added the same way, and reached through the portal like any other. It says itself what it takes:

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

A `connection` is the record of one connection, as the state has it.

| Member | What it takes | What it gives |
| --- | --- | --- |
| `expose` | `{ id, actions, description, type, allow, onOpen, onClose }` | Nothing |
| `unexpose` | An id | Nothing |
| `open` | An id, or `{ id, actions, onClose, timeout, link }` | A promise of the host's side |
| `describe` | An id | A promise of `{ id, description, actions }`, with `type` when what is exposed has one |
| `close` | Nothing | Nothing |
| `pack` | A frame | Its data |
| `unpack` | The data of a frame | The frame as plain data, or `undefined` when the data is no such thing |
| `etherAttach` | Nothing | Nothing |
| `etherSend` | `{ data, link }` | Nothing |
| `etherDetach` | Nothing | Nothing |
| `state` | Nothing | `{ exposed, connections, attached }`: all that the portal remembers |
| `random` | Nothing | A whole number from 0 to 4294967295 that nobody can guess |
| `allow` | `{ id, caller, action }`, where `id` is the name that the actions are exposed under | Whether the caller may use the action |
| `soon` | A function | Nothing. The function runs once, after the current turn |
| `receive` | `{ data, link, who, shared }`: a frame that arrived | Nothing |
| `begin` | `{ mine, theirs, host, link, who, actions, onClose }` | The record of a new connection, with their side in it as `caller`. It is not kept yet |
| `take` | `{ connection, entry }`: their entry that is next | Nothing. A call runs its action and says the reply, and a reply settles the call that waits |
| `say` | `{ connection, entry }`, where the entry has no index yet | The entry's index, or nothing when nothing was said |
| `send` | A connection, or nothing | Nothing. The connection's frame leaves soon. With no connection, the frame of every connection that has entries not confirmed |
| `end` | `{ connection, error }` | Nothing. The ended frame leaves, then `forget` |
| `forget` | `{ connection, error }` | Nothing. The record goes, and what waited is rejected |
| `call` | `{ connection, action, payload, timeout }` | A promise of the reply |

`src/types.ts` has each of them with its types, as `Portal`.

## The state

All that a portal remembers is in two Maps and a flag, and the member `state` gives them: what it exposes, by id, its connections, by key, and `attached`, whether the ether is attached.

```ts
const { exposed, connections, attached } = portal.state();
exposed.get("sensor"); // what is exposed under "sensor", as `expose` took it
for (const connection of connections.values()) {
  console.log(connection.theirs, connection.queue.length); // their id, and my entries that are not confirmed yet
}
console.log(attached); // true from the portal's first `expose` or `open` until `close()`
```

A connection is one plain record, and the members change it in place. It holds everything about the connection: its key, the two ids, whether this side is the host, the indexes, the entries that are not confirmed yet, the calls that wait for a reply, its link, who began it, and their side as the caller. A connection lasts for as long as `connections` holds its record: a member that is handed a record looks for it there before it goes on, and a call through a record that is not there rejects with `gone`.

Replace `state` through `extend` to keep the state yourself. It may start without `attached`: the core reads that as not attached, and writes `attached` itself. A record holds functions, the promises' ends and your own actions, so it does not go to a disk as it is.

## What is not in it

- **Properties and a store.** They are in [`@ceil-portals/env`](../env/README.md): the env, a type of what is exposed, with the actions `schema`, `get`, `set`, `call` and `observe`, built on top of this.
- **Typed actions.** A payload is whatever the packager carries, and `call` gives it as it comes.
- **Limits, and expiry of quiet connections.** Nothing caps the size of a frame, the entries that are not confirmed, or the number of visitors, and a visitor that vanishes without leaving keeps its connection until what it entered is taken back.
- **Entering again by itself after `gone`.** The program decides, and calls `open` again.
- **Sending again by a clock.** The core keeps none. When to send again after silence is the ether's business.
- **Ethers.** The local ether, which joins portals in one process, and the two ethers of a medium of requests and answers, such as HTTP, are in [`@ceil-portals/ether`](../ether/README.md). HTTP itself, on those two, is in [`@ceil-portals/http`](../http/README.md). For any other medium, write an ether: see "An ether".

## Files

| File | What it is |
| --- | --- |
| `src/index.ts` | The door: `createPortal`, the packagers, `PortalError`, the types |
| `src/types.ts` | Every type |
| `src/members.ts` | The core's own members, in the order a frame passes through them |
| `src/helpers.ts` | Plain functions that only work something out, and `PortalError` |
| `src/packagers/json.ts` | `json` and `jsonBytes` |
| `src/packagers/cbor.ts` | `cbor` |
| `example.ts` | The example above |
| `tests/` | The checks, and `support/harness.ts` that they share |

## Check it

The checks are run in the repository, after `pnpm install` at its root, which links the packages to each other by name. There a package that names another of the four gets its source, not its built `dist`: `--conditions=source` tells Node so.

From this folder:

```sh
for check in rules paradigm face extend packagers cbor lossy; do
  node --conditions=source tests/$check.ts
done
```

Each file prints its checks and ends with `PASS, n checks` or `FAIL, k of n checks`. `tests/paradigm.ts` reads the paradigm's cases from the paradigm's repository, `portals-paradigm`, beside this one, or from the folder that `PARADIGM` names.

| File | What it checks |
| --- | --- |
| `tests/rules.ts` | The 19 rules of the frames, one by one: the check is the ether, and hands a portal frames written by hand |
| `tests/paradigm.ts` | The cases of the portals paradigm, which every portals library is held to: each valid frame from its text, and as exactly its bytes both ways; no invalid frame taken; each byte string that is no frame dropped |
| `tests/face.ts` | What a consumer writes, end to end, over the local ether |
| `tests/extend.ts` | Members replaced, wrapped and added, a state of the program's own, and a portal driven by hand |
| `tests/packagers.ts` | `json`, `jsonBytes` and `cbor`: a frame packed and unpacked, data that is no frame, and two portals end to end over bytes |
| `tests/cbor.ts` | `cbor` against the bytes of the C library: frames that two programs on it sent each other, payloads of every kind, and what a portal does with a part that it cannot read |
| `tests/lossy.ts` | Many calls each way while frames are lost, doubled and reordered on their way to a local ether, and what is not confirmed is sent again |

With `FRAMES_OUT` naming a file, each of them appends every frame that a portal sent to it, one per line, as JSON text. `check.mjs` of the portals paradigm then checks each of them against the frame's JSON Schema:

```sh
FRAMES_OUT=/tmp/frames.jsonl node --conditions=source tests/rules.ts
node ../../portals-paradigm/check.mjs /tmp/frames.jsonl
```
