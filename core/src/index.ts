// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The portals core: one program calls the named actions of another, in the frames of the portals paradigm, version 1.
//
// A core is a flat list of named functions, its members, and nothing else. Each member takes one payload and the
// core, `(payload, core)`, and reaches every other member through the core. A name may contain a dot, as in
// `ether.send`: the part before the dot says which part or which side the member belongs to, and the member is
// reached as `core["ether.send"]`. The functions that the application calls (`expose`, `open`, `describe`, `close`)
// are members like the rest, so `createCore` returns the scope itself.
//
// Three parts plug in, and each adds members:
//
//   a packager   `packager.pack` and `packager.unpack`: how a frame is represented as data. Default: `json`. `cbor`
//                uses the bytes of the portals library in C.
//   an ether     `ether.attach` and `ether.send`, `ether.detach` when it has something to release, and anything else
//                its medium needs, each as `ether.<name>`: how frames travel over one medium.
//   `extend`     replaces or adds any member.

import type { Ether, Extend, Limits, Members, Packager, Core, State } from "./types.ts";
import { LIMITS } from "./helpers.ts";
import { json } from "./packagers/json.ts";
import { members } from "./members.ts";

export type * from "./types.ts";
export { PortalError, UNREADABLE } from "./helpers.ts";
export { json, jsonBytes } from "./packagers/json.ts";
export { cbor } from "./packagers/cbor.ts";

/** The functions of a part that plugs in, each under the part's name, a dot and its own name, as in `ether.send`.
 * Anything else that the part holds is excluded. */
const functionsOf = <Name extends string, Part extends object>(name: Name, part: Part) => {
  const functions: { [name: string]: unknown } = {};
  for (const key in part) if (typeof part[key] === "function") functions[`${name}.${key}`] = part[key];
  return functions as { [Key in keyof Part as Key extends string ? `${Name}.${Key}` : never]: Part[Key] };
};

/** Creates a core over one ether. The ether carries what the packager returns: with no packager, `json` text. A limit
 * that is omitted has its default. Throws on a limit that is not a number, is too small or is too large. */
export function createCore<Data>(options: { ether: Ether<Data>; packager: Packager<Data>; extend?: Extend; limits?: Partial<Limits> }): Core;
export function createCore(options: { ether: Ether<string>; extend?: Extend; limits?: Partial<Limits> }): Core;
export function createCore({ ether, packager = json, extend, limits: custom }: { ether: Ether; packager?: Packager; extend?: Extend; limits?: Partial<Limits> }): Core {
  const limits: Limits = custom ? { ...LIMITS, ...custom } : LIMITS;
  if (custom)
    for (const name of Object.keys(LIMITS) as (keyof Limits)[]) {
      // A frame of 256 has room for the reply `failed`, which a call gets when its result does not fit (rule 17).
      const least = name === "frame" ? 256 : 1;
      // `cbor` reads and writes a payload recursively, and `JSON.stringify` may do so too. An entry is packed again each
      // time it is resent, and the stack that one level uses varies at run time, so the largest depth is far below what
      // the stack holds.
      const most = name === "depth" ? 512 : Infinity;
      if (typeof limits[name] !== "number" || !(limits[name] >= least && limits[name] <= most))
        throw new TypeError(`limits.${name} must be a number ${most === Infinity ? `of at least ${least}, or Infinity` : `from ${least} to ${most}`}`);
    }
  // Everything that the core remembers. The member `state` returns it. A core that has only been created receives
  // nothing from the medium: its first `expose` or `open` attaches the ether.
  const state: State = { exposed: new Map(), connections: new Map(), attached: false, limits };
  // The members are assembled in this order: the core's own and `state`, every function of the packager as
  // `packager.<name>`, every function of the ether as `ether.<name>`, then the members from `extend`. A later member
  // replaces an earlier one with the same name.
  const base: Members = { ...members, state: () => state, ...functionsOf("packager", packager), ...functionsOf("ether", ether) };
  // The scope: a member reaches every other member through it, so a member set here is the one that all of them use.
  // The spread creates it with all of its names in one step, and each member is then replaced by the function that
  // calls it with the scope. V8 reads an object that gets this many names one by one in a loop more slowly.
  const core = { ...base, ...(typeof extend === "function" ? extend(base) : extend) } as Core & { [name: string]: unknown };
  for (const name of Object.keys(core)) {
    // The member is read from the table once, here, and not on every call.
    const member = core[name] as (payload: unknown, core: Core) => unknown;
    core[name] = (payload: unknown) => member(payload, core);
  }
  return core;
}
