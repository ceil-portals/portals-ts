// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The portals core: one program calls the named actions of another, in the frames of the portals paradigm, version 1.
//
// A portal is a flat list of named functions, its members, and nothing else. Each member takes one payload and the
// portal, `(payload, portal)`, and reaches every other member through the portal. The functions that the application
// calls (`expose`, `open`, `describe`, `close`) are members like the rest, so `createPortal` returns the scope itself.
//
// Three parts plug in, and each adds members:
//
//   a packager   `pack` and `unpack`: how a frame is represented as data. Default: `json`. `cbor` uses the bytes of
//                the portals library in C.
//   an ether     `etherAttach` and `etherSend`, `etherDetach` when it has something to release, and anything else its
//                medium needs: how frames travel over one medium.
//   `extend`     replaces or adds any member.

import type { Ether, Extend, Members, Packager, Portal, State } from "./types.ts";
import { json } from "./packagers/json.ts";
import * as members from "./members.ts";

export type * from "./types.ts";
export { PortalError } from "./helpers.ts";
export { json, jsonBytes } from "./packagers/json.ts";
export { cbor } from "./packagers/cbor.ts";

/** The functions of a part that plugs in, each under its own name. Anything else that the part holds is excluded. */
const functionsOf = <Part extends object>(part: Part): Part => Object.fromEntries(Object.entries(part).filter(([, value]) => typeof value === "function")) as Part;

/** Creates a portal over one ether. The ether carries what the packager returns: with no packager, `json` text. */
export function createPortal<Data>(options: { ether: Ether<Data>; packager: Packager<Data>; extend?: Extend }): Portal;
export function createPortal(options: { ether: Ether<string>; extend?: Extend }): Portal;
export function createPortal({ ether, packager = json, extend }: { ether: Ether; packager?: Packager; extend?: Extend }): Portal {
  // Everything that the portal remembers. The member `state` returns it. A portal that has only been created receives
  // nothing from the medium: its first `expose` or `open` attaches the ether.
  const state: State = { exposed: new Map(), connections: new Map(), attached: false };
  // The members are assembled in this order: the core's own and `state`, every function of the packager, every
  // function of the ether, then the members from `extend`. A later member replaces an earlier one with the same name.
  const base: Members = { ...members, state: () => state, ...functionsOf(packager), ...functionsOf(ether) };
  const all = { ...base, ...(typeof extend === "function" ? extend(base) : extend) } as { [name: string]: (payload: unknown, portal: Portal) => unknown };
  // The scope: a member reaches every other member through it, so a member set here is the one that all of them use.
  const portal = {} as Portal & { [name: string]: unknown };
  for (const name of Object.keys(all)) portal[name] = (payload: unknown) => all[name](payload, portal);
  return portal;
}
