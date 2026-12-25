// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The client side of a request-response medium, such as HTTP: each frame is sent as one request, and the other side's
// response arrives as a frame. The other side cannot initiate, so a polling timer asks it for what it has.

import { PortalError, type Core, type Ether } from "@ceil-portals/core";

export type ClientOptions<Data = unknown> = {
  /** Sends one frame to the other side that `link` refers to, and returns the response: a frame, or `undefined` for
   * none. It throws a `PortalError` when the other side rejects this side, and any other error when the frame is
   * lost. `core` is the core that sends the frame. */
  exchange(request: { data: Data; link: unknown }, core: Core): Data | undefined | Promise<Data | undefined>;
  /** How often, in milliseconds, each connection sends a request, unless its newest one still waits for a response.
   * Default: 1000. */
  pollInterval?: number;
  /** How long, in milliseconds, the polling timer waits for the response to a connection's newest request before it
   * sends another one for that connection. Default: 30000. With 0, it waits only for a request that carries
   * unacknowledged entries, until that request has ended. */
  responseTimeout?: number;
};

/** An ether that can only send requests. Each frame is sent once. The polling timer resends what is unacknowledged, and
 * the ended frame of a connection while its request fails. */
export const createClientEther = <Data = unknown>(options: ClientOptions<Data>): Ether<Data> => {
  const { exchange, pollInterval = 1000, responseTimeout = 30000 } = options;
  let clock: ReturnType<typeof setInterval> | undefined; // runs while the ether is attached; a new timer at each attach
  const waiting = new Map<string, { left: number }>(); // by connection, as [ownId, otherId]: its newest request, while that waits for a response
  const leaving = new Map<string, { data: Data; link: unknown }>(); // by connection: its ended frame, until that has a response

  return {
    attach: (_, core) => {
      // Every connection sends its frame, with new entries or not, so that whatever the other side has comes back. A
      // connection sends nothing while its newest request waits for a response, for at most `responseTimeout`
      // milliseconds: the other side may hold that request until it has more to send, and entries that are still in
      // transit would be sent twice. The timer keeps Node running until the core closes.
      clock = setInterval(() => {
        for (const connection of core.state().connections.values()) {
          const request = waiting.get(JSON.stringify([connection.ownId, connection.otherId]));
          // With a `responseTimeout` of 0, unacknowledged entries still wait until the request that carries them has
          // ended.
          const most = connection.queue.length > 0 ? responseTimeout || Infinity : responseTimeout;
          if (request === undefined || Date.now() - request.left >= most) core["remote.send"](connection);
        }
        for (const [key, frame] of leaving) if (!waiting.has(key)) core["ether.send"](frame);
      }, pollInterval);
    },

    send: async ({ data, link }, core) => {
      const asked = clock;
      if (asked === undefined) return;
      // This request is its connection's newest until a newer one is sent. The frame identifies the connection: its
      // `from` and `to` are the connection's `ownId` and `otherId`.
      const frame = core["packager.unpack"](data) as { from?: unknown; to?: unknown; error?: unknown } | undefined;
      const key = JSON.stringify([frame?.from, frame?.to]);
      const request = { left: Date.now() };
      waiting.set(key, request);
      // The core sends the ended frame once, while the state still holds the connection, so the ether keeps the frame
      // until it has a response. The ended frame of a visitor that was never accepted is not kept: the other side may
      // forget such a connection at any time, and while the other side does not respond, every attempt to enter would
      // add one more request per interval.
      const ended = frame?.error !== undefined;
      if (ended && [...core.state().connections.values()].some((one) => one.opened && one.ownId === frame.from && one.otherId === frame.to)) leaving.set(key, { data, link });
      try {
        const answer = await exchange({ data, link }, core);
        if (ended) leaving.delete(key);
        // The response goes to the core in a separate microtask, so that an error thrown by the application's code
        // there propagates and is not mistaken for a failed exchange; and only while the timer that sent the request
        // still runs.
        if (answer !== undefined)
          queueMicrotask(() => {
            if (clock === asked) core["local.receive"]({ data: answer, link });
          });
      } catch (thrown) {
        // The other side rejects this side: each connection over this link ends, with that error, and no ended frame is
        // sent over it again. Any other error means that the frame was lost.
        if (thrown instanceof PortalError && clock === asked) {
          for (const [left, one] of leaving) if (one.link === link) leaving.delete(left);
          for (const connection of core.state().connections.values()) if (connection.link === link) core.forget({ connection, error: thrown });
        }
      } finally {
        if (waiting.get(key) === request) waiting.delete(key);
      }
    },

    detach: () => {
      clearInterval(clock);
      clock = undefined;
      waiting.clear();
      leaving.clear();
    },
  };
};
