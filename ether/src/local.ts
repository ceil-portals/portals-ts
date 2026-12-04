// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// A local ether: ends in one process, for checks, examples and trying things out. The medium is a function call, and
// its data is whatever the packager gives, handed over as it is.

import type { Arrival, Ether } from "@ceil-portals/core";

export type LocalOptions = {
  /** Who the frames of this end are said to come from. */
  who?: unknown;
};

export type LocalEther = Ether & {
  /** Another end, joined to this one by a link of its own. */
  peer(options?: LocalOptions): LocalEther;
  /** Every frame that any end handed to the medium, in order. */
  readonly sent: unknown[];
};

/** The first end of a new medium. Its `peer` makes the others. A link is named by the end on its other side: that is
 * the `link` a frame arrives with, and the `link` to give `open` at an end that has several. With no link, a frame
 * goes to the end's first peer. */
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

      // A frame arrives after the current turn, never inside `etherSend`.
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
