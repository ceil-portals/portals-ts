// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The portals core over HTTP, as the paradigm's section "Over HTTP" defines it: a request carries one frame as JSON
// text to the portal's address, and its response carries at most one frame back. The client side sends the requests,
// with `fetch`. The server side responds, with a function from a request to its response, for any server that works
// with `Request` and `Response`.

import { PortalError, type Ether } from "@ceil-portals/core";
import { createClientEther, createServerEther, type ServerEther } from "@ceil-portals/ether";

export type HttpClientOptions = {
  /** The portal's address. `open` may specify another one as its `link`. */
  url: string | URL;
  /** Called at every request to `url`. Its return value is sent as `Authorization: Bearer <it>`; when it returns
   * nothing, the request has no such header. A request to the address of a `link` carries no token, and does not call
   * this function. */
  token?: () => string | undefined | Promise<string | undefined>;
  /** The function that makes the requests. Default: the global `fetch`. */
  fetch?: typeof fetch;
  /** The polling interval, in milliseconds: each connection sends one request per interval, unless `hold` keeps it
   * idle. Default: 1000. */
  again?: number;
  /** How long, in milliseconds, the polling timer skips a connection whose entries are all acknowledged while its
   * newest request waits for a response. Default: 30000, longer than the server side holds a request with its default
   * `hold`. */
  hold?: number;
};

/** The client side: each frame is sent as one `POST`, and the response carries a frame back, or nothing. `401`, `403`
 * and `404` end every connection over that address with `denied`. Any other failure loses the frame, and the polling
 * timer resends what it carried. */
export const createHttpClientEther = ({ url, token, fetch: ask = fetch, again, hold = 30000 }: HttpClientOptions): Ether<string> =>
  createClientEther<string>({
    again,
    hold,
    exchange: async ({ data, link }) => {
      // The token is for the portal at `url`: it is never sent to the address of a link.
      const bearer = link == null ? await token?.() : undefined;
      const answer = await ask(String(link ?? url), {
        method: "POST",
        // A redirect is never followed, so that a frame and its token reach the address they were sent to and no other.
        redirect: "error",
        headers: { "Content-Type": "application/json", ...(bearer && { Authorization: `Bearer ${bearer}` }) },
        body: data,
      });
      // A response that carries no frame is released, so that its HTTP connection is free for the next request.
      if (!answer.ok) await answer.body?.cancel();
      if (answer.status === 401 || answer.status === 403 || answer.status === 404) throw new PortalError("denied", `the portal responded with status ${answer.status}`);
      if (!answer.ok) throw new Error(`the portal responded with status ${answer.status}`);
      return (await answer.text()) || undefined;
    },
  });

export type HttpServerOptions = {
  /** How long, in milliseconds, a request is held open when the portal has nothing to send on it but an
   * acknowledgement. Default: 25000. */
  hold?: number;
};

export type HttpServerEther = ServerEther<string> & {
  /** Responds to one request. A `POST` gets `200`, with the frame to respond with as JSON text, or with an empty body;
   * any other method gets `405`; and when the application's code, such as `allow`, throws while the portal processes
   * the frame, the response is `500`. `who` is the sender's identity, as reported by the ether: any value, such as the
   * account that the request's token identifies, or `undefined` when the ether identifies nobody. */
  handle(payload: { request: Request; who?: unknown }): Promise<Response>;
};

/** The server side: the server ether of `@ceil-portals/ether`, which holds a request for at most `hold` milliseconds,
 * with `handle` for a server that works with `Request` and `Response`. */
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
