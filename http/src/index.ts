// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The portals core over HTTP, as the paradigm's section "Over HTTP" describes it: a request carries one frame to the
// core's address, and its response carries at most one frame back. `Content-Type` names how a frame is packed. The
// client side sends the requests, with `fetch`. The server side responds, with a function from a request to its
// response, for any server that works with `Request` and `Response`.

import { cbor, createCore, json, PortalError, type Core, type Ether } from "@ceil-portals/core";
import { createClientEther, createServerEther, type ServerEther } from "@ceil-portals/ether";

/** What HTTP allows between a media type and its parameters. */
type Blank = " " | "\t";

/** A frame as an ether carries it over HTTP: a string when the content type is `application/json` or a `text/` type,
 * and a `Uint8Array` for any other content type. Upper case and parameters, such as `; charset=utf-8`, make no
 * difference. For a content type that the compiler does not know, such as any `string`, it is one of the two. */
export type HttpData<Type extends string = "application/json"> = Type extends `${infer Media};${string}`
  ? HttpData<Media>
  : Type extends `${Blank}${infer Rest}` | `${infer Rest}${Blank}`
    ? HttpData<Rest>
    : Lowercase<Type> extends "application/json" | `text/${string}`
      ? string
      : "application/json" extends Lowercase<Type>
        ? string | Uint8Array
        : Uint8Array;

/** The media type of a `Content-Type` value: in lower case, without its parameters. */
const mediaTypeOf = (contentType: string): string => contentType.split(";")[0].trim().toLowerCase();

/** Reads a body as the packager of that media type expects it: a string, or the bytes. Returns `undefined` for a body
 * that is longer than the core's `limits.frame`, measured as the core measures a frame: a string in characters, and
 * bytes in bytes. The rest of such a body is not read. */
const bodyOf = async (message: Request | Response, type: string, core: Core): Promise<string | Uint8Array | undefined> => {
  const most = core.state().limits?.frame ?? 1048576; // a state without limits has the default ones
  const isText = type === "application/json" || type.startsWith("text/");
  // `Content-Length` counts bytes, at most 3 for each character that `length` counts. It is not used for a response,
  // which may be compressed: it is then not the length of the body that is read.
  if ("method" in message && Number(message.headers.get("Content-Length")) > (isText ? 3 * most : most)) return undefined;
  const reader = message.body?.getReader();
  const counter = new TextDecoder(); // decodes text only to count its characters
  let length = 0;
  // The bytes read so far are the first `at` of `bytes`. They are copied into one array, because a body can arrive in
  // pieces of one byte, and a list of those uses many times the memory of the body.
  let bytes = new Uint8Array(0);
  let at = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    length += isText ? counter.decode(value, { stream: true }).length : value.length;
    if (length > most) {
      await reader.cancel();
      return undefined;
    }
    if (at + value.length > bytes.length) {
      const longer = new Uint8Array(Math.max(at + value.length, 2 * bytes.length));
      longer.set(bytes);
      bytes = longer;
    }
    bytes.set(value, at);
    at += value.length;
  }
  return isText ? new TextDecoder().decode(bytes.subarray(0, at)) : bytes.slice(0, at);
};

export type HttpClientOptions<Type extends string = "application/json"> = {
  /** The core's address. `open` may specify another one as its `link`. */
  url: string | URL;
  /** How the core's packager packs a frame, sent as `Content-Type` and expected of each response. Default:
   * `application/json`, for the `json` packager. With `application/json` or a `text/` type, the ether carries strings;
   * with any other type, such as `application/cbor` for the `cbor` packager, it carries `Uint8Array`s. */
  contentType?: Type;
  /** Called at every request to `url`. Its return value is sent as `Authorization: Bearer <it>`; when it returns
   * nothing, the request has no such header. A request to the address of a `link` carries no token, and does not call
   * this function. */
  token?: () => string | undefined | Promise<string | undefined>;
  /** The function that makes the requests. The `body` of the response that it returns is read as a stream. Default: the
   * global `fetch`. */
  fetch?: typeof fetch;
  /** How often, in milliseconds, each connection sends a request, unless its newest one still waits for a response.
   * Default: 1000. */
  pollInterval?: number;
  /** How long, in milliseconds, the polling timer waits for the response to a connection's newest request before it
   * sends another one for that connection. Default: 30000, longer than the server side's default `longPollTimeout`.
   * With 0, it waits only for a request that carries unacknowledged entries, until that request has ended. */
  responseTimeout?: number;
};

/** The client side: each frame is sent as one `POST`, and the response carries a frame back, or nothing. `401`, `403`,
 * `404` and `415` end every connection over that address with `denied`. Any other failure, which includes a response
 * that is longer than the core's `limits.frame`, loses the frame, and the polling timer resends what it carried. */
export const createHttpClientEther = <Type extends string = "application/json">(options: HttpClientOptions<Type>): Ether<HttpData<Type>> => {
  const { url, token, fetch: ask = fetch, pollInterval, responseTimeout, contentType = "application/json" } = options;
  return createClientEther<HttpData<Type>>({
    pollInterval,
    responseTimeout,
    exchange: async ({ data, link }, core) => {
      // The token is for the core at `url`: it is never sent to the address of a link.
      const bearer = link == null ? await token?.() : undefined;
      const answer = await ask(String(link ?? url), {
        method: "POST",
        // A redirect is never followed, so that a frame and its token reach the address they were sent to and no other.
        redirect: "error",
        headers: { "Content-Type": contentType, ...(bearer && { Authorization: `Bearer ${bearer}` }) },
        body: data as BodyInit, // a string, or bytes that the packager created
      });
      // A response that carries no frame is released, so that its HTTP connection is free for the next request.
      if (!answer.ok) await answer.body?.cancel();
      if ([401, 403, 404, 415].includes(answer.status)) throw new PortalError("denied", `the core responded with status ${answer.status}`);
      if (!answer.ok) throw new Error(`the core responded with status ${answer.status}`);
      const body = await bodyOf(answer, mediaTypeOf(contentType), core);
      if (body === undefined) throw new Error("the response is longer than a frame can be");
      return body.length > 0 ? (body as HttpData<Type>) : undefined;
    },
  });
};

export type HttpServerOptions<Type extends string = "application/json"> = {
  /** How long, in milliseconds, a request is held open when the core has nothing to send on it but an
   * acknowledgement. Default: 25000. */
  longPollTimeout?: number;
  /** How the core's packager packs a frame: the `Content-Type` that a request must have, and that a response has.
   * Default: `application/json`, for the `json` packager. With `application/json` or a `text/` type, the ether carries
   * strings; with any other type, such as `application/cbor` for the `cbor` packager, it carries `Uint8Array`s. */
  contentType?: Type;
};

export type HttpServerEther<Data = string> = ServerEther<Data> & {
  /** Responds to one request. A `POST` gets `200`, with the frame to respond with as its body, or with an empty body;
   * any other method gets `405`; a `POST` whose `Content-Type` is not the ether's gets `415`, with the ether's in
   * `Accept`; a `POST` whose body is longer than the core's `limits.frame` gets `413`; and when the application's code,
   * such as `allow`, throws while the core processes the frame, the response is `500`. `who` is the sender's identity,
   * as reported by the ether: any value, such as the account that the request's token identifies, or `undefined` when
   * the ether identifies nobody. */
  handle(payload: { request: Request; who?: unknown }): Promise<Response>;
};

/** The server side: the server ether of `@ceil-portals/ether`, which holds a request for at most `longPollTimeout`
 * milliseconds, with `handle` for a server that works with `Request` and `Response`. */
export const createHttpServerEther = <Type extends string = "application/json">(options: HttpServerOptions<Type> = {}): HttpServerEther<HttpData<Type>> => {
  const { longPollTimeout = 25000, contentType = "application/json" } = options;
  const ether = createServerEther<HttpData<Type>>({ longPollTimeout });
  const type = mediaTypeOf(contentType);
  let core: Core; // the one that attached last, whose limits apply to a body
  const attach: Ether["attach"] = (payload, attached) => {
    core = attached;
    ether.attach(payload, attached);
  };
  // Until the core attaches, a core that exposes nothing is used instead. Its packager is the one that the content type
  // names: a frame that another packager packed is not read.
  attach(undefined, createCore<unknown>({ ether, packager: type === "application/cbor" ? cbor : json }));
  return {
    ...ether,
    attach,
    handle: async ({ request, who }) => {
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      if (mediaTypeOf(request.headers.get("Content-Type") ?? "") !== type) return new Response(null, { status: 415, headers: { Accept: type } });
      try {
        const data = await bodyOf(request, type, core);
        if (data === undefined) return new Response(null, { status: 413 });
        const answer = await ether.exchange({ data: data as HttpData<Type>, who });
        return new Response((answer ?? "") as BodyInit, { status: 200, headers: { "Content-Type": contentType } });
      } catch {
        return new Response(null, { status: 500 });
      }
    },
  };
};
