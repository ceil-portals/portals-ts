// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The answering side of a medium of requests and answers, such as HTTP: whatever takes the requests hands each one's
// frame to `exchange`, and answers with what it gives. This side cannot begin: a frame that answers no request is lost.

import type { Ether, Portal } from "@ceil-portals/core";

export type ServerOptions = {
  /** In milliseconds: for how long a request is held when the portal has nothing to say to it but where it stands.
   * 0 when left out: every request is answered one turn after its frame arrived. */
  hold?: number;
};

export type ServerEther<Data = unknown> = Ether<Data> & {
  /** Hands one request's frame to the portal, with who the request vouches for, and gives the frame to answer with:
   * the latest that the portal said on that request, or `undefined` for none. */
  exchange(request: { data: Data; who?: unknown }): Promise<Data | undefined>;
};

/** A request that is being answered: the frame to answer with, and how a held one is let go. */
type Asked<Data> = { data?: Data; answer?: () => void };

/** An ether that can only answer. With `hold`, it holds a request open while the portal has nothing to say to it but
 * where it stands. */
export const createServerEther = <Data = unknown>({ hold = 0 }: ServerOptions = {}): ServerEther<Data> => {
  let attached: Portal | undefined;
  const asked = new Map<unknown, Asked<Data>>(); // each request that waits for its answer, by its link

  // The links that requests wait on: a request waits while a connection answers on its link and has nothing to say
  // but where it stands. One pass over the connections, however many requests are held.
  const quiet = (): Set<unknown> => {
    const links = new Set<unknown>();
    for (const connection of attached?.state().connections.values() ?? []) if (connection.queue.length === 0) links.add(connection.link);
    return links;
  };

  return {
    etherAttach: (_, portal) => {
      attached = portal;
    },

    // A later frame on a request carries everything an earlier one did. A frame for no request that waits is lost.
    // Whether a held request is answered is read from the state once the turn is over: the ended frame leaves before
    // its connection is forgotten.
    etherSend: ({ data, link }) => {
      const request = asked.get(link);
      if (!request) return;
      request.data = data;
      queueMicrotask(() => {
        if (!quiet().has(link)) request.answer?.();
      });
    },

    // Every held request is answered at once, with what was said on it.
    etherDetach: () => {
      attached = undefined;
      for (const request of asked.values()) request.answer?.();
    },

    // A member of the portal too, called with one payload. Each request is a link of its own, there before `receive`:
    // `denied` and `gone` are said inside it. What `receive` throws goes up to whoever handed the frame in. The answer
    // is what was said on the link once everything that was due by then has run. While the portal has nothing to say
    // on it but where it stands, the request is held: for `hold` milliseconds at most, and only until the portal says
    // more on it, ends its connection, takes a newer request of that connection, or closes.
    exchange: async ({ data, who }) => {
      if (attached === undefined) return undefined;
      const link = {};
      const request: Asked<Data> = {};
      asked.set(link, request);
      try {
        try {
          attached.receive({ data, link, who });
        } finally {
          // A newer request of a connection takes the place of the one held for it, also when the program's own code
          // threw.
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
