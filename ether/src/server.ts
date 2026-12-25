// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The server side of a request-response medium, such as HTTP: whatever receives the requests passes each one's frame
// to `exchange`, and responds with what it returns. This side cannot initiate: a frame with no request to respond to
// is lost.

import { createCore, json, type Core, type Ether } from "@ceil-portals/core";

export type ServerOptions = {
  /** How long, in milliseconds, a request is held open when the core has nothing to send on it but an
   * acknowledgement. Default: 0, so the response to every request goes out one event-loop turn after its frame
   * arrived. */
  longPollTimeout?: number;
};

export type ServerEther<Data = unknown> = Ether<Data> & {
  /** Passes one request's frame to the core, with the sender's identity as reported by the ether (`undefined` when
   * the ether identifies nobody), and returns the frame to respond with: the latest one that the core sent on that
   * request, or `undefined` for none. A connection frame that arrives after the core has closed gets the ended frame
   * with `gone`, and so does one that arrives before the core's first `expose`, if it is JSON text. */
  exchange(request: { data: Data; who?: unknown }): Promise<Data | undefined>;
};

/** A request in progress: the frame to respond with, and the function that releases it while it is held. */
type Asked<Data> = { data?: Data; answer?: () => void };

/** An ether that can only respond. With `longPollTimeout`, it holds a request open while the core has nothing to send
 * on it but an acknowledgement. */
export const createServerEther = <Data = unknown>({ longPollTimeout = 0 }: ServerOptions = {}): ServerEther<Data> => {
  // The core that every frame is passed to. While none is attached, a core that exposes nothing is used instead: it
  // responds to every connection frame with the ended frame and `gone` (rule 11).
  let core: Core;
  const asked = new Map<unknown, Asked<Data>>(); // each request that waits for its response, by its link

  // The links on which requests wait: a request waits while a connection responds on its link and has nothing to send
  // but an acknowledgement. One pass over the connections, however many requests are held.
  const quiet = (): Set<unknown> => {
    const links = new Set<unknown>();
    for (const connection of core.state().connections.values()) if (connection.queue.length === 0) links.add(connection.link);
    return links;
  };

  const ether: ServerEther<Data> = {
    attach: (_, attached) => {
      core = attached;
    },

    // A later frame on a request carries everything an earlier one did. A frame with no waiting request is lost.
    // Whether to release a held request is read from the state in a microtask, after the current code has run: the
    // ended frame is sent before its connection is forgotten.
    send: ({ data, link }) => {
      const request = asked.get(link);
      if (!request) return;
      request.data = data;
      queueMicrotask(() => {
        if (!quiet().has(link)) request.answer?.();
      });
    },

    // The core that replaces the closed one has the same packager and limits. Every held request is released
    // immediately, with what was sent on it.
    detach: (_, closed) => {
      core = createCore<unknown>({ ether, packager: { pack: closed["packager.pack"], unpack: closed["packager.unpack"] }, limits: closed.state().limits });
      for (const request of asked.values()) request.answer?.();
    },

    // Also a member of the core, as `ether.exchange`, called with one payload. Each request is its own link, created
    // before `local.receive`, so `denied` and `gone` are sent on it. What `local.receive` throws propagates to the
    // caller that passed the frame in. The response is what was sent on the link once everything that was due by then
    // has run. While the core has nothing to send on it but an acknowledgement, the request is held: for at most
    // `longPollTimeout` milliseconds, and only until the core sends more on it, ends its connection, receives a newer
    // request for that connection, or closes.
    exchange: async ({ data, who }) => {
      const link = {};
      const request: Asked<Data> = {};
      asked.set(link, request);
      try {
        try {
          core["local.receive"]({ data, link, who, onlyResponds: true });
        } finally {
          // A newer request for a connection replaces the one held for it, also when the application's code threw.
          const still = quiet();
          for (const [held, other] of asked) if (!still.has(held)) other.answer?.();
        }
        await new Promise((done) => setTimeout(done, 0));
        if (longPollTimeout > 0 && quiet().has(link))
          await new Promise<void>((done) => {
            const timer = setTimeout(done, longPollTimeout);
            request.answer = () => {
              clearTimeout(timer);
              done();
            };
          });
        return request.data;
      } finally {
        asked.delete(link);
      }
    },
  };

  // The packager of the core that will attach is not known here, so this one has the default packager.
  core = createCore<unknown>({ ether, packager: json });
  return ether;
};
