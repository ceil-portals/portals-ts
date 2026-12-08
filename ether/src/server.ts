// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The server side of a request-response medium, such as HTTP: whatever receives the requests passes each one's frame
// to `exchange`, and responds with what it returns. This side cannot initiate: a frame with no request to respond to
// is lost.

import type { Ether, Portal } from "@ceil-portals/core";

export type ServerOptions = {
  /** How long, in milliseconds, a request is held open when the portal has nothing to send on it but an
   * acknowledgement. Default: 0, so the response to every request goes out one event-loop turn after its frame
   * arrived. */
  hold?: number;
};

export type ServerEther<Data = unknown> = Ether<Data> & {
  /** Passes one request's frame to the portal, with the sender's identity as reported by the ether (`undefined` when
   * the ether identifies nobody), and returns the frame to respond with: the latest one that the portal sent on that
   * request, or `undefined` for none. */
  exchange(request: { data: Data; who?: unknown }): Promise<Data | undefined>;
};

/** A request in progress: the frame to respond with, and the function that releases it while it is held. */
type Asked<Data> = { data?: Data; answer?: () => void };

/** An ether that can only respond. With `hold`, it holds a request open while the portal has nothing to send on it but
 * an acknowledgement. */
export const createServerEther = <Data = unknown>({ hold = 0 }: ServerOptions = {}): ServerEther<Data> => {
  let attached: Portal | undefined;
  const asked = new Map<unknown, Asked<Data>>(); // each request that waits for its response, by its link

  // The links on which requests wait: a request waits while a connection responds on its link and has nothing to send
  // but an acknowledgement. One pass over the connections, however many requests are held.
  const quiet = (): Set<unknown> => {
    const links = new Set<unknown>();
    for (const connection of attached?.state().connections.values() ?? []) if (connection.queue.length === 0) links.add(connection.link);
    return links;
  };

  return {
    etherAttach: (_, portal) => {
      attached = portal;
    },

    // A later frame on a request carries everything an earlier one did. A frame with no waiting request is lost.
    // Whether to release a held request is read from the state in a microtask, after the current code has run: the
    // ended frame is sent before its connection is forgotten.
    etherSend: ({ data, link }) => {
      const request = asked.get(link);
      if (!request) return;
      request.data = data;
      queueMicrotask(() => {
        if (!quiet().has(link)) request.answer?.();
      });
    },

    // Every held request is released immediately, with what was sent on it.
    etherDetach: () => {
      attached = undefined;
      for (const request of asked.values()) request.answer?.();
    },

    // Also a member of the portal, called with one payload. Each request is its own link, created before `receive`,
    // so `denied` and `gone` are sent on it. What `receive` throws propagates to the caller that passed the frame in.
    // The response is what was sent on the link once everything that was due by then has run. While the portal has
    // nothing to send on it but an acknowledgement, the request is held: for at most `hold` milliseconds, and only
    // until the portal sends more on it, ends its connection, receives a newer request for that connection, or closes.
    exchange: async ({ data, who }) => {
      if (attached === undefined) return undefined;
      const link = {};
      const request: Asked<Data> = {};
      asked.set(link, request);
      try {
        try {
          attached.receive({ data, link, who });
        } finally {
          // A newer request for a connection replaces the one held for it, also when the application's code threw.
          const still = quiet();
          for (const [held, other] of asked) if (!still.has(held)) other.answer?.();
        }
        await new Promise((done) => setTimeout(done, 0));
        if (hold > 0 && quiet().has(link))
          await new Promise<void>((done) => {
            const timer = setTimeout(done, hold);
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
};
