# The portals core over HTTP

`@ceil-portals/http` carries the frames of [the portals core](../core/README.md) over HTTP, as the part "Over HTTP" of the portals paradigm sets it down: a request carries one frame as JSON text to the portal's address, and its response at most one frame back. One side asks, with `fetch`, in a browser or in Node. The other side answers: `handle` takes a `Request` and gives its `Response`, so any server that speaks the two can take it. The answering side holds a request while it has nothing to say, so that a reply that comes later, or a call back to the visitor, goes out at once.

Built, the package is JavaScript with its types. It is an ES module. TypeScript finds its types when the project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that says `module: commonjs` and names no `moduleResolution` does not find them. In the repository, the files are TypeScript that Node 22.18 or later runs as they are. The package uses the portals core, [`@ceil-portals/core`](../core/README.md), and the ethers of [`@ceil-portals/ether`](../ether/README.md), and nothing else.

The package is on npm. A program takes the portals core and the ethers with it:

```sh
npm install @ceil-portals/http @ceil-portals/ether @ceil-portals/core
```

## The asking side

```ts
import { createPortal } from "@ceil-portals/core";
import { createHttpClientEther } from "@ceil-portals/http";

// What this program signed in with. It is asked for at every request.
const session = { token: "7f3c9a" };

const portal = createPortal({ ether: createHttpClientEther({ url: "https://example.com/portal", token: () => session.token }) });
const sensor = await portal.open("sensor");
console.log(await sensor.call("read"));
portal.close();
```

Each frame leaves as one `POST` to `url`, with `Content-Type: application/json`, and with `Authorization: Bearer` and the token when `token` gives one. `portal.open({ id, link })` asks the address that `link` names instead, so one ether reaches several portals. The token is for the portal at `url`: a request to the address of a `link` carries none. A response of `200` brings a frame back, or nothing when its body is empty. `401`, `403` and `404` mean that the portal will not have this client: `open` rejects with `denied`, every connection over that address is over with `denied`, and none of them asks again. Any other status, or no response at all, loses the frame, and what it carried is said again on the clock.

## The answering side

```ts
import { createPortal } from "@ceil-portals/core";
import { createHttpServerEther } from "@ceil-portals/http";

const ether = createHttpServerEther();
const portal = createPortal({ ether });
portal.expose({ id: "sensor", actions: { read: (_payload, caller) => `21 degrees, for ${caller.who}` }, allow: () => true });

// The server's own check of the token: here, one account and its token.
const accountOf = (authorization: string | null): string | undefined => (authorization === "Bearer 7f3c9a" ? "alice" : undefined);

// What the server does with each request to the portal's address.
const serve = async (request: Request): Promise<Response> => {
  const account = accountOf(request.headers.get("Authorization"));
  // A client that the server will not have gets 401 here, and `handle` is not called.
  if (account === undefined) return new Response(null, { status: 401 });
  return ether.handle({ request, who: account });
};
```

`serve` goes as it is to any server that speaks `Request` and `Response`, such as `Deno.serve(serve)` or `Bun.serve({ fetch: serve })`.

`handle({ request, who })` answers one request. A `POST` gets `200` with `Content-Type: application/json`, and with the frame to answer with as its body, or an empty body when there is none. Any other method gets `405`. `who` is who the request vouches for, such as the account that its token names: the exposed actions see it as `caller.who`, and a connection's frames are taken only from who began it. When the program's own code throws while the portal takes the frame, such as `allow`, the answer is `500`, which the asking side takes for a frame lost.

Which tokens the server takes, and how a client gets one, is the server's own business. It checks the token before `handle`, and answers a client that it will not have with `401`, `403` or `404` itself. The asking side then gives up every connection over that address.

Both sides in one process, with no port, for checks and for trying things out: the asking side's `fetch` hands each request to `serve`.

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

### With Node's own `http`

Node's `http` does not speak `Request` and `Response`. There, each request's body goes to the ether's `exchange({ data, who })`, as in [`@ceil-portals/ether`](../ether/README.md):

```ts
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { createPortal } from "@ceil-portals/core";
import { createHttpServerEther } from "@ceil-portals/http";

const ether = createHttpServerEther();
const portal = createPortal({ ether });
portal.expose({ id: "sensor", actions: { read: () => ({ celsius: 21 }) }, allow: () => true });

createServer(async (request, response) => {
  // The server's own check of the token goes here, as in `serve` above.
  try {
    const answer = await ether.exchange({ data: await text(request) });
    response.writeHead(200, { "Content-Type": "application/json" }).end(answer ?? "");
  } catch {
    response.writeHead(500).end();
  }
}).listen(8080);
```

## The options

`createHttpClientEther(options)` gives the ether of the asking side:

| Option | What it is |
| --- | --- |
| `url` | The portal's address, as text or a `URL`. A connection whose `open` was given a `link` asks that address instead |
| `token` | Asked at every request to `url`. What it gives, or the promise of it, is sent as `Authorization: Bearer <it>`. When it gives nothing, the request has no such header. A request to the address of a `link` carries none, and does not ask |
| `fetch` | What makes the requests. The global `fetch` when left out |
| `again` | Every so many milliseconds, every connection asks once, but one that `hold` leaves alone. 1000 when left out |
| `hold` | In milliseconds: for how long the clock leaves alone a connection whose entries are all confirmed while its newest request waits for its answer. 30000 when left out: longer than the answering side holds a request when its own `hold` is left out, so a request that is held that long is answered before the clock asks again |

`createHttpServerEther(options)` gives the ether of the answering side, with `handle({ request, who })`, and `exchange({ data, who })` for a server that does not speak `Request` and `Response`:

| Option | What it is |
| --- | --- |
| `hold` | In milliseconds: for how long a request is held when the portal has nothing to say to it but where it stands. 25000 when left out |

## What to know

- The token goes to `url` and to no other address, so a `link` that somebody else wrote cannot be handed it. A second portal that takes a token gets an ether of its own, with that portal's address as its `url`.
- A redirect is never followed: every request is made with `redirect: "error"`, so an address that answers with one fails the request, and the frame is lost as with any other failure. A frame, and a token with it, reach the address they were sent to and no other.
- A call's reply comes in the answer to its own request when the action ends within the answering side's `hold` and before that connection asks again. A reply that is said later, or a call back from the host, goes out at once in the answer to the request held for that connection at the time, and waits for the next request when none is held.
- The asking side asks once every `again` milliseconds for each connection, with something new or not, but leaves alone a connection whose entries are all confirmed while its newest request waits for its answer, for the asking side's `hold` at most. Each newer request of a connection lets the one held for it go. So while `again` is below the answering side's `hold`, each connection has a request held almost all the time. With both sides holding, a quiet connection costs about one request per hold, the shorter of the two sides' `hold`: one every 25 seconds or so at their defaults. With the asking side's `hold` at 0, it costs a request every `again` milliseconds. The clock keeps Node running until `portal.close()`.
- A request that never answers, such as one that something on the way keeps without answering it, leaves its connection unheard until the clock's first turn after the asking side's `hold`, 30 seconds when it is left out. What the portal said meanwhile comes in the answer to the request that the clock makes then.
- A proxy between the two sides that cuts a request which stays quiet for longer than its own limit, often 30 or 60 seconds, makes a held request fail: the asking side takes it for a frame lost, and asks again on the clock. So the answering side's `hold` stays below that limit.
- A page in a browser at another origin can ask only when the server allows that origin. The browser first asks with `OPTIONS`, the preflight, since every request carries `Content-Type: application/json`, and a token when there is one, and `handle` answers that `405`. Answering the preflight, and allowing the origin in the answers, is the server's own business, as are the largest body that it takes and how many requests it takes.

## Files

| File | What it is |
| --- | --- |
| `src/index.ts` | `createHttpClientEther`, `createHttpServerEther`, and their types |
| `tests/http.ts` | The checks, with both sides in one process and the asking side's `fetch` handing each request to `handle`: what the requests and their answers are, a token, a link, the statuses that end a connection and those that lose a frame, `who`, a reply and a call back in the answer to a held request, an `allow` that throws, `close`, and what a quiet connection costs |

## Check it

The checks are run in the repository, after `pnpm install` at its root, which links the packages to each other by name. There a package that names another of the four gets its source, not its built `dist`: `--conditions=source` tells Node so.

From this folder:

```sh
node --conditions=source tests/http.ts
```

It prints its checks and ends with `PASS, n checks` or `FAIL, k of n checks`.
