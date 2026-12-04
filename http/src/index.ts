// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The portals core over HTTP, as the paradigm's part "Over HTTP" has it: a request carries one frame as JSON text to
// the portal's address, and its response at most one frame back. One side asks, with `fetch`. The other answers,
// with a function from a request to its response, for any server that speaks `Request` and `Response`.

import { PortalError, type Ether } from "@ceil-portals/core";
import { createClientEther, createServerEther, type ServerEther } from "@ceil-portals/ether";

export type HttpClientOptions = {
  /** The portal's address. `open` may name another one as its `link`. */
  url: string | URL;
  /** Asked at every request to `url`. What it gives is sent as `Authorization: Bearer <it>`; when it gives nothing, the
   * request has no such header. A request to the address of a `link` carries none, and does not ask. */
  token?: () => string | undefined | Promise<string | undefined>;
  /** What makes the requests. The global `fetch` when left out. */
  fetch?: typeof fetch;
  /** Every so many milliseconds, every connection asks once, but one that `hold` leaves alone. 1000 when left out. */
  again?: number;
  /** In milliseconds: for how long the clock leaves alone a connection whose entries are all confirmed while its newest
   * request waits for its answer. 30000 when left out: longer than the answering side holds a request when its own
   * `hold` is left out. */
  hold?: number;
};

/** The asking side: each frame leaves as one `POST`, and the response brings a frame back, or nothing. `401`, `403` and
 * `404` end every connection over that address with `denied`. Any other failure loses the frame, and the clock says
 * again what it carried. */
export const createHttpClientEther = ({ url, token, fetch: ask = fetch, again, hold = 30000 }: HttpClientOptions): Ether<string> =>
  createClientEther<string>({
    again,
    hold,
    exchange: async ({ data, link }) => {
      // The token is for the portal at `url`: the address of a link is never handed it.
      const bearer = link == null ? await token?.() : undefined;
      const answer = await ask(String(link ?? url), {
        method: "POST",
        // A redirect is never followed, so that a frame and its token reach the address they were sent to and no other.
        redirect: "error",
        headers: { "Content-Type": "application/json", ...(bearer && { Authorization: `Bearer ${bearer}` }) },
        body: data,
      });
      // A response that brings no frame is let go of, so that its connection is free for the next request.
      if (!answer.ok) await answer.body?.cancel();
      if (answer.status === 401 || answer.status === 403 || answer.status === 404) throw new PortalError("denied", `the portal answered ${answer.status}`);
      if (!answer.ok) throw new Error(`the portal answered ${answer.status}`);
      return (await answer.text()) || undefined;
    },
  });

export type HttpServerOptions = {
  /** In milliseconds: for how long a request is held when the portal has nothing to say to it but where it stands.
   * 25000 when left out. */
  hold?: number;
};

export type HttpServerEther = ServerEther<string> & {
  /** Answers one request. A `POST` gets `200`, with the frame to answer with as JSON text, or with an empty body; any
   * other method gets `405`; and the program's own code that throws while the portal takes the frame, such as
   * `allow`, gets `500`. `who` is who the request vouches for, such as the account that its token names. */
  handle(payload: { request: Request; who?: unknown }): Promise<Response>;
};

/** The answering side: the answering ether of `@ceil-portals/ether`, which holds a request for `hold` milliseconds at
 * most, with `handle` for a server that speaks `Request` and `Response`. */
export const createHttpServerEther = ({ hold = 25000 }: HttpServerOptions = {}): HttpServerEther => {
  const ether = createServerEther<string>({ hold });
  return {
    ...ether,
    handle: async ({ request, who }) => {
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      try {
        const answer = await ether.exchange({ data: await request.text(), who });
        return new Response(answer ?? "", { status: 200, headers: { "Content-Type": "application/json" } });
      } catch {
        return new Response(null, { status: 500 });
      }
    },
  };
};
