// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The core's own members, in the order a frame passes through them: the frame arrives (`receive`), a connection may
// begin with it (`begin`), its entries are accepted (`take`), the entries they trigger are queued (`say`) and leave
// (`send`, `soon`), and a connection ends (`end`, `forget`). After them come the members that the application calls,
// and the members designed to be replaced. The entry point adds `state`, the packager adds `pack` and `unpack`, and the
// ether adds `etherAttach` and `etherSend`.
//
// A connection is one record, changed in place. It lasts for as long as the state holds it under its key. The
// application's code runs in the middle of these members, so a member that receives a record checks that the state
// still holds it before going on.

import type { Connection, Description, Entry, Failure, Members, OpenOptions } from "./types.ts";
import { actionsOf, errorFrom, errorOf, isId, isNumber, isObject, isTimeout, keyOf, PortalError, saidOf, TOP } from "./helpers.ts";

// A frame arrived. It is unpacked once, and read here as plain data. Data that is not a frame is dropped (rule 13), and
// so is a frame from anybody other than the one who began the connection (rule 19). The ended frame ends the
// connection, and this side does not respond to it (rule 10). A frame of an unknown connection begins one (rule 3), or
// this side responds to it with the ended frame and `gone` (rule 11). In a frame of a known connection, `sync` and
// `queue` are read (rules 15, 5, 18), and each entry that is next goes to `take` (rules 8, 4, 9).
export const receive: Members["receive"] = ({ data, link, who, shared }, portal) => {
  const frame = portal.unpack(data);
  if (!isObject(frame)) return;
  const { from, to, sync, queue, error } = frame;
  // Rule 13: a frame is an object whose `from` and `to` are ids, with either `queue` or `error`, but not both.
  if (!isId(from) || !isId(to) || (error === undefined) === (queue === undefined)) return;
  const { exposed, connections } = portal.state();
  // What this side exposes under the id that the frame is addressed to, if anything.
  const named = exposed.get(to);
  const connection = connections.get(keyOf(to, from));
  // Rule 19: a host drops a frame that comes from anybody other than the one who began the connection.
  if (connection?.host && connection.who !== who) return;
  // Rule 10: the ended frame ends a known connection, and this side does not respond to it.
  if (error !== undefined) return connection && portal.forget({ connection, error: errorOf(error) });

  if (!connection) {
    // Rule 3: the first frame of a connection is identified by its `sync` and the index and name of its first entry.
    // The rest is not read.
    const head: unknown = Array.isArray(queue) ? queue[0] : undefined;
    if (named && sync === 0 && isObject(head) && head.index === 1 && head.call === "@enter") {
      // The record is created first, so that `allow` can be called with the other side as the caller, and it is stored
      // only if the visitor is accepted. A visitor that is denied gets the ended frame with `denied`, and nothing is
      // remembered.
      const onClose = (ended: PortalError): void => named.onClose?.(made.caller, ended);
      const made: Connection = portal.begin({ mine: to, theirs: from, host: true, link, who, actions: named.actions, onClose });
      if (!portal.allow({ id: to, caller: made.caller, action: "@enter" }))
        return portal.etherSend({ data: portal.pack({ from: to, to: from, error: { code: "denied", message: "not accepted" } }), link });
      // `allow` is the application's code, so what was exposed may have been unexposed in the meantime.
      if (exposed.get(to) !== named) return;
      // The visitor is accepted: the host counts from a random index, and replies to `@enter` with no payload, under
      // that index.
      made.first = made.next = 1 + (portal.random() & 0xffff); // 16 random bits
      connections.set(made.key, made);
      portal.say({ connection: made, entry: { reply: 1 } });
    }
    // Rule 11: this side responds to any other frame with the ended frame and `gone` when the frame can only have been
    // meant for this side.
    else if (named || !shared) portal.etherSend({ data: portal.pack({ from: to, to: from, error: { code: "gone", message: "no such connection" } }), link });
    return;
  }

  // A host sends on the link that the visitor's latest frame came from.
  if (connection.host) connection.link = link;
  // Rule 15: a `sync` that is not a number, or a `queue` that is not an array, ends the connection.
  if (!isNumber(sync, 0) || !Array.isArray(queue)) return portal.end({ connection, error: { code: "failed", message: "the frame cannot be read" } });
  // Rule 5: for a host, a `sync` that is not the index of an entry it sent in this connection is from another one.
  if (connection.host && sync !== 0 && (sync < connection.first || sync >= connection.next))
    return portal.end({ connection, error: { code: "gone", message: "not this connection" } });
  // Rule 18: this side's entries at or below the other side's `sync` are acknowledged. A visitor that is not accepted
  // yet keeps `@enter` until it is replied to (rule 2).
  if (connection.host || connection.opened) connection.queue = connection.queue.filter((mine) => mine.index > sync);
  // Rule 18: this side sends its state when the other side's frame carries entries, when some of this side's entries
  // are still unacknowledged, and when the other side has accepted none of them.
  const owes = queue.length > 0 || sync === 0 || connection.queue.length > 0;

  // The outgoing frame is requested last, so that everything that the arriving frame triggers before the outgoing
  // frame's microtask runs leaves in that one frame.
  try {
    // Rule 5: a host accepts nothing from a frame with `sync` 0. The connection opens at the first frame that passes.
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
      // Rule 4: until it is accepted, a visitor accepts only the reply to `@enter`, whatever its index.
      // Rule 8: after that, an entry is next when its index is one more than the last one accepted. An entry that is
      // not next is skipped by its index alone (rule 15).
      const entering = !connection.host && !connection.opened;
      if (entering ? entry.reply !== 1 || entry.call !== undefined : index !== connection.sync + 1) continue;
      // Rules 9 and 15: the next entry is read in full, and one that cannot be read ends the connection.
      const said = saidOf(entry);
      if (!said) return portal.end({ connection, error: { code: "failed", message: "an entry cannot be read" } });
      connection.sync = index;
      if (!entering) portal.take({ connection, entry: { index, ...said } });
      // Rule 4: an error in the reply to `@enter` means that the visitor is rejected, and this side's ended frame
      // passes the error on.
      else if ("error" in said) return portal.end({ connection, error: said.error });
      else {
        // The visitor is accepted: the connection has opened, `@enter` is acknowledged, and `open` resolves. A payload
        // is not read.
        connection.opened = true;
        connection.queue.shift();
        portal.take({ connection, entry: { index, reply: 1 } });
      }
    }
  } finally {
    if (owes) portal.send(connection);
  }
};

// A connection begins on this side: its record, which holds the other side as this side's actions and the application
// see it. `call` calls the other side's actions, and `close` leaves with `gone` (rule 10). Its `connection` is the id
// that the visitor created, which both sides know. It counts from 1 (rule 6), and a host picks its random index when it
// accepts the visitor. The record is not stored here, and a call through one that the state does not hold rejects with
// `gone`.
export const begin: Members["begin"] = (parts, portal) => {
  const { mine, theirs, host, who } = parts;
  const connection: Connection = {
    ...parts,
    key: keyOf(mine, theirs),
    first: 1,
    next: 1,
    sync: host ? 1 : 0, // a host begins with the visitor's `@enter` accepted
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

// The other side's next entry. A reply settles this side's call that waits for it, and a reply that names no waiting
// call is ignored (rule 17). A call is replied to once (rule 17). `allow` is asked first, and a call that is not
// allowed gets `denied`, whatever its name. A host replies to `@describe`. `@enter` gets `failed`, and any other name
// that is not an action gets `unknown` (rule 14). Otherwise the action runs, and its result is queued once the action
// has ended (rule 16).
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
  // Queues the result of the call. If the value cannot be packed, the call is still replied to once, with `failed`.
  // When the connection has ended, neither attempt queues anything.
  const reply = (came: { payload: unknown } | { error: Failure }): void => {
    if (portal.say({ connection, entry: { reply: index, ...came } }) === undefined)
      portal.say({ connection, entry: { reply: index, error: { code: "failed", message: "the value cannot be packed" } } });
  };
  const kept = (value: unknown): void => reply({ payload: value });
  const broken = (thrown: unknown): void => reply({ error: errorFrom(thrown) });

  // `allow` is the application's code. When it throws, the call is replied to as if its action had thrown, and the
  // error propagates to whoever passed the frame in.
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
    // What is exposed with a type lists no actions, because its type defines its actions.
    const names = named?.type === undefined ? Object.keys(actions).map((name) => [name, {}]) : [];
    return kept({ id: mine, description: named?.description, type: named?.type, actions: Object.fromEntries(names) });
  }
  if (call === "@enter") return reply({ error: { code: "failed", message: "already entered" } });
  // No action name starts with `@`, so a reserved name that nobody knows finds nothing here either.
  if (!Object.hasOwn(actions, call)) return reply({ error: { code: "unknown", message: `no action "${call}"` } });

  // The result of the action: a value, a promise of one, or a thrown error that explains why there is none. A result
  // that is ready immediately is replied to immediately, and a promise when it settles.
  let value: unknown;
  try {
    value = actions[call](payload, caller);
  } catch (thrown) {
    return broken(thrown);
  }
  if (isObject(value) && typeof value.then === "function") Promise.resolve(value).then(kept, broken);
  else kept(value);
};

// Creates an entry of this side: it gets its index now (rules 6, 16), is copied, joins the queue, and a frame is
// scheduled. Returns the index, or nothing if nothing was queued, which happens when the connection has ended, when it
// ends here because no number is left (rule 12), or when the value cannot be packed.
export const say: Members["say"] = ({ connection, entry }, portal) => {
  if (portal.state().connections.get(connection.key) !== connection) return undefined;
  const { mine, theirs, next } = connection;
  if (next > TOP) {
    portal.end({ connection, error: { code: "gone", message: "index limit reached" } });
    return undefined;
  }
  // The copy is what a frame would carry: a frame around the entry is packed and unpacked, and its first entry is
  // the copy. Later changes by the caller do not affect it, and a payload that does not come back is rejected here.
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

// Schedules a connection's frame, which carries this side's state: its `sync` and its unacknowledged entries (rule 7).
// However often it is requested before it leaves, one frame leaves, and never during the call, because the member that
// requested it may still be changing the record. A visitor that is not accepted yet sends `@enter` alone (rule 2).
// With no connection given, every connection that has unacknowledged entries is asked for its frame: the core has no
// timer for resending, and an ether whose medium can lose a frame calls this from its own timer (rule 18).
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

// Runs a function once, in a microtask. That is when frames leave.
export const soon: Members["soon"] = (run) => queueMicrotask(run);

// Ends a connection from this side: the ended frame goes to the other side (rule 10), and the connection ends here.
export const end: Members["end"] = ({ connection, error }, portal) => {
  if (portal.state().connections.get(connection.key) !== connection) return;
  portal.etherSend({ data: portal.pack({ from: connection.mine, to: connection.theirs, error }), link: connection.link });
  portal.forget({ connection, error });
};

// The connection ends on this side: the record is removed, everything waiting is rejected, and `onClose` runs if the
// connection had opened. The other side's ended frame comes only here, so this side does not respond to it (rule 10).
// `open` waits as the call with the index 1, a visitor's `@enter`, and gets the error itself. Any other waiting call
// gets `gone`.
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

// Exposes actions under their fixed id, the name that visitors enter (rule 1). Throws on invalid arguments and on an
// id that is already exposed. Attaches the ether, if it is not attached, once the actions are in the state.
export const expose: Members["expose"] = ({ id, actions, description, type, allow, onOpen, onClose }, portal) => {
  const state = portal.state();
  if (!isId(id)) throw new TypeError("an id must be 1 to 36 visible ASCII characters (! to ~)");
  if (description !== undefined && typeof description !== "string") throw new TypeError("description must be a string");
  if (type !== undefined && typeof type !== "string") throw new TypeError("type must be a string");
  for (const [name, given] of Object.entries({ allow, onOpen, onClose }))
    if (given !== undefined && typeof given !== "function") throw new TypeError(`${name} must be a function`);
  if (state.exposed.has(id)) throw new Error(`"${id}" is already exposed`);
  state.exposed.set(id, { id, actions: actionsOf(actions), description, type, allow, onOpen, onClose });
  if (!state.attached) {
    state.attached = true;
    portal.etherAttach();
  }
};

// Removes what is exposed under an id: nobody can enter it any more, and its visitors get the ended frame with `gone`
// (rule 10).
export const unexpose: Members["unexpose"] = (id, portal) => {
  const { exposed, connections } = portal.state();
  exposed.delete(id);
  for (const connection of connections.values())
    if (connection.host && connection.mine === id) portal.end({ connection, error: { code: "gone", message: "closed" } });
};

// Enters a name. Returns a promise that resolves to the host's side once the visitor is accepted. A new id of 64 random
// bits (rule 1), a new connection (rule 6), and `@enter` queued as its entry 1 (rule 2): `open` waits for the reply as
// the call with that index. Invalid arguments reject. A visitor that waits longer than `timeout` gives up: the promise
// rejects with `timeout`, and the ended frame leaves. Attaches the ether, if it is not attached, once the record is in
// the state and before `@enter` is queued.
export const open: Members["open"] = async (target, portal) => {
  const { id, actions = {}, onClose, timeout, link }: OpenOptions = typeof target === "string" ? { id: target } : target;
  if (!isId(id)) throw new TypeError("an id must be 1 to 36 visible ASCII characters (! to ~)");
  if (onClose !== undefined && typeof onClose !== "function") throw new TypeError("onClose must be a function");
  if (timeout !== undefined && !isTimeout(timeout)) throw new TypeError("timeout must be a number of milliseconds from 0 to 2147483647");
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
      reject(new PortalError("timeout", "not accepted in time"));
      portal.end({ connection, error: { code: "gone", message: "gave up" } });
    };
    const timer = timeout === undefined ? undefined : setTimeout(giveUp, timeout);
    const { call, close } = connection.caller;
    connection.waiting.set(1, { resolve: () => resolve({ id, call, close }), reject, timer });
    portal.say({ connection, entry: { call: "@enter" } });
  });
};

// Calls an action of the other side: the entry is queued, and its reply settles the returned promise. A call that
// waits longer than `timeout` ends here with `timeout`, and its reply, if one comes, names no waiting call.
export const call: Members["call"] = ({ connection, action, payload, timeout }, portal) =>
  new Promise((resolve, reject) => {
    if (typeof action !== "string" || action === "") throw new TypeError("an action name must be a non-empty string");
    if (timeout !== undefined && !isTimeout(timeout)) throw new TypeError("timeout must be a number of milliseconds from 0 to 2147483647");
    const index = portal.say({ connection, entry: { call: action, payload } });
    if (portal.state().connections.get(connection.key) !== connection) throw new PortalError("gone", "the connection is closed");
    if (index === undefined) throw new TypeError("the payload cannot be packed");
    const giveUp = (): void => {
      connection.waiting.delete(index);
      reject(new PortalError("timeout", "no reply in time"));
    };
    connection.waiting.set(index, { resolve, reject, timer: timeout === undefined ? undefined : setTimeout(giveUp, timeout) });
  });

// Asks what is exposed under an id to describe itself: enters, calls `@describe`, and leaves.
export const describe: Members["describe"] = async (id, portal) => {
  const host = await portal.open(id);
  try {
    return await host.call<Description>("@describe");
  } finally {
    host.close();
  }
};

// Removes everything that is exposed, leaves every visit, and detaches the ether, which nothing else does. The
// first `expose` or `open` after this attaches it again.
export const close: Members["close"] = (_, portal) => {
  const state = portal.state();
  for (const id of state.exposed.keys()) portal.unexpose(id);
  for (const connection of state.connections.values()) portal.end({ connection, error: { code: "gone", message: "left" } });
  portal.etherDetach();
  state.attached = false;
};

// 32 unpredictable random bits, as an integer from 0 to 4294967295: for a visitor's id (rule 1) and for the index a
// host counts from (rule 3).
export const random: Members["random"] = () => crypto.getRandomValues(new Uint32Array(1))[0];

// Returns whether this caller may use this action of what is exposed under this id. The `allow` that the id was
// exposed with decides. Without one, no visitor is accepted, and nobody can use what is not exposed.
export const allow: Members["allow"] = ({ id, caller, action }, portal) => {
  const named = portal.state().exposed.get(id);
  return named?.allow !== undefined && named.allow(caller, action);
};

// The core's own `etherDetach` does nothing. An ether that has something to release provides its own.
export const etherDetach: Members["etherDetach"] = () => {};
