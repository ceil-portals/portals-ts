// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The client side of a request-response medium, such as HTTP: each frame is sent as one request, and the other side's
// response arrives as a frame. The other side cannot initiate, so a polling timer asks it for what it has.

import { PortalError, type Ether } from "@ceil-portals/core";

export type ClientOptions<Data = unknown> = {
  /** Sends one frame to the other side that `link` refers to, and returns the response: a frame, or `undefined` for
   * none. It throws a `PortalError` when the other side rejects this side, and any other error when the frame is
   * lost. */
  exchange(request: { data: Data; link: unknown }): Data | undefined | Promise<Data | undefined>;
  /** The polling interval, in milliseconds: each connection sends one request per interval, unless `hold` keeps it
   * idle. Default: 1000. */
  again?: number;
  /** How long, in milliseconds, the polling timer skips a connection whose entries are all acknowledged while its
   * newest request waits for a response. Default: 0. */
  hold?: number;
};

/** An ether that can only send requests. Each frame is sent once, and the core resends what is unacknowledged on the
 * polling timer. */
export const createClientEther = <Data = unknown>(options: ClientOptions<Data>): Ether<Data> => {
  const { exchange, again = 1000, hold = 0 } = options;
  let clock: ReturnType<typeof setInterval> | undefined; // runs while the ether is attached; a new timer at each attach
  const waiting = new Map<string, { left: number }>(); // by connection, as [mine, theirs]: its newest request, while that waits for a response

  return {
    etherAttach: (_, portal) => {
      // Every connection sends its frame, with new entries or not, so that whatever the other side has comes back.
      // With `hold`, a connection whose entries are all acknowledged sends nothing while its newest request waits for
      // a response, for at most `hold` milliseconds: the other side responds to that request when it has more to send.
      // The timer keeps Node running until the portal closes.
      clock = setInterval(() => {
        for (const connection of portal.state().connections.values()) {
          const request = waiting.get(JSON.stringify([connection.mine, connection.theirs]));
          if (connection.queue.length > 0 || request === undefined || Date.now() - request.left >= hold) portal.send(connection);
        }
      }, again);
    },

    etherSend: async ({ data, link }, portal) => {
      const asked = clock;
      if (asked === undefined) return;
      // With `hold`, this request is its connection's newest until a newer one is sent. The frame identifies the
      // connection: its `from` and `to` are the connection's `mine` and `theirs`.
      const frame = hold > 0 ? (portal.unpack(data) as { from?: unknown; to?: unknown } | undefined) : undefined;
      const key = JSON.stringify([frame?.from, frame?.to]);
      const request = { left: Date.now() };
      if (frame) waiting.set(key, request);
      try {
        const answer = await exchange({ data, link });
        // The response goes to the portal in a separate microtask, so that an error thrown by the application's code
        // there propagates and is not mistaken for a failed exchange; and only while the timer that sent the request
        // still runs.
        if (answer !== undefined)
          queueMicrotask(() => {
            if (clock === asked) portal.receive({ data: answer, link });
          });
      } catch (thrown) {
        // The other side rejects this side: each connection over this link ends, with that error. Any other error
        // means that the frame was lost.
        if (thrown instanceof PortalError && clock === asked)
          for (const connection of portal.state().connections.values()) if (connection.link === link) portal.forget({ connection, error: thrown });
      } finally {
        if (waiting.get(key) === request) waiting.delete(key);
      }
    },

    etherDetach: () => {
      clearInterval(clock);
      clock = undefined;
      waiting.clear();
    },
  };
};
