// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// All the types of the portals core, in the terminology of the portals paradigm.

import type { PortalError } from "./helpers.ts";

// ───────────────────────────────── frames ────────────────────────────────────

/** How a call ends when it does not produce a value, and why a connection ended. */
export type ErrorCode = "denied" | "unknown" | "failed" | "gone" | "timeout";

/** An error in a frame. */
export type Failure = { code: ErrorCode; message?: string };

/** The content of an entry: a call, or a reply with a value, with an error or with neither. */
export type Said = { call: string; payload?: unknown } | { reply: number; payload?: unknown } | { reply: number; error: Failure };

/** An entry: its content, under its index. */
export type Entry = { index: number } & Said;

/** A connection frame, or the ended frame. */
export type Frame = { from: string; to: string; sync: number; queue: readonly Entry[] } | { from: string; to: string; error: Failure };

/** A frame that arrived, as an ether passes it on: the link it came on, the sender's identity as reported by the ether
 * (`undefined` when the ether identifies nobody), and whether other ends share the medium. */
export type Arrival = { data: unknown; link?: unknown; who?: unknown; shared?: boolean };

// ───────────────────────────────── what the application writes ───────────────

/** The host's side of a connection, as `open` returns it to the visitor. */
export type Side = {
  /** The id that was entered: the name the host's actions are exposed under. */
  id: string;
  /** Calls an action. Returns a promise that resolves to its result, or rejects with a `PortalError`. */
  call<Value = any>(action: string, payload?: unknown, options?: { timeout?: number }): Promise<Value>;
  /** Leaves, which ends the connection. */
  close(): void;
};

/** The caller: the other side of the connection, as an action sees it. */
export type Caller = {
  /** The connection's id, which the visitor created for it. It is the same on both sides. */
  connection: string;
  /** The sender's identity, as reported by the ether, or `undefined` when the ether identifies nobody. The caller that
   * a visitor's actions see always has `undefined`. */
  who: unknown;
  /** Calls an action of the other side. */
  call: Side["call"];
  /** Ends the connection. */
  close: Side["close"];
};

/** An action declares its own payload type. What it returns, or what its promise resolves to, is the call's result. */
export type Action = (payload: any, caller: Caller) => unknown;

export type Actions = { readonly [name: string]: Action };

/** Actions that this side exposes under an id, which is their name: what `expose` takes, and what the state stores. */
export type Exposed = {
  readonly id: string;
  readonly actions: Actions;
  readonly description?: string;
  /** The name of a type that the exposed actions implement, such as `env`. `@describe` then reports the type, and lists
   * no actions. */
  readonly type?: string;
  /** Returns whether this caller may use this action. Called for every call, including `@enter` and `@describe`. If
   * omitted, no visitor is accepted. */
  readonly allow?: (caller: Caller, action: string) => boolean;
  /** Called when a visitor's connection opens. */
  readonly onOpen?: (caller: Caller) => void;
  /** Called when a connection that had opened ends. */
  readonly onClose?: (caller: Caller, error: PortalError) => void;
};

/** What `open` takes in addition to the id: the actions that this side provides for the host to call back, and how
 * long to wait to be accepted. */
export type OpenOptions = {
  id: string;
  actions?: Actions;
  /** Called when the connection ends after it had opened. */
  onClose?: (error: PortalError) => void;
  /** Milliseconds to wait to be accepted. If omitted, the visitor waits indefinitely. */
  timeout?: number;
  /** The link of the ether to enter over. */
  link?: unknown;
};

/** What `@describe` returns. */
export type Description = { id: string; description?: string; type?: string; actions: { [name: string]: object } };

// ───────────────────────────────── the state ─────────────────────────────────

/** A call of this side that waits for its reply: the promise's resolve and reject functions, and its timeout timer. */
export type Waiting = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> };

/** Everything about one connection: one record, changed in place. */
export type Connection = {
  /** Its key in the state, this side's id in it, and the other side's id. */
  key: string;
  mine: string;
  theirs: string;
  /** True if this side is the host, the side that exposes. */
  host: boolean;
  /** This side's first index: 1 for a visitor, a random one for a host (rules 3, 6). */
  first: number;
  /** This side's next index. */
  next: number;
  /** The index of the last entry of the other side that this side accepted. */
  sync: number;
  /** This side's unacknowledged entries, oldest first. */
  queue: Entry[];
  /** For a visitor, true once `@enter` was replied to. For a host, true once a frame of the visitor passed rule 5. */
  opened: boolean;
  /** True when its frame was requested and has not left yet. */
  sending: boolean;
  /** Where its frames go, and who began it. */
  link: unknown;
  who: unknown;
  /** This side's calls that wait for a reply, by index. A visitor's `@enter` is the call with the index 1. */
  waiting: Map<number, Waiting>;
  /** What the other side may call here: the exposed actions, or the actions that a visitor provided. */
  actions: Actions;
  /** The other side, as this side's actions and the application see it. */
  caller: Caller;
  onClose?: (error: PortalError) => void;
};

/** Everything that a portal remembers: what it exposes by id, its connections by key, and whether its ether is
 * attached and has not been detached since. A state without `attached` counts as not attached. */
export type State = { exposed: Map<string, Exposed>; connections: Map<string, Connection>; attached?: boolean };

// ───────────────────────────────── the scope ─────────────────────────────────

/** A portal: every member, as it is called through the scope. */
export type Portal = {
  // The functions that the application calls.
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

  // Members that the application may want to replace.
  random(): number;
  allow(payload: { id: string; caller: Caller; action: string }): boolean;
  soon(run: () => void): void;
  state(): State;

  // A frame that arrived, and what it triggers.
  receive(arrival: Arrival): void;
  begin(parts: Pick<Connection, "mine" | "theirs" | "host" | "link" | "who" | "actions" | "onClose">): Connection;
  take(payload: { connection: Connection; entry: Entry }): void;
  say(payload: { connection: Connection; entry: Said }): number | undefined;
  send(connection?: Connection): void;
  end(payload: { connection: Connection; error: Failure }): void;
  forget(payload: { connection: Connection; error: Failure }): void;
  call(payload: { connection: Connection; action: string; payload?: unknown; timeout?: number }): Promise<any>;
};

/** The members as they are written: each takes its payload and the scope. */
export type Members<Scope = Portal> = {
  [Name in keyof Scope]: Scope[Name] extends (payload: infer Payload) => infer Result ? (payload: Payload, portal: Scope) => Result : never;
};

// ───────────────────────────────── the parts that plug in ────────────────────

/** A packager: how a frame is represented as data, in both directions. `Data` is what it returns and takes. */
export type Packager<Data = unknown> = {
  /** Returns the data of an entire frame. */
  pack(frame: Frame, portal: Portal): Data;
  /** Returns the frame as plain data: objects with their own keys, arrays, strings, numbers, `true`, `false`, `null`,
   * and bytes as a `Uint8Array`. Returns `undefined` if the data cannot be read at all. How each part is read is
   * up to the core. */
  unpack(data: Data, portal: Portal): unknown;
};

/** An ether: how frames leave and arrive over one medium. `Data` is what the medium carries. Every function of an
 * ether joins the portal under its own name, so an ether may add more members than these. */
export type Ether<Data = unknown> = {
  /** Called at the portal's first `expose` or `open`, and at the first one after `close`. From then on, every frame
   * that arrives goes to `portal.receive`. */
  etherAttach(payload: unknown, portal: Portal): void;
  /** Sends one frame. It must not throw. */
  etherSend(payload: { data: Data; link: unknown }, portal: Portal): void;
  /** Called when the portal closes. */
  etherDetach?(payload: unknown, portal: Portal): void;
};

/** Members that replace the ones with the same names, and new members under new names. */
export type Extension = Partial<Members> & { [name: string]: (payload: never, portal: never) => unknown };

/** What `extend` takes: an extension, or a function that takes the members so far and returns one. */
export type Extend = Extension | ((base: Members) => Extension);
