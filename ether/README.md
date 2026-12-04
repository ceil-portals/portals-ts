# Ethers for the portals core

Each ether here carries the frames of a portal over one medium: `createPortal({ ether })` of [the portals core](../core/README.md) takes it. What an ether is, and how to write one, is under "An ether" in the core's README.

Built, the package is JavaScript with its types. It is an ES module. TypeScript finds its types when the project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that says `module: commonjs` and names no `moduleResolution` does not find them. In the repository, the files are TypeScript that Node 22.18 or later runs as they are. The package uses the portals core, [`@ceil-portals/core`](../core/README.md), and nothing else.

The package is on npm. A program takes the portals core with it:

```sh
npm install @ceil-portals/ether @ceil-portals/core
```

## The local ether

`createLocalEther(options)` joins portals in one process, for checks and for trying things out. It gives the first end of a new medium, and `ether.peer({ who })` gives another end, joined to it by a link of its own. A link is named by the end on its other side. `ether.sent` lists every frame that an end handed to the medium.

```ts
import { createPortal } from "@ceil-portals/core";
import { createLocalEther } from "@ceil-portals/ether";

// The first end of a medium, and another end joined to it: a portal on each.
const ether = createLocalEther();
const home = createPortal({ ether });
const away = createPortal({ ether: ether.peer({ who: "alice" }) });

home.expose({ id: "sensor", actions: { read: (_payload, caller) => `21 degrees, for ${caller.who}` }, allow: () => true });
const sensor = await away.open("sensor");
console.log(await sensor.call("read")); // 21 degrees, for alice
sensor.close();
```

`createLocalEther` and `peer` take one option, `who`: who the frames of that end are said to come from. The medium loses nothing, so nothing is sent again.

When the program's own `allow`, `onOpen` or `onClose` throws while a frame arrives, the error goes up to the ether. The local ether hands each frame over in a microtask and catches nothing, so nobody catches the error, and Node ends the program with it as an uncaught exception.

## Requests and answers: `createClientEther` and `createServerEther`

Over a medium of requests and answers, such as HTTP, one side can only ask and the other can only answer. `createClientEther` is the ether of the side that asks, and `createServerEther` the ether of the side that answers. For HTTP, [`@ceil-portals/http`](../http/README.md) has both ready-made: the asking side over `fetch`, and the answering side for any server that speaks `Request` and `Response`.

### The asking side, with `fetch`

```ts
import { createPortal, PortalError } from "@ceil-portals/core";
import { createClientEther } from "@ceil-portals/ether";

const ether = createClientEther<string>({
  exchange: async ({ data, link }) => {
    const answer = await fetch(String(link), { method: "POST", headers: { "Content-Type": "application/json" }, body: data });
    if (answer.status === 401 || answer.status === 403 || answer.status === 404) throw new PortalError("denied", `the portal answered ${answer.status}`);
    if (!answer.ok) throw new Error(`the portal answered ${answer.status}`);
    return (await answer.text()) || undefined;
  },
});

const portal = createPortal({ ether });
const sensor = await portal.open({ id: "sensor", link: "https://example.com/portal" });
console.log(await sensor.call("read"));
portal.close();
```

`exchange` carries one frame to the url that `open` was given as its `link`. An empty body is no answer. `401`, `403` and `404` throw a `PortalError`: the far side will not have this side, so every connection over that link is over, and here `open` rejects with `denied`. Any other failure throws anything else: the frame is lost, and what it carried is said again on the clock.

### The answering side, with Node's `http`

```ts
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { createPortal } from "@ceil-portals/core";
import { createServerEther } from "@ceil-portals/ether";

const ether = createServerEther<string>();
const portal = createPortal({ ether });
portal.expose({ id: "sensor", actions: { read: () => ({ celsius: 21 }) }, allow: () => true });

createServer(async (request, response) => {
  try {
    const answer = await ether.exchange({ data: await text(request) });
    response.writeHead(200, { "Content-Type": "application/json" }).end(answer ?? "");
  } catch {
    response.writeHead(500).end();
  }
}).listen(8080);
```

Each request's body goes to `exchange`, and the response is `200` with the frame that it gives, or with an empty body when it gives `undefined`. When `exchange` rejects, the response is `500`, which the asking side takes for a frame lost. A server that will not have a client, such as one that brings no token, answers `401`, `403` or `404` instead, and does not call `exchange`.

### The options

`createClientEther(options)`:

| Option | What it is |
| --- | --- |
| `exchange({ data, link })` | Carries one frame to the far side that `link` names, and gives its answer: a frame, or `undefined` for none, or a promise of either. It throws a `PortalError` when the far side will not have this side, and anything else when the frame is lost |
| `again` | Every so many milliseconds, every connection asks once, but one that `hold` leaves alone. 1000 when left out |
| `hold` | In milliseconds: for how long the clock leaves alone a connection whose entries are all confirmed while its newest request waits for its answer. 0 when left out: every connection asks at every turn of the clock |

`createServerEther(options)`:

| Option | What it is |
| --- | --- |
| `hold` | In milliseconds: for how long a request is held when the portal has nothing to say to it but where it stands. 0 when left out: every request is answered one turn after its frame arrived |

Its `exchange({ data, who })` gives a promise of the frame to answer with, or of `undefined` for none. It rejects with what the program's own code threw while the portal took the frame, such as `allow`.

| What `exchange` takes | What it is |
| --- | --- |
| `data` | The frame that the request brought |
| `who` | Who the request vouches for, such as the user that its token names. A connection's frames are taken only from who began it. May be left out |

### What to know

- Every `again` milliseconds, each connection of the asking side asks once, with something new or not, but one that the asking side's `hold` leaves alone, and the clock keeps Node running until `portal.close()`. Without that `hold`, the clock costs a request for each connection every `again` milliseconds.
- With the asking side's `hold`, the clock leaves alone a connection whose entries are all confirmed while its newest request waits for its answer, for `hold` milliseconds at most: the answering side answers that request as soon as it has something to say. Joined to an answering side that holds, such a quiet connection costs about one request per hold, the shorter of the two sides' `hold`: the clock asks again at its first turn after the request is answered, or after the asking side's `hold` is over. Joined to one that holds no request, it still costs a request every `again` milliseconds. A request that never answers leaves its connection unheard until the clock's first turn after `hold` milliseconds, and what the answering side said meanwhile comes in the answer to the request that the clock makes then.
- Without the answering side's `hold`, an action that ends later is only confirmed in the answer to its call, and its reply comes with the answer to that connection's next request, which the clock makes within `again` milliseconds. With it, its reply comes in the answer to the request that is held when the action ends: the call's own, when the action ends within that `hold` and no newer request of that connection came meanwhile.
- The answering side cannot begin: as a host it answers, and calls its visitors back in answers, but a frame that answers no request, such as one of an `open` on that side, is lost.
- Without `hold`, the answering side holds no request open: it answers once what the frame set off at once has been said, so a reply that comes later waits for the next request. With `hold`, a request that the portal has nothing to say to but where it stands is held, for `hold` milliseconds at most, and then answered with where it stands, or with nothing. It is answered at once when the portal says a reply or a call back on it, or ends its connection, when a newer request of that connection comes, which is held in its place, and at `portal.close()`.
- `link` is the program's to give: the asking side hands `exchange` the `link` that `open` was given, as it is, so one asking ether reaches several far sides.

## Files

| File | What it is |
| --- | --- |
| `src/index.ts` | The door: `createLocalEther`, `createClientEther`, `createServerEther`, and their types |
| `src/local.ts` | `createLocalEther`, the local ether |
| `src/client.ts` | `createClientEther`, the side that asks |
| `src/server.ts` | `createServerEther`, the side that answers |
| `tests/exchange.ts` | The checks of the asking and the answering side, joined in one process |

## Check it

The checks are run in the repository, after `pnpm install` at its root, which links the packages to each other by name. There a package that names another of the four gets its source, not its built `dist`: `--conditions=source` tells Node so.

From this folder:

```sh
node --conditions=source tests/exchange.ts
```

It prints its checks and ends with `PASS, n checks` or `FAIL, k of n checks`.

The local ether is checked where it is used: the checks `face`, `extend`, `packagers` and `lossy` of the core and `portal` and `remote` of the env package run over it. `lossy` loses, doubles and reorders the frames on their way to it. From `../core` or `../env`, `node --conditions=source tests/<name>.ts` runs each.
