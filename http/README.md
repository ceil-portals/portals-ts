# The portals core over HTTP

`@ceil-portals/http` carries the frames of [the portals core](../core/README.md) over HTTP, as the section [Over HTTP](https://github.com/ceil-portals/portals-paradigm#over-http) of the portals paradigm describes it: a request carries one frame to the core's address, and its response carries at most one frame back. A frame is JSON text by default, and `contentType` sets [another content type](#other-content-types). The client side sends the requests, with `fetch`, in a browser or in Node. The server side responds: `handle` takes a `Request` and returns its `Response`, so any server that works with these two types can use it. The server side uses long polling: it holds a request open while it has nothing to send, so that a reply that comes later, or a call back to the visitor, goes out immediately.

The package ships compiled JavaScript with type declarations, as an ES module. TypeScript resolves the types when your project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that sets `module: commonjs` without setting `moduleResolution` does not find them. In the repository, the source files are TypeScript, which Node 22.18 or later runs directly. The package depends only on the portals core, [`@ceil-portals/core`](../core/README.md), and the ethers of [`@ceil-portals/ether`](../ether/README.md).

The package is on npm. Install it together with the portals core and the ethers:

```sh
npm install @ceil-portals/http@beta @ceil-portals/ether@beta @ceil-portals/core@beta
```

## The client side

```ts
import { createCore } from "@ceil-portals/core";
import { createHttpClientEther } from "@ceil-portals/http";

// What you signed in with. The ether reads it at every request.
const session = { token: "7f3c9a" };

const core = createCore({ ether: createHttpClientEther({ url: "https://example.com/portal", token: () => session.token }) });
const sensor = await core.open("sensor");
console.log(await sensor.call("read"));
core.close();
```

Each frame is sent as one `POST` to `url`, with `Content-Type: application/json` by default, and with `Authorization: Bearer` and the token when `token` returns one. `core.open({ id, link })` sends to the address that `link` specifies instead, so one ether can reach several cores. The token is for the core at `url`: a request to the address of a `link` carries none. A `200` response carries a frame back, or nothing when its body is empty. `401`, `403`, `404` and `415` mean that the core rejects this client: `open` rejects with `denied`, every connection over that address ends with `denied`, and none of them sends another request. Any other status, such as `413` or `500`, a response that is longer than the core's [`limits.frame`](../core/README.md#limits), or no response at all, loses the frame, and the polling timer resends what it carried.

## The server side

```ts
import { createCore } from "@ceil-portals/core";
import { createHttpServerEther } from "@ceil-portals/http";

const ether = createHttpServerEther();
const core = createCore({ ether });
core.expose({ id: "sensor", actions: { read: (_payload, caller) => `21 degrees, for ${caller.who}` }, allow: () => true });

// The server's own token check: here, one account and its token.
const accountOf = (authorization: string | null): string | undefined => (authorization === "Bearer 7f3c9a" ? "alice" : undefined);

// How the server handles each request to the core's address.
const serve = async (request: Request): Promise<Response> => {
  const account = accountOf(request.headers.get("Authorization"));
  // A client that the server rejects gets 401 here, and `handle` is not called.
  if (account === undefined) return new Response(null, { status: 401 });
  return ether.handle({ request, who: account });
};
```

You can pass `serve` unchanged to any server that works with `Request` and `Response`, such as `Deno.serve(serve)` or `Bun.serve({ fetch: serve })`.

`handle({ request, who })` responds to one request. A `POST` gets `200` with the ether's `Content-Type`, which is `application/json` by default, and with the frame to respond with as its body, or an empty body when there is none. Any other method gets `405`. A `POST` whose `Content-Type` is not the ether's gets `415`, with the ether's content type in `Accept`: only the media type is compared, so `application/json; charset=utf-8` is accepted. A `POST` whose body is longer than the core's [`limits.frame`](../core/README.md#limits) gets `413`: `handle` checks the `Content-Length` first, and stops reading the body once it is too long. Text is measured in characters, and bytes in bytes, as the core measures a frame. When your own code, such as `allow`, throws while the core processes the frame, the response is `500`. The client side treats `413` and `500` as a lost frame, and sends the frame again, so set the same `limits.frame` on both sides.

`who` is the sender's identity, as reported by the ether: any value, such as the account that the request's token identifies, or `undefined` when the ether identifies nobody. The exposed actions see it as `caller.who`, and the core accepts a connection's frames only from the identity that began the connection.

After `core.close()`, `handle` responds to every connection frame with the ended frame and the code `gone`, so that a visitor of the closed core stops polling. It does the same before the core's first `expose` with `application/json` and `application/cbor`. With [another content type](#other-content-types), the response is empty until then, because the ether does not know the core's packager yet, so expose your actions before your server accepts requests.

Which tokens the server accepts, and how a client gets one, is up to the server. It checks the token before it calls `handle`, and itself responds with `401`, `403` or `404` to a client that it rejects. The client side then gives up every connection over that address, as it does after a `415` from `handle`.

You can run both sides in one process, with no port, for tests and experiments: the client side's `fetch` passes each request to `serve`.

```ts
import { createHttpClientEther } from "@ceil-portals/http";

const near = createCore({
  ether: createHttpClientEther({
    url: "https://example.com/portal",
    token: () => "7f3c9a",
    fetch: async (input, init) => serve(new Request(input, init)),
  }),
});
const sensor = await near.open("sensor");
console.log(await sensor.call("read")); // 21 degrees, for alice
near.close();
core.close();
```

### With Node's built-in `http`

Node's `http` does not use `Request` and `Response`. With it, pass each request's body to the ether's `exchange({ data, who })`, as in [`@ceil-portals/ether`](../ether/README.md):

```ts
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { createCore } from "@ceil-portals/core";
import { createHttpServerEther } from "@ceil-portals/http";

const ether = createHttpServerEther();
const core = createCore({ ether });
core.expose({ id: "sensor", actions: { read: () => ({ celsius: 21 }) }, allow: () => true });

// The longest frame, in bytes: the default `limits.frame` is 1048576 characters, as `length` counts them, of at most 3 bytes each.
const LONGEST = 3 * 1048576;

createServer(async (request, response) => {
  // The server's own token check goes here, as in `serve` above.
  if (!(Number(request.headers["content-length"]) <= LONGEST)) return response.writeHead(413).end();
  try {
    const answer = await ether.exchange({ data: await text(request) });
    response.writeHead(200, { "Content-Type": "application/json" }).end(answer ?? "");
  } catch {
    response.writeHead(500).end();
  }
}).listen(8080);
```

This server reads and responds with JSON text. With another content type, pass each body to `exchange` as your packager expects it, a string or a `Uint8Array`, and respond with that `Content-Type`. A request whose `Content-Length` is missing, or too long for a frame, gets `413`, and its body is not read, because `exchange` does not limit the length of a body. To a request with another `Content-Type` than its own, a server responds with `415`, and names its own in `Accept`.

## Other content types

JSON text is the default. `contentType` sets another way to pack frames, together with the core's packager. Both sides must use the same content type and the same packager. With `application/cbor`, use the `cbor` packager:

```ts
import { cbor, createCore } from "@ceil-portals/core";
import { createHttpClientEther, createHttpServerEther } from "@ceil-portals/http";

// The server side.
const ether = createHttpServerEther({ contentType: "application/cbor" });
const core = createCore({ ether, packager: cbor });

// The client side.
const near = createCore({
  ether: createHttpClientEther({ url: "https://example.com/portal", contentType: "application/cbor" }),
  packager: cbor,
});
```

The ether carries what the packager returns: a string when the content type is `application/json` or starts with `text/`, and a `Uint8Array` for any other content type. Upper case and parameters make no difference: with `application/json; charset=utf-8`, the ether carries strings. The compiler checks that the packager goes with the content type. So a packager of your own that returns strings goes with a `text/` type that you choose, and one that returns bytes with any other type. The server side responds with `415` to a request whose `Content-Type` is not its own, and the client side then ends every connection over that address with `denied`.

## The options

`createHttpClientEther(options)` returns the ether of the client side:

| Option | Description |
| --- | --- |
| `url` | The core's address, as a string or a `URL`. A connection whose `open` was given a `link` sends its requests to that address instead |
| `contentType` | How the core's packager packs a frame: sent as `Content-Type`, and expected of each response. Default: `application/json`, for the `json` packager. See [Other content types](#other-content-types) |
| `token` | Called at every request to `url`. Its return value, or the value its promise resolves to, is sent as `Authorization: Bearer <it>`. When it returns nothing, the request has no such header. A request to the address of a `link` carries no token, and does not call `token` |
| `fetch` | The function that makes the requests. The `body` of the response that it returns is read as a stream. Default: the global `fetch` |
| `pollInterval` | How often, in milliseconds, each connection sends a request, unless its newest request is still waiting for a response. Default: 1000 |
| `responseTimeout` | How long, in milliseconds, the polling timer waits for the response to a connection's newest request before it sends another one for that connection. Default: 30000, which is longer than the server side's default `longPollTimeout`, so a request that is held that long gets its response before the client side polls again. With 0, it waits only for a request that carries unacknowledged entries, until that request has ended |

`createHttpServerEther(options)` returns the ether of the server side, with `handle({ request, who })`, and `exchange({ data, who })` for a server that does not use `Request` and `Response`:

| Option | Description |
| --- | --- |
| `longPollTimeout` | How long, in milliseconds, the server side holds a request open (long polling) when the core has nothing to send on it except an acknowledgement. Default: 25000 |
| `contentType` | How the core's packager packs a frame: the `Content-Type` that a request must have, and that a response has. Default: `application/json`, for the `json` packager. See [Other content types](#other-content-types) |

## Notes

- The token is sent to `url` and to no other address, so it never reaches a `link` that somebody else provided. A second core that takes a token needs its own ether, with that core's address as its `url`.
- Redirects are never followed: every request is made with `redirect: "error"`, so an address that responds with a redirect fails the request, and the frame is lost as with any other failure. A frame, and a token with it, reach the address they were sent to and no other.
- A call's reply arrives in the response to the call's own request when the action finishes within `longPollTimeout` milliseconds and before that connection sends another request. A reply sent later, or a call back from the host, goes out immediately in the response to the request held for that connection at that moment, and waits for the next request if none is held. When a response is lost, the response to the connection's next request carries the same reply again.
- The client side polls. Every `pollInterval` milliseconds, it sends one request for each connection, whether or not it has anything new to send, but it skips a connection while its newest request is still waiting for a response, for at most `responseTimeout` milliseconds: a call that takes longer than `pollInterval` to upload is not sent twice. A new call, and the acknowledgement of a reply, are sent immediately, and a call that you make as soon as a reply arrives also carries the acknowledgement of that reply. Each newer request for a connection releases the request held for it. So while `pollInterval` is shorter than `longPollTimeout`, each connection has a request held almost all the time. An idle connection costs about one request per `longPollTimeout` or `responseTimeout`, whichever is shorter, if neither is 0: about one every 25 seconds with the defaults. With `responseTimeout` at 0, it costs one request every `pollInterval` milliseconds. The polling timer keeps Node running until `core.close()`.
- If a request never gets a response, for example because something along the way holds it without responding, its connection receives nothing until the first timer tick after `responseTimeout`, which defaults to 30 seconds. Whatever the core sent in the meantime arrives in the response to the request sent on that tick.
- When you leave, and the request that carries the ended frame fails, the client side sends it again every `pollInterval` milliseconds until it gets a response, or until `core.close()`. Until then, the host keeps the connection.
- A proxy between the two sides that cuts off a request which stays idle for longer than its own limit, often 30 or 60 seconds, makes a held request fail: the client side treats it as a lost frame, and polls again on its timer. So keep `longPollTimeout` below that limit.
- A browser page from another origin can send requests only if the server allows that origin. Because every request carries a `Content-Type` such as `application/json`, and a token when there is one, the browser first sends a preflight request with `OPTIONS`, and `handle` responds to that with `405`. Responding to the preflight, and allowing the origin in the responses, is up to the server, as is how many requests it accepts.

## Files

| File | Description |
| --- | --- |
| `src/index.ts` | `createHttpClientEther`, `createHttpServerEther`, and their types |
| `tests/http.ts` | The tests, with both sides in one process and the client side's `fetch` passing each request to `handle`: the requests and their responses, a token, a link, the statuses that end a connection and those that lose a frame, other content types and the `415` response, how much of a body is read and the `413` response, `who`, a reply and a call back in the response to a held request, an `allow` that throws, `close`, a server side that exposes nothing, and what an idle connection costs |
| `tests/types.ts` | What an ether carries for each content type, as the type `HttpData` states it: the compiler checks it, and it is never run |

## Testing

Run the tests in the repository, after `pnpm install` at its root, which links the packages to each other by name. There, a package that imports another one gets that package's source, not its built `dist`: `--conditions=source` tells Node to do so.

From this folder:

```sh
node --conditions=source tests/http.ts
```

It prints a line for each check and ends with `PASS, n checks` or `FAIL, k of n checks`.

`tests/types.ts` is checked by the compiler. From the root of the repository:

```sh
pnpm typecheck
```
