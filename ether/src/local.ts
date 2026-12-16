// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// A local ether: ends within one process, for tests, examples and experiments. The medium is a function call, and its
// data is whatever the packager produces, passed along unchanged.

import type { Arrival, Ether } from "@ceil-portals/core";

export type LocalOptions = {
  /** The sender's identity, as reported by the ether for the frames from this end: any value, or `undefined` when the
   * ether identifies nobody. */
  who?: unknown;
};

export type LocalEther = Ether & {
  /** Another end, connected to this one by its own link. */
  peer(options?: LocalOptions): LocalEther;
  /** Every frame that any end passed to the medium, in order. */
  readonly sent: unknown[];
};

/** The first end of a new medium. Its `peer` creates the others. A link is identified by the end at its other side:
 * that is the `link` a frame arrives with, and the `link` to pass to `open` at an end that has several. With no link,
 * a frame goes to the end's first peer. */
export const createLocalEther = (options: LocalOptions = {}): LocalEther => {
  const sent: unknown[] = [];
  const attached = new Map<LocalEther, (arrival: Arrival) => void>();

  const end = ({ who }: LocalOptions, first?: LocalEther): LocalEther => {
    const peers: LocalEther[] = first ? [first] : [];
    const ether: LocalEther = {
      sent,

      peer: (other = {}) => {
        const made = end(other, ether);
        peers.push(made);
        return made;
      },

      etherAttach: (_, portal) => void attached.set(ether, portal.receive),

      // A frame arrives in a microtask, never inside `etherSend`.
      etherSend: ({ data, link }) => {
        sent.push(data);
        const to = peers.find((peer) => peer === link) ?? peers[0];
        queueMicrotask(() => attached.get(to)?.({ data, link: ether, who }));
      },

      etherDetach: () => void attached.delete(ether),
    };
    return ether;
  };

  return end(options);
};
