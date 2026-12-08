# The portals core over HTTP

`@ceil-portals/http` carries the frames of [the portals core](../core/README.md) over HTTP, as the section [Over HTTP](https://github.com/ceil-portals/portals-paradigm#over-http) of the portals paradigm defines it: a request carries one frame as JSON text to the portal's address, and its response carries at most one frame back. The client side sends the requests, with `fetch`, in a browser or in Node. The server side responds: `handle` takes a `Request` and returns its `Response`, so any server that works with these two types can use it. The server side uses long polling: it holds a request open while it has nothing to send, so that a reply that comes later, or a call back to the visitor, goes out immediately.

The package ships compiled JavaScript with type declarations, as an ES module. TypeScript resolves the types when your project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that sets `module: commonjs` without setting `moduleResolution` does not find them. In the repository, the source files are TypeScript, which Node 22.18 or later runs directly. The package depends only on the portals core, [`@ceil-portals/core`](../core/README.md), and the ethers of [`@ceil-portals/ether`](../ether/README.md).

The package is on npm. Install it together with the portals core and the ethers:

```sh
npm install @ceil-portals/http @ceil-portals/ether @ceil-portals/core
```

## The client side

```ts
import { createPortal } from "@ceil-portals/core";
import { createHttpClientEther } from "@ceil-portals/http";

// What you signed in with. The ether reads it at every request.
const session = { token: "7f3c9a" };

const portal = createPortal({ ether: createHttpClientEther({ url: "https://example.com/portal", token: () => session.token }) });
const sensor = await portal.open("sensor");
console.log(await sensor.call("read"));
portal.close();
```

Each frame is sent as one `POST` to `url`, with `Content-Type: application/json`, and with `Authorization: Bearer` and the token when `token` returns one. `portal.open({ id, link })` sends to the address that `link` specifies instead, so one ether can reach several portals. The token is for the portal at `url`: a request to the address of a `link` carries none. A `200` response carries a frame back, or nothing when its body is empty. `401`, `403` and `404` mean that the portal rejects this client: `open` rejects with `denied`, every connection over that address ends with `denied`, and none of them sends another request. Any other status, or no response at all, loses the frame, and the polling timer resends what it carried.

## The server side

```ts
import { createPortal } from "@ceil-portals/core";
import { createHttpServerEther } from "@ceil-portals/http";

const ether = createHttpServerEther();
const portal = createPortal({ ether });
portal.expose({ id: "sensor", actions: { read: (_payload, caller) => `21 degrees, for ${caller.who}` }, allow: () => true });

// The server's own token check: here, one account and its token.
const accountOf = (authorization: string | null): string | undefined => (authorization === "Bearer 7f3c9a" ? "alice" : undefined);

// How the server handles each request to the portal's address.
const serve = async (request: Request): Promise<Response> => {
  const account = accountOf(request.headers.get("Authorization"));
  // A client that the server rejects gets 401 here, and `handle` is not called.
  if (account === undefined) return new Response(null, { status: 401 });
  return ether.handle({ request, who: account });
};
```

You can pass `serve` unchanged to any server that works with `Request` and `Response`, such as `Deno.serve(serve)` or `Bun.serve({ fetch: serve })`.

`handle({ request, who })` responds to one request. A `POST` gets `200` with `Content-Type: application/json`, and with the frame to respond with as its body, or an empty body when there is none. Any other method gets `405`. `who` is the sender's identity, as reported by the ether: any value, such as the account that the request's token identifies, or `undefined` when the ether identifies nobody. The exposed actions see it as `caller.who`, and the portal accepts a connection's frames only from the identity that began the connection. When your own code, such as `allow`, throws while the portal processes the frame, the response is `500`, which the client side treats as a lost frame.

Which tokens the server accepts, and how a client gets one, is up to the server. It checks the token before it calls `handle`, and itself responds with `401`, `403` or `404` to a client that it rejects. The client side then gives up every connection over that address.

You can run both sides in one process, with no port, for tests and experiments: the client side's `fetch` passes each request to `serve`.

```ts
import { createHttpClientEther } from "@ceil-portals/http";

const near = createPortal({
  ether: createHttpClientEther({
    url: "https://example.com/portal",
    token: () => "7f3c9a",
    fetch: async (input, init) => serve(new Request(input, init)),
  }),
});
const sensor = await near.open("sensor");
console.log(await sensor.call("read")); // 21 degrees, for alice
near.close();
portal.close();
```

### With Node's built-in `http`

Node's `http` does not use `Request` and `Response`. With it, pass each request's body to the ether's `exchange({ data, who })`, as in [`@ceil-portals/ether`](../ether/README.md):

```ts
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { createPortal } from "@ceil-portals/core";
import { createHttpServerEther } from "@ceil-portals/http";

const ether = createHttpServerEther();
const portal = createPortal({ ether });
portal.expose({ id: "sensor", actions: { read: () => ({ celsius: 21 }) }, allow: () => true });

createServer(async (request, response) => {
  // The server's own token check goes here, as in `serve` above.
  try {
    const answer = await ether.exchange({ data: await text(request) });
    response.writeHead(200, { "Content-Type": "application/json" }).end(answer ?? "");
  } catch {
    response.writeHead(500).end();
  }
}).listen(8080);
```

## The options

`createHttpClientEther(options)` returns the ether of the client side:

| Option | Description |
| --- | --- |
| `url` | The portal's address, as a string or a `URL`. A connection whose `open` was given a `link` sends its requests to that address instead |
| `token` | Called at every request to `url`. Its return value, or the value its promise resolves to, is sent as `Authorization: Bearer <it>`. When it returns nothing, the request has no such header. A request to the address of a `link` carries no token, and does not call `token` |
| `fetch` | The function that makes the requests. Default: the global `fetch` |
| `again` | The polling interval, in milliseconds. Each connection sends one request per interval, unless `hold` is keeping it idle. Default: 1000 |
| `hold` | How long, in milliseconds, the polling timer skips a connection whose entries are all acknowledged while its newest request is still waiting for a response. Default: 30000, which is longer than the server side holds a request with its default `hold`, so a request that is held that long gets its response before the client side polls again |

`createHttpServerEther(options)` returns the ether of the server side, with `handle({ request, who })`, and `exchange({ data, who })` for a server that does not use `Request` and `Response`:

| Option | Description |
| --- | --- |
| `hold` | How long, in milliseconds, the server side holds a request open (long polling) when the portal has nothing to send on it except an acknowledgement. Default: 25000 |

## Notes

- The token is sent to `url` and to no other address, so it never reaches a `link` that somebody else provided. A second portal that takes a token needs its own ether, with that portal's address as its `url`.
- Redirects are never followed: every request is made with `redirect: "error"`, so an address that responds with a redirect fails the request, and the frame is lost as with any other failure. A frame, and a token with it, reach the address they were sent to and no other.
- A call's reply arrives in the response to the call's own request when the action finishes within the server side's `hold` and before that connection sends another request. A reply sent later, or a call back from the host, goes out immediately in the response to the request held for that connection at that moment, and waits for the next request if none is held.
- The client side polls. Every `again` milliseconds, the polling interval, it sends one request for each connection, whether or not it has anything new to send, but it skips a connection whose entries are all acknowledged while its newest request is still waiting for a response, for at most the client side's `hold`. Each newer request for a connection releases the request held for it. So while `again` is shorter than the server side's `hold`, each connection has a request held almost all the time. With a `hold` on both sides, an idle connection costs about one request per `hold` period, using the shorter of the two sides' values: about one every 25 seconds with the defaults. With the client side's `hold` at 0, it costs one request every `again` milliseconds. The polling timer keeps Node running until `portal.close()`.
- If a request never gets a response, for example because something along the way holds it without responding, its connection receives nothing until the first timer tick after the client side's `hold`, which defaults to 30 seconds. Whatever the portal sent in the meantime arrives in the response to the request sent on that tick.
- A proxy between the two sides that cuts off a request which stays idle for longer than its own limit, often 30 or 60 seconds, makes a held request fail: the client side treats it as a lost frame, and polls again on its timer. So keep the server side's `hold` below that limit.
- A browser page from another origin can send requests only if the server allows that origin. Because every request carries `Content-Type: application/json`, and a token when there is one, the browser first sends a preflight request with `OPTIONS`, and `handle` responds to that with `405`. Responding to the preflight, and allowing the origin in the responses, is up to the server, as are the largest body that it accepts and how many requests it accepts.

## Files

| File | Description |
| --- | --- |
| `src/index.ts` | `createHttpClientEther`, `createHttpServerEther`, and their types |
| `tests/http.ts` | The tests, with both sides in one process and the client side's `fetch` passing each request to `handle`: the requests and their responses, a token, a link, the statuses that end a connection and those that lose a frame, `who`, a reply and a call back in the response to a held request, an `allow` that throws, `close`, and what an idle connection costs |

## Testing

Run the tests in the repository, after `pnpm install` at its root, which links the packages to each other by name. There, a package that imports another of the four gets that package's source, not its built `dist`: `--conditions=source` tells Node to do so.

From this folder:

```sh
node --conditions=source tests/http.ts
```

It prints a line for each check and ends with `PASS, n checks` or `FAIL, k of n checks`.
