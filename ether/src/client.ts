// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The asking side of a medium of requests and answers, such as HTTP: each frame leaves as one request, and what the
// far side answers arrives as a frame. The far side cannot ask, so a clock asks it for what it has.

import { PortalError, type Ether } from "@ceil-portals/core";

export type ClientOptions<Data = unknown> = {
  /** Carries one frame to the far side that `link` names, and gives its answer: a frame, or `undefined` for none. It
   * throws a `PortalError` when the far side will not have this side, and anything else when the frame is lost. */
  exchange(request: { data: Data; link: unknown }): Data | undefined | Promise<Data | undefined>;
  /** Every so many milliseconds, every connection asks once, but one that `hold` leaves alone. 1000 when left out. */
  again?: number;
  /** In milliseconds: for how long the clock leaves alone a connection whose entries are all confirmed while its newest
   * request waits for its answer. 0 when left out. */
  hold?: number;
};

/** An ether that can only ask. A frame is asked once: what is not confirmed, the core says again on the clock. */
export const createClientEther = <Data = unknown>(options: ClientOptions<Data>): Ether<Data> => {
  const { exchange, again = 1000, hold = 0 } = options;
  let clock: ReturnType<typeof setInterval> | undefined; // runs while the ether is attached, a new one at each attach
  const waiting = new Map<string, { left: number }>(); // by connection, as [mine, theirs]: its newest request, while that waits for its answer

  return {
    etherAttach: (_, portal) => {
      // Every connection says its frame, with something new in it or not, so that what the far side has comes back.
      // With `hold`, a connection whose entries are all confirmed says nothing while its newest request waits for its
      // answer, for `hold` milliseconds at most: the far side answers that request when it has more to say.
      // The clock keeps Node running until the portal closes.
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
      // With `hold`, this request is its connection's newest until a newer one leaves. The frame names the connection:
      // its `from` and `to` are the connection's `mine` and `theirs`.
      const frame = hold > 0 ? (portal.unpack(data) as { from?: unknown; to?: unknown } | undefined) : undefined;
      const key = JSON.stringify([frame?.from, frame?.to]);
      const request = { left: Date.now() };
      if (frame) waiting.set(key, request);
      try {
        const answer = await exchange({ data, link });
        // The answer goes to the portal in a turn of its own, so that what the program's own code throws there goes
        // up, and is not taken for an exchange that failed; and only while the clock that asked still runs.
        if (answer !== undefined)
          queueMicrotask(() => {
            if (clock === asked) portal.receive({ data: answer, link });
          });
      } catch (thrown) {
        // The far side will not have this side: each connection over this link is over, with that error. Anything
        // else thrown is a frame lost.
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
