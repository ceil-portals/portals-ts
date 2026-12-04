// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The core's own members, in the order a frame passes through them: it arrives (`receive`), a connection may begin
// with it (`begin`), its entries are taken (`take`), what they set off is said (`say`) and leaves (`send`, `soon`),
// and a connection ends (`end`, `forget`). After them what a program calls, and the members made to be replaced.
// The door adds `state`, the packager brings `pack` and `unpack`, and the ether `etherAttach` and `etherSend`.
//
// A connection is one record, changed in place. It lasts for as long as the state holds it under its key. The
// program's own code runs in the middle of these members, so a member that is handed a record looks whether the state
// still holds it before it goes on.

import type { Connection, Description, Entry, Failure, Members, OpenOptions } from "./types.ts";
import { actionsOf, errorFrom, errorOf, isId, isNumber, isObject, isTimeout, keyOf, PortalError, saidOf, TOP } from "./helpers.ts";

// A frame arrived. It is unpacked once, and read here as plain data. What is no frame is dropped (rule 13), and so is
// a frame from anybody but who began the connection (rule 19). The ended frame ends the connection, and nothing answers
// it (rule 10). A frame of a connection I do not know is a beginning (rule 3), or is answered `gone` (rule 11). In a
// frame of a connection I know, `sync` and `queue` are read (rules 15, 5, 18), and each entry that is next goes to
// `take` (rules 8, 4, 9).
export const receive: Members["receive"] = ({ data, link, who, shared }, portal) => {
  const frame = portal.unpack(data);
  if (!isObject(frame)) return;
  const { from, to, sync, queue, error } = frame;
  // Rule 13: a frame is an object whose `from` and `to` are ids, with `queue` or with `error`, not with both.
  if (!isId(from) || !isId(to) || (error === undefined) === (queue === undefined)) return;
  const { exposed, connections } = portal.state();
  // What I expose under the id that the frame is for, if anything.
  const named = exposed.get(to);
  const connection = connections.get(keyOf(to, from));
  // Rule 19: a host drops a frame that comes from somebody other than who began the connection.
  if (connection?.host && connection.who !== who) return;
  // Rule 10: the ended frame ends a connection I know, and nothing answers it.
  if (error !== undefined) return connection && portal.forget({ connection, error: errorOf(error) });

  if (!connection) {
    // Rule 3: a beginning is known by its `sync`, and by the index and the name of its first entry. The rest is not read.
    const head: unknown = Array.isArray(queue) ? queue[0] : undefined;
    if (named && sync === 0 && isObject(head) && head.index === 1 && head.call === "@enter") {
      // The record is made first, so that `allow` can be asked about their side, and it is kept only when the visitor
      // is let in. Not let in: the ended frame with `denied`, and nothing is remembered.
      const onClose = (ended: PortalError): void => named.onClose?.(made.caller, ended);
      const made: Connection = portal.begin({ mine: to, theirs: from, host: true, link, who, actions: named.actions, onClose });
      if (!portal.allow({ id: to, caller: made.caller, action: "@enter" }))
        return portal.etherSend({ data: portal.pack({ from: to, to: from, error: { code: "denied", message: "not let in" } }), link });
      // `allow` is the program's own code: what was exposed may have been taken back meanwhile.
      if (exposed.get(to) !== named) return;
      // Let in: the host counts from a random index, and replies to `@enter` with nothing, under that index.
      made.first = made.next = 1 + (portal.random() & 0xffff); // 16 random bits
      connections.set(made.key, made);
      portal.say({ connection: made, entry: { reply: 1 } });
    }
    // Rule 11: any other frame is answered when it can only have been meant for me.
    else if (named || !shared) portal.etherSend({ data: portal.pack({ from: to, to: from, error: { code: "gone", message: "no such connection" } }), link });
    return;
  }

  // A host answers where the visitor's latest frame came from.
  if (connection.host) connection.link = link;
  // Rule 15: a `sync` that is not a number, or a `queue` that is not a list, ends the connection.
  if (!isNumber(sync, 0) || !Array.isArray(queue)) return portal.end({ connection, error: { code: "failed", message: "the frame cannot be read" } });
  // Rule 5: for a host, a `sync` that is the index of no entry it sent in this connection is from another one.
  if (connection.host && sync !== 0 && (sync < connection.first || sync >= connection.next))
    return portal.end({ connection, error: { code: "gone", message: "not this connection" } });
  // Rule 18: my entries at or below their `sync` are confirmed. A visitor that is not let in yet keeps `@enter` until
  // it is replied to (rule 2).
  if (connection.host || connection.opened) connection.queue = connection.queue.filter((mine) => mine.index > sync);
  // Rule 18: I say where I stand when their frame carries entries, when entries of mine are still not confirmed, and
  // when they have taken none of mine.
  const owes = queue.length > 0 || sync === 0 || connection.queue.length > 0;

  // The frame is asked for last, so that what this frame sets off in the same turn leaves in the same frame.
  try {
    // Rule 5: from `sync` 0 a host takes nothing. At the first frame that passes, the connection has opened.
    if (connection.host && sync === 0) return;
    if (connection.host && !connection.opened) {
      connection.opened = true;
      named?.onOpen?.(connection.caller);
    }
    for (const entry of queue as unknown[]) {
      if (connections.get(connection.key) !== connection) return;
      // Rule 15: an entry that is not an object, or whose index is not a number, cannot be read at all.
      const index: unknown = isObject(entry) ? entry.index : undefined;
      if (!isObject(entry) || !isNumber(index, 1)) return portal.end({ connection, error: { code: "failed", message: "an entry cannot be read" } });
      // Rule 4: a visitor that is not let in yet takes the reply to `@enter` whatever its index, and nothing else.
      // Rule 8: after that, an entry is next when its index is one more than the last one taken. An entry that is
      // not next is skipped by its index alone (rule 15).
      const entering = !connection.host && !connection.opened;
      if (entering ? entry.reply !== 1 || entry.call !== undefined : index !== connection.sync + 1) continue;
      // Rules 9 and 15: the next entry is read in full, and one that cannot be read ends the connection.
      const said = saidOf(entry);
      if (!said) return portal.end({ connection, error: { code: "failed", message: "an entry cannot be read" } });
      connection.sync = index;
      if (!entering) portal.take({ connection, entry: { index, ...said } });
      // Rule 4: an error in the reply to `@enter` means not let in, and my ended frame passes it on.
      else if ("error" in said) return portal.end({ connection, error: said.error });
      else {
        // Let in: the connection has opened, `@enter` is confirmed, and `open` is kept. A payload is not read.
        connection.opened = true;
        connection.queue.shift();
        portal.take({ connection, entry: { index, reply: 1 } });
      }
    }
  } finally {
    if (owes) portal.send(connection);
  }
};

// A connection begins on this side: its record, with their side in it as my actions and my program meet it. `call`
// calls their actions, and `close` leaves with `gone` (rule 10). Its `connection` is the id the visitor made, which
// both sides know. It counts from 1 (rule 6): a host picks its random index when it lets the visitor in. The record
// is not kept here, and a call through one that the state does not hold rejects with `gone`.
export const begin: Members["begin"] = (parts, portal) => {
  const { mine, theirs, host, who } = parts;
  const connection: Connection = {
    ...parts,
    key: keyOf(mine, theirs),
    first: 1,
    next: 1,
    sync: host ? 1 : 0, // a host begins with the visitor's `@enter` taken
    queue: [],
    opened: false,
    sending: false,
    waiting: new Map(),
    caller: {
      connection: host ? theirs : mine,
      who,
      call: (action, payload, options) => portal.call({ connection, action, payload, timeout: options?.timeout }),
      close: () => portal.end({ connection, error: { code: "gone", message: "left" } }),
    },
  };
  return connection;
};

// Their entry that is next. A reply settles the call of mine that waits for it, and one that names no waiting call is
// ignored (rule 17). A call is replied to once (rule 17). Whether it is allowed is asked first: `denied`, whatever
// its name. A host answers `@describe`. `@enter` is `failed`, and any other name that is not an action is `unknown`
// (rule 14). Else the action runs, and what it came to is said when it has ended (rule 16).
export const take: Members["take"] = ({ connection, entry }, portal) => {
  if ("reply" in entry) {
    const waits = connection.waiting.get(entry.reply);
    if (!waits) return;
    connection.waiting.delete(entry.reply);
    clearTimeout(waits.timer);
    if ("error" in entry) waits.reject(new PortalError(entry.error.code, entry.error.message));
    else waits.resolve(entry.payload);
    return;
  }

  const { mine, host, actions, caller } = connection;
  const { index, call, payload } = entry;
  // What the call came to is said. A value that cannot be packed still leaves its call replied to once, as `failed`.
  // When the connection is over, neither try says anything.
  const reply = (came: { payload: unknown } | { error: Failure }): void => {
    if (portal.say({ connection, entry: { reply: index, ...came } }) === undefined)
      portal.say({ connection, entry: { reply: index, error: { code: "failed", message: "the value cannot be packed" } } });
  };
  const kept = (value: unknown): void => reply({ payload: value });
  const broken = (thrown: unknown): void => reply({ error: errorFrom(thrown) });

  // `allow` is the program's own code. When it throws, the call is replied to like an action that threw, and the
  // error goes up to whoever handed the frame in.
  let allowed: boolean;
  try {
    allowed = !host || portal.allow({ id: mine, caller, action: call });
  } catch (thrown) {
    broken(thrown);
    throw thrown;
  }

  if (!allowed) return reply({ error: { code: "denied", message: `"${call}" is not allowed` } });
  if (host && call === "@describe") {
    const named = portal.state().exposed.get(mine);
    // What is exposed with a type names no actions: its type says what it answers.
    const names = named?.type === undefined ? Object.keys(actions).map((name) => [name, {}]) : [];
    return kept({ id: mine, description: named?.description, type: named?.type, actions: Object.fromEntries(names) });
  }
  if (call === "@enter") return reply({ error: { code: "failed", message: "already entered" } });
  // No action has a name that starts with `@`, so a reserved name that nobody knows finds nothing here either.
  if (!Object.hasOwn(actions, call)) return reply({ error: { code: "unknown", message: `no action "${call}"` } });

  // What the action comes to: a value, a promise of one, or a throw that says why there is none. What ends at once
  // is replied at once, and a promise when it settles.
  let value: unknown;
  try {
    value = actions[call](payload, caller);
  } catch (thrown) {
    return broken(thrown);
  }
  if (isObject(value) && typeof value.then === "function") Promise.resolve(value).then(kept, broken);
  else kept(value);
};

// An entry of mine comes to be: it gets its index now (rules 6, 16), is copied, joins the queue, and a frame is
// owed. Gives the index, or nothing when nothing was said: the connection is over, it ended here because no number
// is left (rule 12), or the value cannot be packed.
export const say: Members["say"] = ({ connection, entry }, portal) => {
  if (portal.state().connections.get(connection.key) !== connection) return undefined;
  const { mine, theirs, next } = connection;
  if (next > TOP) {
    portal.end({ connection, error: { code: "gone", message: "out of numbers" } });
    return undefined;
  }
  // The copy is what a frame would carry: a frame around the entry is packed and unpacked, and its first entry is
  // the copy. What the caller changes later does not change it, and a payload that does not come back is refused here.
  let copy: unknown;
  try {
    const trial = portal.unpack(portal.pack({ from: mine, to: theirs, sync: 0, queue: [{ index: next, ...entry }] }));
    copy = isObject(trial) && Array.isArray(trial.queue) ? trial.queue[0] : undefined;
  } catch {
    return undefined;
  }
  const given = "payload" in entry && entry.payload !== undefined;
  if (!isObject(copy) || (given && copy.payload === undefined)) return undefined;
  connection.queue.push(copy as Entry);
  connection.next = next + 1;
  portal.send(connection);
  return next;
};

// A connection's frame leaves soon: where I stand, and my entries that are not confirmed yet (rule 7). However often
// it is asked for in one turn, one frame leaves, and never inside the call: the member that asked may still be
// changing the record. A visitor that is not let in yet sends `@enter` alone (rule 2). With no connection named,
// every connection that has entries not confirmed is asked for its frame: the core keeps no clock for sending again,
// and an ether whose medium can lose a frame calls this from a clock of its own (rule 18).
export const send: Members["send"] = (connection, portal) => {
  const { connections } = portal.state();
  if (!connection) {
    for (const one of connections.values()) if (one.queue.length > 0) portal.send(one);
    return;
  }
  if (connection.sending) return;
  connection.sending = true;
  portal.soon(() => {
    connection.sending = false;
    if (connections.get(connection.key) !== connection) return;
    const { mine, theirs, sync, queue, host, opened, link } = connection;
    portal.etherSend({ data: portal.pack({ from: mine, to: theirs, sync, queue: host || opened ? queue : queue.slice(0, 1) }), link });
  });
};

// Runs a function once, after the current turn. That is when frames leave.
export const soon: Members["soon"] = (run) => queueMicrotask(run);

// I end a connection: the ended frame goes to them (rule 10), and the connection is over on this side.
export const end: Members["end"] = ({ connection, error }, portal) => {
  if (portal.state().connections.get(connection.key) !== connection) return;
  portal.etherSend({ data: portal.pack({ from: connection.mine, to: connection.theirs, error }), link: connection.link });
  portal.forget({ connection, error });
};

// The connection is over on this side: the record goes, what waited is rejected, and `onClose` runs if it had opened.
// Their ended frame comes here alone, so nothing answers it (rule 10). `open` waits as the call with the index 1, a
// visitor's `@enter`, and gets the error itself. Any other call that waits gets `gone`.
export const forget: Members["forget"] = ({ connection, error }, portal) => {
  const { connections } = portal.state();
  if (connections.get(connection.key) !== connection) return;
  connections.delete(connection.key);
  for (const [index, { reject, timer }] of connection.waiting) {
    clearTimeout(timer);
    reject(new PortalError(index === 1 ? error.code : "gone", error.message));
  }
  if (connection.opened) connection.onClose?.(new PortalError(error.code, error.message));
};

// Exposes actions under their fixed id, the name that visitors enter (rule 1). Wrong arguments, and an id that is
// exposed already, throw. The ether is attached, if it is not, once they are in the state.
export const expose: Members["expose"] = ({ id, actions, description, type, allow, onOpen, onClose }, portal) => {
  const state = portal.state();
  if (!isId(id)) throw new TypeError("an id is 1 to 36 visible ASCII characters, from ! to ~");
  if (description !== undefined && typeof description !== "string") throw new TypeError("a description is text");
  if (type !== undefined && typeof type !== "string") throw new TypeError("a type is text");
  for (const [name, given] of Object.entries({ allow, onOpen, onClose }))
    if (given !== undefined && typeof given !== "function") throw new TypeError(`${name} is a function`);
  if (state.exposed.has(id)) throw new Error(`"${id}" is exposed already`);
  state.exposed.set(id, { id, actions: actionsOf(actions), description, type, allow, onOpen, onClose });
  if (!state.attached) {
    state.attached = true;
    portal.etherAttach();
  }
};

// Takes back what is exposed under an id: nobody enters it any more, and its visitors get the ended frame with `gone`
// (rule 10).
export const unexpose: Members["unexpose"] = (id, portal) => {
  const { exposed, connections } = portal.state();
  exposed.delete(id);
  for (const connection of connections.values())
    if (connection.host && connection.mine === id) portal.end({ connection, error: { code: "gone", message: "closed" } });
};

// Enters a name: a promise of the host's side, kept once the visitor is let in. A new id of 64 random bits (rule 1), a
// new connection (rule 6), and `@enter` said as its entry 1 (rule 2): `open` waits for the reply as the call with that
// index. Wrong arguments reject. A visitor that waits longer than `timeout` gives up: the promise rejects with
// `timeout`, and the ended frame leaves. The ether is attached, if it is not, once the record is in the state and
// before `@enter` is said.
export const open: Members["open"] = async (target, portal) => {
  const { id, actions = {}, onClose, timeout, link }: OpenOptions = typeof target === "string" ? { id: target } : target;
  if (!isId(id)) throw new TypeError("an id is 1 to 36 visible ASCII characters, from ! to ~");
  if (onClose !== undefined && typeof onClose !== "function") throw new TypeError("onClose is a function");
  if (timeout !== undefined && !isTimeout(timeout)) throw new TypeError("a timeout is milliseconds, from 0 to 2147483647");
  const brought = actionsOf(actions);
  const mine = [portal.random(), portal.random()].map((bits) => bits.toString(16).padStart(8, "0")).join("");
  const connection = portal.begin({ mine, theirs: id, host: false, link, who: undefined, actions: brought, onClose });
  const state = portal.state();
  state.connections.set(connection.key, connection);
  if (!state.attached) {
    state.attached = true;
    portal.etherAttach();
  }
  return new Promise((resolve, reject) => {
    const giveUp = (): void => {
      reject(new PortalError("timeout", "not let in in time"));
      portal.end({ connection, error: { code: "gone", message: "gave up" } });
    };
    const timer = timeout === undefined ? undefined : setTimeout(giveUp, timeout);
    const { call, close } = connection.caller;
    connection.waiting.set(1, { resolve: () => resolve({ id, call, close }), reject, timer });
    portal.say({ connection, entry: { call: "@enter" } });
  });
};

// I call an action of theirs: the entry is said, and its reply settles the promise that this gives. A call that
// waits longer than `timeout` ends here with `timeout`, and its reply, if one comes, names no waiting call.
export const call: Members["call"] = ({ connection, action, payload, timeout }, portal) =>
  new Promise((resolve, reject) => {
    if (typeof action !== "string" || action === "") throw new TypeError("an action's name is text");
    if (timeout !== undefined && !isTimeout(timeout)) throw new TypeError("a timeout is milliseconds, from 0 to 2147483647");
    const index = portal.say({ connection, entry: { call: action, payload } });
    if (portal.state().connections.get(connection.key) !== connection) throw new PortalError("gone", "the connection is over");
    if (index === undefined) throw new TypeError("the payload cannot be packed");
    const giveUp = (): void => {
      connection.waiting.delete(index);
      reject(new PortalError("timeout", "no reply in time"));
    };
    connection.waiting.set(index, { resolve, reject, timer: timeout === undefined ? undefined : setTimeout(giveUp, timeout) });
  });

// What is exposed under an id says about itself: enters, calls `@describe`, and leaves.
export const describe: Members["describe"] = async (id, portal) => {
  const host = await portal.open(id);
  try {
    return await host.call<Description>("@describe");
  } finally {
    host.close();
  }
};

// Takes back everything that is exposed, leaves every visit, and detaches the ether, which nothing else does: the
// first `expose` or `open` after this attaches it again.
export const close: Members["close"] = (_, portal) => {
  const state = portal.state();
  for (const id of state.exposed.keys()) portal.unexpose(id);
  for (const connection of state.connections.values()) portal.end({ connection, error: { code: "gone", message: "left" } });
  portal.etherDetach();
  state.attached = false;
};

// 32 bits nobody can guess, as a whole number from 0 to 4294967295: for a visitor's id (rule 1) and for the index a
// host counts from (rule 3).
export const random: Members["random"] = () => crypto.getRandomValues(new Uint32Array(1))[0];

// May this caller use this action of what is exposed under this id. Its own `allow` says. Without one nobody is let
// in, and nobody uses what is not exposed.
export const allow: Members["allow"] = ({ id, caller, action }, portal) => {
  const named = portal.state().exposed.get(id);
  return named?.allow !== undefined && named.allow(caller, action);
};

// The core's own `etherDetach` does nothing. An ether that has something to let go of brings its own.
export const etherDetach: Members["etherDetach"] = () => {};
