// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// All the types of the portals core, in the terminology of the portals paradigm.

import type { LENGTH, PortalError } from "./helpers.ts";

// ───────────────────────────────── frames ────────────────────────────────────

/** How a call ends when it does not produce a value, and why a connection ended. */
export type ErrorCode = "denied" | "unknown" | "failed" | "gone" | "timeout";

/** An error in a frame. */
export type Failure = { code: ErrorCode; message?: string };

/** The content of an entry that calls an action. */
export type Call = { call: string; payload?: unknown };

/** The content of an entry that replies to a call: with a value, with an error or with neither. */
export type Reply = { reply: number; payload?: unknown } | { reply: number; error: Failure };

/** The content of an entry: a call or a reply. */
export type EntryContent = Call | Reply;

/** An entry: its content, under its index. */
export type Entry = { index: number } & EntryContent;

/** A connection frame, or the ended frame. */
export type Frame = { from: string; to: string; sync: number; queue: readonly Entry[] } | { from: string; to: string; error: Failure };

/** A frame that arrived, as an ether passes it on: the link it came on, the sender's identity as reported by the ether
 * (`undefined` when the ether identifies nobody), whether other ends share the medium, and whether this side can send
 * over the link only in response to a frame, as a server can over HTTP. */
export type Arrival = { data: unknown; link?: unknown; who?: unknown; shared?: boolean; onlyResponds?: boolean };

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
  /** The sender's identity, as reported by the ether, or `undefined` when the ether identifies nobody. A visitor's
   * actions see the sender of the frame that accepted the visitor. */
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
  /** The name of a type that the exposed actions implement, such as `space`. `@describe` then reports the type, and lists
   * no actions. */
  readonly type?: string;
  /** Returns whether this caller may use this action. Called for every call, including `@enter` and `@describe`. It
   * must return `true` synchronously to allow: any other value denies, also a promise. If it throws for `@enter`, the
   * visitor is denied. If omitted, no visitor is accepted. */
  readonly allow?: (caller: Caller, action: string) => boolean;
  /** Called when a visitor's connection opens. */
  readonly onOpen?: (caller: Caller) => void;
  /** Called when a connection that had opened ends. */
  readonly onClose?: (caller: Caller, error: PortalError) => void;
};

/** What `open` takes in addition to the id: the actions that this side provides for the host to call back, how they
 * are described, and how long to wait to be accepted. */
export type OpenOptions = {
  id: string;
  actions?: Actions;
  /** What `@describe` returns when the host calls it on this side: a description, and the name of a type that the
   * actions implement, such as `space`. With a type, the description lists no actions. */
  description?: string;
  type?: string;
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
export type PendingCall = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> };

/** Everything about one connection: one record, changed in place. */
export type Connection = {
  /** Its key in the state, this side's id in it, and the other side's id. */
  key: string;
  ownId: string;
  otherId: string;
  /** True if this side is the host, the side that exposes. */
  host: boolean;
  /** This side's first index: 1 for a visitor, a random one for a host (rules 3, 6). */
  first: number;
  /** This side's next index. */
  next: number;
  /** The index of the last entry of the other side that this side accepted. */
  sync: number;
  /** This side's unacknowledged entries, oldest first. An entry that `remote.enqueue` queued has the length of a frame
   * that carries it alone. */
  queue: (Entry & { [LENGTH]?: number })[];
  /** For a visitor, true once `@enter` was replied to. For a host, true once a frame of the visitor passed rule 5. */
  opened: boolean;
  /** True once this side sends the ended frame. From then on, it drops every frame of the connection. */
  ending: boolean;
  /** True when its frame was requested and has not left yet. */
  sending: boolean;
  /** True when its last frame did not carry every entry that was unacknowledged at that time. */
  partial: boolean;
  /** For a host, when the visitor's latest frame arrived, as `Date.now()` returns it. */
  lastSeen: number;
  /** How many calls of the other side this side has accepted and has not queued a reply to yet. */
  running: number;
  /** Where its frames go. */
  link: unknown;
  /** The only sender whose frames this side accepts, as reported by the ether: for a host, the one that began the
   * connection, and for a visitor, once it has opened, the one that sent the reply to `@enter` (rule 19). */
  who: unknown;
  /** This side's calls that wait for a reply, by index. A visitor's `@enter` is the call with the index 1. */
  pendingCalls: Map<number, PendingCall>;
  /** What the other side may call here: the exposed actions, or the actions that a visitor provided. */
  actions: Actions;
  /** For a visitor, the description and the type that it provided with its actions. A host's are in what it exposed. */
  description?: string;
  type?: string;
  /** The other side, as this side's actions and the application see it. */
  caller: Caller;
  onClose?: (error: PortalError) => void;
};

/** Everything that a core remembers: what it exposes by id, its connections by key, whether its ether is attached and
 * has not been detached since, and its limits. A state without `attached` counts as not attached, and a state without
 * `limits` has the default ones. */
export type State = { exposed: Map<string, Exposed>; connections: Map<string, Connection>; attached?: boolean; limits?: Limits };

/** The limits of a core. `Infinity` switches a limit off, except `depth`, which has a maximum. */
export type Limits = {
  /** The largest number of visitors at the same time, and the largest number of visits. */
  readonly connections: number;
  /** Per connection, the number of unacknowledged entries, or of calls that wait for a reply, at which this side makes
   * no further call. For a host, also the number of unacknowledged entries at which it accepts no call, and the largest
   * number of calls that it runs at the same time. */
  readonly entries: number;
  /** The largest frame: a string in characters, a `Uint8Array` in bytes. Other data is not measured. */
  readonly frame: number;
  /** The largest number of arrays and maps that a payload can have inside each other, from 1 to 512. The packagers
   * `json`, `jsonBytes` and `cbor` apply it. A custom packager is not bound by it. */
  readonly depth: number;
  /** The time without a frame, in milliseconds, after which a host may end a visitor's connection to accept another visitor. */
  readonly quiet: number;
};

// ───────────────────────────────── the scope ─────────────────────────────────

/** A core: every member, as it is called through the scope. A name with a dot is one member, reached as
 * `core["ether.send"]`. The part before the dot says which part or which side the member belongs to: `packager` and
 * `ether` are the two parts that plug in, `local` is what arrives for this side, and `remote` is what this side sends
 * to the other side. */
export type Core = {
  // The functions that the application calls.
  expose(exposed: Exposed): void;
  unexpose(id: string): void;
  open(target: string | OpenOptions): Promise<Side>;
  describe(id: string): Promise<Description>;
  close(): void;

  // The packager.
  "packager.pack"(frame: Frame): unknown;
  "packager.unpack"(data: unknown): unknown;

  // The ether.
  "ether.attach"(): void;
  "ether.send"(payload: { data: unknown; link: unknown }): void;
  "ether.detach"(): void;

  // Members that the application may want to replace.
  random(): number;
  allow(payload: { id: string; caller: Caller; action: string }): boolean;
  schedule(run: () => void): void;
  state(): State;

  // A connection begins and ends.
  begin(parts: Pick<Connection, "ownId" | "otherId" | "host" | "link" | "who" | "actions" | "description" | "type" | "onClose">): Connection;
  end(payload: { connection: Connection; error: Failure }): void;
  forget(payload: { connection: Connection; error: Failure }): void;

  // What arrives for this side: a frame, and each entry in it, which is a call or a reply to a call of this side.
  "local.receive"(arrival: Arrival): void;
  "local.dispatch"(payload: { connection: Connection; entry: Entry }): void;
  "local.call"(payload: { connection: Connection; entry: { index: number } & Call }): void;
  "local.reply"(payload: { connection: Connection; entry: { index: number } & Reply }): void;

  // What this side sends to the other side: a call, the reply to a call from the other side, the entry that carries
  // either, and the frame that carries the entries.
  "remote.enqueue"(payload: { connection: Connection; entry: EntryContent }): number | undefined;
  "remote.send"(connection?: Connection): void;
  "remote.call"(payload: { connection: Connection; action: string; payload?: unknown; timeout?: number }): Promise<any>;
  "remote.reply"(payload: { connection: Connection; entry: Reply }): void;
};

/** The members as they are written: each takes its payload and the scope. */
export type Members<Scope = Core> = {
  [Name in keyof Scope]: Scope[Name] extends (payload: infer Payload) => infer Result ? (payload: Payload, core: Scope) => Result : never;
};

// ───────────────────────────────── the parts that plug in ────────────────────

/** A packager: how a frame is represented as data, in both directions. `Data` is what it returns and takes. */
export type Packager<Data = unknown> = {
  /** Returns the data of an entire frame. */
  pack(frame: Frame, core: Core): Data;
  /** Returns the frame as plain data: objects with their own keys, arrays, strings, numbers, `true`, `false`, `null`,
   * and bytes as a `Uint8Array`. A payload that cannot be read is `UNREADABLE`. A frame of another version is an object
   * with its two ids and the key `v`, which can have any value except `undefined` (rule 20). Returns `undefined` if the
   * data cannot be read at all. How each part is read is up to the core. */
  unpack(data: Data, core: Core): unknown;
};

/** An ether: how frames leave and arrive over one medium. `Data` is what the medium carries. Every function of an
 * ether joins the core as `ether.<name>`, so an ether may add more members than these. */
export type Ether<Data = unknown> = {
  /** Called at the core's first `expose` or `open`, and at the first one after `close`. From then on, every frame
   * that arrives goes to `core["local.receive"]`. */
  attach(payload: unknown, core: Core): void;
  /** Sends one frame. It must not throw. */
  send(payload: { data: Data; link: unknown }, core: Core): void;
  /** Called when the core closes. */
  detach?(payload: unknown, core: Core): void;
};

/** Members that replace the ones with the same names, and new members under new names. */
export type Extension = Partial<Members> & { [name: string]: (payload: never, core: never) => unknown };

/** What `extend` takes: an extension, or a function that takes the members so far and returns one. */
export type Extend = Extension | ((base: Members) => Extension);
