# Ethers for the portals core

Each ether in this package carries a core's frames over one medium, and you pass it to `createCore({ ether })` of [the portals core](../core/README.md). The core's README explains what an ether is and how to write one, in the section [An ether](../core/README.md#an-ether).

The package ships compiled JavaScript with type declarations, as an ES module. TypeScript resolves the types when your project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that sets `module: commonjs` without setting `moduleResolution` does not find them. In the repository, the source files are TypeScript, which Node 22.18 or later runs directly. The package depends only on the portals core, [`@ceil-portals/core`](../core/README.md).

The package is on npm. Install it together with the portals core:

```sh
npm install @ceil-portals/ether@beta @ceil-portals/core@beta
```

## The local ether

`createLocalEther(options)` connects cores within one process, for tests and experiments. It returns the first end of a new medium, and `ether.peer({ who })` returns another end, connected to it by its own link. A link is identified by the end at its other side. `ether.sent` lists every frame that any end passed to the medium.

```ts
import { createCore } from "@ceil-portals/core";
import { createLocalEther } from "@ceil-portals/ether";

// The first end of a medium and another end connected to it, with a core on each.
const ether = createLocalEther();
const home = createCore({ ether });
const away = createCore({ ether: ether.peer({ who: "alice" }) });

home.expose({ id: "sensor", actions: { read: (_payload, caller) => `21 degrees, for ${caller.who}` }, allow: () => true });
const sensor = await away.open("sensor");
console.log(await sensor.call("read")); // 21 degrees, for alice
sensor.close();
```

`createLocalEther` and `peer` take one option, `who`: the sender's identity, as reported by the ether for the frames from that end. It can be any value, and when it is omitted the ether reports `undefined`, which identifies nobody. The medium loses nothing, so nothing is resent.

If your `onOpen` or `onClose` throws while a frame is arriving, or your `allow` throws for a call, the error propagates to the ether, while an `allow` that throws for a visitor that enters denies the visitor instead. The local ether delivers each frame in a microtask and catches nothing, so nothing catches the error, and Node terminates the process with it as an uncaught exception.

## Requests and responses: `createClientEther` and `createServerEther`

On a request-response medium, such as HTTP, one side, the client, can only send requests, and the other, the server, can only respond to them. `createClientEther` is the client's ether, and `createServerEther` the server's. For HTTP, [`@ceil-portals/http`](../http/README.md) provides both: the client side over `fetch`, and the server side for any server that works with `Request` and `Response`.

### The client side, with `fetch`

```ts
import { createCore, PortalError } from "@ceil-portals/core";
import { createClientEther } from "@ceil-portals/ether";

const ether = createClientEther<string>({
  exchange: async ({ data, link }) => {
    const answer = await fetch(String(link), { method: "POST", headers: { "Content-Type": "application/json" }, body: data });
    if ([401, 403, 404, 415].includes(answer.status)) throw new PortalError("denied", `the core responded with status ${answer.status}`);
    if (!answer.ok) throw new Error(`the core responded with status ${answer.status}`);
    return (await answer.text()) || undefined;
  },
});

const core = createCore({ ether });
const sensor = await core.open({ id: "sensor", link: "https://example.com/portal" });
console.log(await sensor.call("read"));
core.close();
```

`exchange` sends one frame to the URL that was passed to `open` as its `link`. An empty body means that the response carries no frame. `401`, `403`, `404` and `415` throw a `PortalError`, which means that the other side rejects this side: every connection over that link ends, and here `open` rejects with `denied`. Any other failure, such as `413` or `500`, throws some other error: the frame is lost, and the client's polling timer resends what it carried. This example reads a response of any length. The client side of `@ceil-portals/http` reads no more than the core's [`limits.frame`](../core/README.md#limits).

### The server side, with Node's `http`

```ts
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { createCore } from "@ceil-portals/core";
import { createServerEther } from "@ceil-portals/ether";

const ether = createServerEther<string>();
const core = createCore({ ether });
core.expose({ id: "sensor", actions: { read: () => ({ celsius: 21 }) }, allow: () => true });

// The longest frame, in bytes: the default `limits.frame` is 1048576 characters, as `length` counts them, of at most 3 bytes each.
const LONGEST = 3 * 1048576;

createServer(async (request, response) => {
  if (!(Number(request.headers["content-length"]) <= LONGEST)) return response.writeHead(413).end();
  try {
    const answer = await ether.exchange({ data: await text(request) });
    response.writeHead(200, { "Content-Type": "application/json" }).end(answer ?? "");
  } catch {
    response.writeHead(500).end();
  }
}).listen(8080);
```

Each request's body is passed to `exchange`, and the response is `200` with the frame that `exchange` resolves to, or with an empty body when it resolves to `undefined`. A request whose `Content-Length` is missing, or too long for a frame, gets `413`, and its body is not read, because `exchange` does not limit the length of a body. When `exchange` rejects, the response is `500`. The client treats both as a lost frame. A server that rejects a client, such as one that sends no token, responds with `401`, `403` or `404` instead, and does not call `exchange`. To a request with another `Content-Type` than its own, a server responds with `415`, and names its own in `Accept`.

### The options

`createClientEther(options)`:

| Option | Description |
| --- | --- |
| `exchange({ data, link }, core)` | Sends one frame to the other side that `link` refers to, and returns the response: a frame, `undefined` for none, or a promise of either. Throws a `PortalError` when the other side rejects this side, and any other error when the frame is lost. `core` is the core that sends the frame |
| `pollInterval` | How often, in milliseconds, each connection sends a request, unless its newest request is still waiting for a response. Default: 1000 |
| `responseTimeout` | How long, in milliseconds, the polling timer waits for the response to a connection's newest request before it sends another one for that connection. Default: 30000. With 0, it waits only for a request that carries unacknowledged entries, until that request has ended |

`createServerEther(options)`:

| Option | Description |
| --- | --- |
| `longPollTimeout` | How long, in milliseconds, the server holds a request open (long polling) when the core has nothing to send on it except an acknowledgement. Default: 0, which means that the server responds to every request one event-loop turn after its frame arrived |

Its `exchange({ data, who })` returns a promise that resolves to the frame to respond with, or to `undefined` for none. It rejects with whatever your own code, such as `allow`, threw while the core processed the frame. After `core.close()`, it resolves to the ended frame with the code `gone` for every connection frame, so that a visitor of the closed core stops polling. It does the same before the core's first `expose`, but only for frames packed with `json`, because the ether does not know the core's packager yet. With another packager, it resolves to `undefined` until then, so expose your actions before your server accepts requests.

| `exchange` parameter | Description |
| --- | --- |
| `data` | The frame that the request carried |
| `who` | The sender's identity, as reported by the ether: any value, such as the user that the request's token identifies, or `undefined` when the ether identifies nobody. The core accepts a connection's frames only from the identity that began the connection. Optional |

### Notes

- The client polls. Every `pollInterval` milliseconds, each connection on the client side sends one request, whether or not it has anything new to send, unless its newest request is still waiting for a response. A new call, a reply to the host, and the acknowledgement of a reply do not wait for the timer or for an earlier request: they are sent immediately. Calls that you make together share one request, and a call that you make as soon as a reply arrives also carries the acknowledgement of that reply. The polling timer keeps Node running until `core.close()`.
- The polling timer waits for the response to a connection's newest request, for at most `responseTimeout` milliseconds. The server may hold that request open until it has something to send, and a call that takes longer than `pollInterval` to upload would otherwise be sent twice. With a server that holds requests open, an idle connection costs about one request per `longPollTimeout` or `responseTimeout`, whichever is shorter: the client polls again on the first timer tick after the response arrives, or after `responseTimeout` has expired. With a server that does not hold requests open, it costs one request every `pollInterval` milliseconds. If a request never gets a response, its connection receives nothing until the first timer tick after `responseTimeout` milliseconds, and whatever the server sent in the meantime arrives in the response to the request sent on that tick.
- With `responseTimeout` at 0, an idle connection sends a request on every tick, also while earlier ones are still waiting for a response. Unacknowledged entries are then resent only once the request that carries them has ended, so `exchange` must return or throw eventually.
- When a request fails, the timer resends what it carried on its next tick. This includes the ended frame of a connection that had opened: it is sent again every `pollInterval` milliseconds until it gets a response, or until `core.close()`. A visitor that stops waiting before it is accepted sends its ended frame once.
- Without `longPollTimeout`, when an action finishes later, the response to its call only acknowledges the call, and the reply arrives in the response to that connection's next request, which the polling timer sends within `pollInterval` milliseconds. With `longPollTimeout`, the reply arrives in the response to the request that is being held when the action finishes: that is the call's own request if the action finishes within `longPollTimeout` milliseconds and no newer request for that connection has arrived in the meantime.
- The server cannot initiate. As a host it responds, and it calls its visitors back in its responses, but a frame that is not a response to a request, such as one from an `open` on the server, is lost. The response to each request of a connection carries all replies and calls that the client has not acknowledged, or the oldest ones that fit in a frame, so the next response makes up for one that was lost.
- Without `longPollTimeout`, the server does not hold requests open: it responds once everything that the frame triggered immediately has been sent, so a reply that comes later waits for the next request. With it, the server uses long polling: a request on which the core has nothing to send except an acknowledgement is held for at most `longPollTimeout` milliseconds, and its response then carries that acknowledgement, or nothing. The server responds to it immediately when the core sends a reply or a call back to the visitor on it, or ends its connection; when a newer request for that connection arrives, which is then held in its place; and at `core.close()`.
- You provide the `link`: the client passes the `link` that `open` was given to `exchange` unchanged, so one client ether can reach several servers.

## Files

| File | Description |
| --- | --- |
| `src/index.ts` | The entry point: `createLocalEther`, `createClientEther`, `createServerEther`, and their types |
| `src/local.ts` | `createLocalEther`, the local ether |
| `src/client.ts` | `createClientEther`, the client side |
| `src/server.ts` | `createServerEther`, the server side |
| `tests/exchange.ts` | The tests of the client and server sides, connected in one process |

## Testing

Run the tests in the repository, after `pnpm install` at its root, which links the packages to each other by name. There, a package that imports another one gets that package's source, not its built `dist`: `--conditions=source` tells Node to do so.

From this folder:

```sh
node --conditions=source tests/exchange.ts
```

It prints a line for each check and ends with `PASS, n checks` or `FAIL, k of n checks`.

The local ether is tested where it is used: the core's tests `face`, `extend`, `packagers` and `lossy`, and the space package's tests `core` and `remote`, run over it. `lossy` drops, duplicates and reorders the frames on their way to it. To run one of them, use `node --conditions=source tests/<name>.ts` from `../core` or `../space`.
