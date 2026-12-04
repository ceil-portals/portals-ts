// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// Every type of the portals core, in the words of the portals paradigm.

import type { PortalError } from "./helpers.ts";

// ───────────────────────────────── frames ────────────────────────────────────

/** How a call ends when it does not end in a value, and why a connection is over. */
export type ErrorCode = "denied" | "unknown" | "failed" | "gone" | "timeout";

/** An error in a frame. */
export type Failure = { code: ErrorCode; message?: string };

/** What an entry says: a call, or a reply with a value, with an error or with neither. */
export type Said = { call: string; payload?: unknown } | { reply: number; payload?: unknown } | { reply: number; error: Failure };

/** An entry: what it says, under its index. */
export type Entry = { index: number } & Said;

/** A connection frame, or the ended frame. */
export type Frame = { from: string; to: string; sync: number; queue: readonly Entry[] } | { from: string; to: string; error: Failure };

/** A frame that arrived, as an ether hands it over: the link it came on, who the medium vouches for, and whether other
 * ends share the medium. */
export type Arrival = { data: unknown; link?: unknown; who?: unknown; shared?: boolean };

// ───────────────────────────────── what a consumer writes ────────────────────

/** The host's side of a connection, as `open` gives it to the visitor. */
export type Side = {
  /** The id that was entered: the name the host's actions are exposed under. */
  id: string;
  /** Calls an action: a promise of what it came to. It rejects with a `PortalError`. */
  call<Value = any>(action: string, payload?: unknown, options?: { timeout?: number }): Promise<Value>;
  /** Leaves: the connection is over. */
  close(): void;
};

/** Who calls: the other side of the connection, as an action meets it. */
export type Caller = {
  /** The connection's id: the id the visitor made for it. It is the same on both sides. */
  connection: string;
  /** Who the ether vouches for. */
  who: unknown;
  /** Calls an action of theirs. */
  call: Side["call"];
  /** Ends the connection. */
  close: Side["close"];
};

/** An action says itself what its payload is. What it gives, or the promise of it, is what the call comes to. */
export type Action = (payload: any, caller: Caller) => unknown;

export type Actions = { readonly [name: string]: Action };

/** Actions that I expose under an id, which is their name: what `expose` takes, and what the state keeps. */
export type Exposed = {
  readonly id: string;
  readonly actions: Actions;
  readonly description?: string;
  /** The type of what is exposed, when it keeps an agreement that has a name. `@describe` then says it, and names no
   * actions. */
  readonly type?: string;
  /** May this caller use this action. Asked for every call, `@enter` and `@describe` too. Left out, nobody is let in. */
  readonly allow?: (caller: Caller, action: string) => boolean;
  /** A visitor's connection has opened. */
  readonly onOpen?: (caller: Caller) => void;
  /** A connection that had opened is over. */
  readonly onClose?: (caller: Caller, error: PortalError) => void;
};

/** What `open` takes besides the id: what I bring for the host to call back, and how long to wait to be let in. */
export type OpenOptions = {
  id: string;
  actions?: Actions;
  /** The connection had opened and is over. */
  onClose?: (error: PortalError) => void;
  /** Milliseconds to wait to be let in. Left out, the visitor waits for as long as it takes. */
  timeout?: number;
  /** Which link of the ether to enter over. */
  link?: unknown;
};

/** What `@describe` answers. */
export type Description = { id: string; description?: string; type?: string; actions: { [name: string]: object } };

// ───────────────────────────────── the state ─────────────────────────────────

/** A call of mine that waits for its reply: the promise's two ends, and the timer of its timeout. */
export type Waiting = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> };

/** Everything about one connection: one record, changed in place. */
export type Connection = {
  /** Its key in the state, my id in it, and theirs. */
  key: string;
  mine: string;
  theirs: string;
  /** I am the host: the side that exposes. */
  host: boolean;
  /** My first index: 1 for a visitor, a random one for a host (rules 3, 6). */
  first: number;
  /** My next index. */
  next: number;
  /** How far I have taken theirs. */
  sync: number;
  /** My entries that are not confirmed yet, oldest first. */
  queue: Entry[];
  /** A visitor: `@enter` was replied to. A host: a frame of the visitor passed rule 5. */
  opened: boolean;
  /** Its frame was asked for, and has not left yet. */
  sending: boolean;
  /** Where its frames go, and who began it. */
  link: unknown;
  who: unknown;
  /** My calls that wait for a reply, by index. A visitor's `@enter` is the call with the index 1. */
  waiting: Map<number, Waiting>;
  /** What the other side may call here: the exposed actions, or what a visitor brought. */
  actions: Actions;
  /** Their side, as my actions and my program meet it. */
  caller: Caller;
  onClose?: (error: PortalError) => void;
};

/** All that a portal remembers: what it exposes by id, its connections by key, and whether its ether is attached and
 * has not been detached since. A state that has no `attached` yet is not attached. */
export type State = { exposed: Map<string, Exposed>; connections: Map<string, Connection>; attached?: boolean };

// ───────────────────────────────── the scope ─────────────────────────────────

/** A portal: every member, as it is called through the scope. */
export type Portal = {
  // The consumer's verbs.
  expose(exposed: Exposed): void;
  unexpose(id: string): void;
  open(target: string | OpenOptions): Promise<Side>;
  describe(id: string): Promise<Description>;
  close(): void;

  // The packager.
  pack(frame: Frame): unknown;
  unpack(data: unknown): unknown;

  // The ether.
  etherAttach(): void;
  etherSend(payload: { data: unknown; link: unknown }): void;
  etherDetach(): void;

  // What a program may want to replace.
  random(): number;
  allow(payload: { id: string; caller: Caller; action: string }): boolean;
  soon(run: () => void): void;
  state(): State;

  // A frame that arrived, and what it sets off.
  receive(arrival: Arrival): void;
  begin(parts: Pick<Connection, "mine" | "theirs" | "host" | "link" | "who" | "actions" | "onClose">): Connection;
  take(payload: { connection: Connection; entry: Entry }): void;
  say(payload: { connection: Connection; entry: Said }): number | undefined;
  send(connection?: Connection): void;
  end(payload: { connection: Connection; error: Failure }): void;
  forget(payload: { connection: Connection; error: Failure }): void;
  call(payload: { connection: Connection; action: string; payload?: unknown; timeout?: number }): Promise<any>;
};

/** The members as they are written: each takes its payload, and the scope. */
export type Members<Scope = Portal> = {
  [Name in keyof Scope]: Scope[Name] extends (payload: infer Payload) => infer Result ? (payload: Payload, portal: Scope) => Result : never;
};

// ───────────────────────────────── the parts that plug in ────────────────────

/** A packager: what a frame is as data, and back. `Data` is what it gives and takes. */
export type Packager<Data = unknown> = {
  /** The data of a whole frame. */
  pack(frame: Frame, portal: Portal): Data;
  /** The frame back, as plain data: objects with keys of their own, lists, texts, numbers, `true`, `false`, `null`,
   * and bytes as a `Uint8Array`. `undefined` when the data is no such thing at all. What each part can be read as is
   * the core's to say. */
  unpack(data: Data, portal: Portal): unknown;
};

/** An ether: how frames leave and arrive over one medium. `Data` is what the medium carries. Every function of an
 * ether joins the portal under its own name, so an ether may bring more members than these. */
export type Ether<Data = unknown> = {
  /** Called at the portal's first `expose` or `open`, and at the first one after `close`. From then on every frame that
   * arrives goes to `portal.receive`. */
  etherAttach(payload: unknown, portal: Portal): void;
  /** Carries one frame out. It does not throw. */
  etherSend(payload: { data: Data; link: unknown }, portal: Portal): void;
  /** Called when the portal closes. */
  etherDetach?(payload: unknown, portal: Portal): void;
};

/** Members that take the place of the ones with their names, and new members under new names. */
export type Extension = Partial<Members> & { [name: string]: (payload: never, portal: never) => unknown };

/** What `extend` takes: an extension, or a function of the members so far that gives one. */
export type Extend = Extension | ((base: Members) => Extension);
