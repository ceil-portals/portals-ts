// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The core's own members, in the order a frame passes through them: the frame arrives (`local.receive`), a connection
// may begin with it (`begin`), and each of its entries that is next is routed (`local.dispatch`). A reply settles the
// call that waits for it (`local.reply`). A call runs an action (`local.call`), and its result is queued as a reply
// (`remote.reply`). The entries they trigger are queued (`remote.enqueue`) and leave in a frame (`remote.send`,
// `schedule`), and a connection ends (`end`, `forget`). After them come the members that the application calls, with
// `remote.call` behind a side's `call`, the members designed to be replaced, and the table of all of them under their
// names. The entry point adds `state`, the packager's functions as `packager.pack` and `packager.unpack`, and the
// ether's as `ether.attach`, `ether.send` and so on.
//
// A connection is one record, changed in place. It lasts for as long as the state holds it under its key. The
// application's code runs in the middle of these members, so a member that receives a record checks that the state
// still holds it before going on.

import type { Connection, Description, Failure, Members, OpenOptions } from "./types.ts";
import { actionsOf, entryContentOf, errorFrom, errorOf, isId, isNumber, isObject, isTimeout, keyOf, LENGTH, lengthOf, LIMITS, PortalError, TOP, UNREADABLE } from "./helpers.ts";

// A frame arrived. It is unpacked once, and read here as plain data. Data that is not a frame is dropped (rule 13), and
// so is a frame from anybody other than the sender that the connection has (rule 19). A frame of another version ends
// the connection with `failed` (rule 20). The ended frame ends it too, and this side does not respond to that frame
// (rule 10). A frame of an unknown connection begins one (rule 3), or this side responds to it with the ended frame and
// `gone` (rule 11). In a frame of a known connection, `sync` and `queue` are read (rules 15, 5, 18), and each entry that
// is next goes to `local.dispatch` (rules 8, 4, 9).
const localReceive: Members["local.receive"] = ({ data, link, who, shared, onlyResponds }, core) => {
  const { exposed, connections, limits = LIMITS } = core.state();
  // Data that is longer than a frame may be is dropped before it is unpacked.
  if (lengthOf(data) > limits.frame) return;
  const frame = core["packager.unpack"](data);
  if (!isObject(frame)) return;
  const { from, to, sync, queue, error, v } = frame;
  // Rule 13: a frame is an object whose `from` and `to` are ids, with either `queue` or `error`, but not both. An object
  // with the key `v` is a frame of another version, and nothing but its ids is read (rule 20).
  if (!isId(from) || !isId(to) || (v === undefined && (error === undefined) === (queue === undefined))) return;
  // What this side exposes under the id that the frame is addressed to, if anything.
  const named = exposed.get(to);
  const connection = connections.get(keyOf(to, from));
  // Rule 19: a side drops a frame that comes from anybody other than the sender that it remembers. A visitor remembers
  // one once it is accepted.
  if (connection && (connection.host || connection.opened) && connection.who !== who) return;
  // A side drops a frame of a connection that it is ending: the ether may deliver in `send`, and a side of another
  // version responds to the ended frame. A host also drops a frame for a name that it no longer exposes: `unexpose` is
  // ending this connection.
  if (connection && (connection.ending || (connection.host && !named))) return;
  // A host sends on the link that the visitor's latest frame came from.
  if (connection?.host) {
    connection.link = link;
    connection.lastSeen = Date.now();
  }
  // Rule 20: a frame of another version ends a known connection, as a frame that cannot be read does (rule 15). Without
  // a connection, this side responds only if it exposes the name that the frame is addressed to, also when the link is
  // not shared: it cannot tell whether the frame is the ended frame, and two sides that responded to every such frame
  // would never stop.
  if (v !== undefined) {
    const failure: Failure = { code: "failed", message: "the frame is of another version" };
    if (connection) core.end({ connection, error: failure });
    else if (named) core["ether.send"]({ data: core["packager.pack"]({ from: to, to: from, error: failure }), link });
    return;
  }
  // Rule 10: the ended frame ends a known connection, and this side does not respond to it.
  if (error !== undefined) return connection && core.forget({ connection, error: errorOf(error) });

  if (!connection) {
    // Rule 3: the first frame of a connection is identified by its `sync` and the index and name of its first entry.
    // The rest is not read.
    const head: unknown = Array.isArray(queue) ? queue[0] : undefined;
    if (named && sync === 0 && isObject(head) && head.index === 1 && head.call === "@enter") {
      // The record is created first, so that `allow` can be called with the other side as the caller, and it is stored
      // only if the visitor is accepted. A visitor that is denied gets the ended frame with `denied`, and nothing is
      // remembered.
      const onClose = (ended: PortalError): void => named.onClose?.(made.caller, ended);
      const made: Connection = core.begin({ ownId: to, otherId: from, host: true, link, who, actions: named.actions, onClose });
      let allowed = false;
      try {
        allowed = core.allow({ id: to, caller: made.caller, action: "@enter" }) === true;
      } catch {
        // An `allow` that throws denies the visitor too. If its error propagated, the visitor would get no frame.
      }
      if (!allowed)
        return core["ether.send"]({ data: core["packager.pack"]({ from: to, to: from, error: { code: "denied", message: "not accepted" } }), link });
      // `allow` is the application's code, so what was exposed may have been unexposed in the meantime.
      if (exposed.get(to) !== named) return;
      // A host that has `limits.connections` visitors ends one of them for this one: the oldest whose connection has not
      // opened, which it may forget at any time, or else the one that has been quiet longest, if that is at least
      // `limits.quiet` milliseconds. With none to end, the visitor gets the ended frame with `failed` (rule 3).
      let old: Connection | undefined;
      if (connections.size >= limits.connections) {
        let hosted = 0;
        for (const one of connections.values()) {
          if (!one.host) continue; // this side's visits are counted in `open`
          hosted++;
          if (old?.opened !== false && (!one.opened || !old || one.lastSeen < old.lastSeen)) old = one;
        }
        if (hosted < limits.connections) old = undefined;
        else if (!old || (old.opened && Date.now() - old.lastSeen < limits.quiet))
          return core["ether.send"]({ data: core["packager.pack"]({ from: to, to: from, error: { code: "failed", message: "too many visitors" } }), link });
      }
      // The visitor is accepted: the host counts from a random index, and replies to `@enter` with no payload, under
      // that index.
      made.first = made.next = 1 + (core.random() & 0xffff); // 16 random bits
      connections.set(made.key, made);
      core["remote.enqueue"]({ connection: made, entry: { reply: 1 } });
      // Last, because `onClose` is the application's code: whatever it does, the state holds the new visitor.
      if (old) core.end({ connection: old, error: { code: "gone", message: "the slot was needed for another visitor" } });
    }
    // Rule 11: this side responds to any other frame with the ended frame and `gone` when the frame can only have been
    // meant for this side.
    else if (named || !shared) core["ether.send"]({ data: core["packager.pack"]({ from: to, to: from, error: { code: "gone", message: "no such connection" } }), link });
    return;
  }

  // Rule 15: a `sync` that is not a number, or a `queue` that is not an array, ends the connection.
  if (!isNumber(sync, 0) || !Array.isArray(queue)) return core.end({ connection, error: { code: "failed", message: "the frame cannot be read" } });
  // Rule 5: a `sync` that is not the index of an entry of this side is from another connection. To a host, a visitor
  // that has not accepted the reply to `@enter` sends 0.
  if ((sync < connection.first || sync >= connection.next) && !(connection.host && sync === 0))
    return core.end({ connection, error: { code: "gone", message: "not this connection" } });
  // Rule 18: this side's entries at or below the other side's `sync` are acknowledged. A visitor that is not accepted
  // yet keeps `@enter` until it is replied to (rule 2).
  const { sync: last, queue: before } = connection;
  if (connection.host || connection.opened) connection.queue = before.filter((mine) => mine.index > sync);
  const acknowledged = connection.queue.length < before.length;

  // The outgoing frame is requested last, so that everything that the arriving frame triggers before the outgoing
  // frame's microtask runs leaves in that one frame.
  try {
    // Rule 5: a host accepts nothing from a frame with `sync` 0. The connection opens at the first frame that passes.
    if (sync === 0) return;
    if (connection.host && !connection.opened) {
      connection.opened = true;
      named?.onOpen?.(connection.caller);
    }
    for (const entry of queue as unknown[]) {
      if (connections.get(connection.key) !== connection) return;
      // Rule 15: an entry that is not an object, or whose index is not a number, cannot be read at all.
      const index: unknown = isObject(entry) ? entry.index : undefined;
      if (!isObject(entry) || !isNumber(index, 1)) return core.end({ connection, error: { code: "failed", message: "an entry cannot be read" } });
      // Rule 4: until it is accepted, a visitor accepts only the reply to `@enter`, whatever its index.
      // Rule 8: after that, an entry is next when its index is one more than the last one accepted. An entry that is
      // not next is skipped by its index alone (rule 15).
      const entering = !connection.host && !connection.opened;
      if (entering ? entry.reply !== 1 || entry.call !== undefined : index !== connection.sync + 1) continue;
      // Rules 9 and 15: the next entry is read in full, and one that cannot be read ends the connection.
      const content = entryContentOf(entry);
      if (!content) return core.end({ connection, error: { code: "failed", message: "an entry cannot be read" } });
      if ("call" in content) {
        // Rule 8: a host defers a call, and the rest of the frame, while it has `limits.entries`
        // unacknowledged entries. The visitor's next frame acknowledges them, because a visitor accepts every call. A
        // host does not wait for a running call here: that call may wait for a reply that is behind this one.
        if (connection.host && connection.queue.length >= limits.entries) break;
        connection.running++;
      }
      connection.sync = index;
      if (!entering) core["local.dispatch"]({ connection, entry: { index, ...content } });
      // Rule 4: an error in the reply to `@enter` means that the visitor is rejected, and this side's ended frame
      // passes the error on.
      else if ("error" in content) return core.end({ connection, error: content.error });
      else {
        // The visitor is accepted: the connection has opened, `@enter` is acknowledged, and `open` resolves. A payload
        // is not read. From here on, only this sender's frames are accepted (rule 19).
        connection.opened = true;
        connection.who = connection.caller.who = who;
        connection.queue.shift();
        core["local.dispatch"]({ connection, entry: { index, reply: 1 } });
      }
    }
  } finally {
    // Rule 18: a frame in return is due only in these cases. If every frame caused another one, the number of frames in
    // transit would never go down.
    const waits = connection.queue.length > 0;
    const due =
      connection.sync !== last || // this side has accepted an entry
      (queue.length > 0 && !waits) || // the entries were accepted before: this side's `sync` did not arrive
      sync === 0 || // the visitor has not accepted the reply to `@enter` (rule 5)
      (acknowledged && connection.partial) || // there is room for entries that the last frame did not carry (rule 7)
      (onlyResponds && waits); // only a frame in return can carry this side's unacknowledged entries
    if (due) core["remote.send"](connection);
  }
};

// A connection begins on this side: its record, which holds the other side as this side's actions and the application
// see it. `call` calls the other side's actions, and `close` leaves with `gone` (rule 10). Its `connection` is the id
// that the visitor created, which both sides know. It counts from 1 (rule 6), and a host picks its random index when it
// accepts the visitor. The record is not stored here, and a call through one that the state does not hold rejects with
// `gone`.
const begin: Members["begin"] = (parts, core) => {
  const { ownId, otherId, host, who } = parts;
  const connection: Connection = {
    ...parts,
    key: keyOf(ownId, otherId),
    first: 1,
    next: 1,
    sync: host ? 1 : 0, // a host begins with the visitor's `@enter` accepted
    queue: [],
    opened: false,
    ending: false,
    sending: false,
    partial: false,
    lastSeen: Date.now(),
    running: 0,
    pendingCalls: new Map(),
    caller: {
      connection: host ? otherId : ownId,
      who,
      call: (action, payload, options) => core["remote.call"]({ connection, action, payload, timeout: options?.timeout }),
      close: () => core.end({ connection, error: { code: "gone", message: "left" } }),
    },
  };
  return connection;
};

// The other side's next entry: a reply goes to `local.reply`, and a call to `local.call`.
const localDispatch: Members["local.dispatch"] = ({ connection, entry }, core) =>
  "reply" in entry ? core["local.reply"]({ connection, entry }) : core["local.call"]({ connection, entry });

// A reply from the other side settles this side's call that waits for it. A reply that names no waiting call is
// ignored (rule 17).
const localReply: Members["local.reply"] = ({ connection, entry }) => {
  const pending = connection.pendingCalls.get(entry.reply);
  if (!pending) return;
  connection.pendingCalls.delete(entry.reply);
  clearTimeout(pending.timer);
  if ("error" in entry) pending.reject(new PortalError(entry.error.code, entry.error.message));
  else if (entry.payload === UNREADABLE) pending.reject(new PortalError("failed", "the payload cannot be read"));
  else pending.resolve(entry.payload);
};

// A call from the other side. It is replied to once (rule 17), through `remote.reply`. `allow` is called first, and a
// call that is not allowed gets `denied`, whatever its name. Either side replies to `@describe`. `@enter` gets `failed`,
// and any other name that is not an action gets `unknown` (rule 14). Otherwise the action runs, and its result is queued
// once the action has ended (rule 16). While `limits.entries` other calls of a visitor run, its call gets `failed`. No
// error repeats the name of the call: the other side chooses its length, and this side holds and resends the reply until
// it is acknowledged.
const localCall: Members["local.call"] = ({ connection, entry }, core) => {
  const { ownId, host, actions, caller } = connection;
  const { index, call, payload } = entry;
  const kept = (value: unknown): void => core["remote.reply"]({ connection, entry: { reply: index, payload: value } });
  const withError = (error: Failure): void => core["remote.reply"]({ connection, entry: { reply: index, error } });
  const broken = (thrown: unknown): void => withError(errorFrom(thrown));

  // `allow` is the application's code. When it throws, the call is replied to as if its action had thrown, and the
  // error propagates to whoever passed the frame in.
  let allowed: boolean;
  try {
    allowed = !host || core.allow({ id: ownId, caller, action: call }) === true;
  } catch (thrown) {
    broken(thrown);
    throw thrown;
  }
  // It may also have ended the connection, and then nothing more happens for this call.
  if (core.state().connections.get(connection.key) !== connection) return;

  if (!allowed) return withError({ code: "denied", message: "not allowed" });
  if (call === "@describe") {
    // A host describes what it exposes under the name, and a visitor what it provided for the host to call. A visitor
    // has no name, so its description has no id. What has a type lists no actions, because its type defines them.
    const described = host ? core.state().exposed.get(ownId) : connection;
    const names = described?.type === undefined ? Object.keys(actions).map((name) => [name, {}]) : [];
    return kept({ id: host ? ownId : undefined, description: described?.description, type: described?.type, actions: Object.fromEntries(names) });
  }
  if (call === "@enter") return withError({ code: "failed", message: "already entered" });
  // No action name starts with `@`, so a reserved name that nobody knows finds nothing here either.
  if (!Object.hasOwn(actions, call)) return withError({ code: "unknown", message: "no such action" });

  // `running` includes this call.
  if (host && connection.running > (core.state().limits ?? LIMITS).entries) return withError({ code: "failed", message: "too many running calls" });
  if (payload === UNREADABLE) return withError({ code: "failed", message: "the payload cannot be read" });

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

// Queues the reply to a call from the other side, which is then no longer running. If its value cannot be packed, or is
// too long for a frame, the call is still replied to once, with `failed`. When the connection has ended, neither attempt
// queues anything.
const remoteReply: Members["remote.reply"] = (replied, core) => {
  replied.connection.running--;
  if (core["remote.enqueue"](replied) === undefined)
    core["remote.enqueue"]({ connection: replied.connection, entry: { reply: replied.entry.reply, error: { code: "failed", message: "the value cannot be packed" } } });
};

// Creates an entry of this side: it gets its index now (rules 6, 16), is copied, joins the queue, and a frame is
// scheduled. Returns the index, or nothing if nothing was queued, which happens when the connection has ended, when it
// ends here because no number is left (rule 12), or when the value cannot be packed or is too long for a frame.
const remoteEnqueue: Members["remote.enqueue"] = ({ connection, entry }, core) => {
  const { connections, limits = LIMITS } = core.state();
  if (connections.get(connection.key) !== connection) return undefined;
  const { ownId, otherId, next } = connection;
  if (next > TOP) {
    core.end({ connection, error: { code: "gone", message: "index limit reached" } });
    return undefined;
  }
  // The copy is what a frame would carry: a frame around the entry is packed and unpacked, and its first entry is
  // the copy. Later changes by the caller do not affect it, and a payload that does not come back is rejected here.
  let copy: unknown;
  let length = 0;
  try {
    const packed = core["packager.pack"]({ from: ownId, to: otherId, sync: 0, queue: [{ index: next, ...entry }] });
    length = lengthOf(packed);
    // The frame that is sent has the connection's `sync`: the largest one is 9 characters or 4 bytes longer than 0.
    if (length > limits.frame - 16) return undefined;
    const trial = core["packager.unpack"](packed);
    copy = isObject(trial) && Array.isArray(trial.queue) ? trial.queue[0] : undefined;
  } catch {
    return undefined;
  }
  const given = "payload" in entry && entry.payload !== undefined;
  if (!isObject(copy) || (given && (copy.payload === undefined || copy.payload === UNREADABLE))) return undefined;
  const queued = copy as Connection["queue"][number];
  queued[LENGTH] = length;
  connection.queue.push(queued);
  connection.next = next + 1;
  core["remote.send"](connection);
  return next;
};

// Schedules a connection's frame, which carries this side's state: its `sync` and its unacknowledged entries, or the
// oldest of them that fit in `limits.frame` (rule 7). However often it is requested before it leaves, one frame leaves,
// and never during the call, because the member that requested it may still be changing the record. A visitor that is not
// accepted yet sends `@enter` alone (rule 2). A frame that cannot be packed ends the connection with `failed`.
// With no connection given, every connection that has unacknowledged entries is asked for its frame: the core has no
// timer for resending, and an ether whose medium can lose a frame calls this from its own timer (rule 18).
const remoteSend: Members["remote.send"] = (connection, core) => {
  const { connections, limits = LIMITS } = core.state();
  if (!connection) {
    for (const one of connections.values()) if (one.queue.length > 0) core["remote.send"](one);
    return;
  }
  if (connection.sending) return;
  connection.sending = true;
  core.schedule(() => {
    connection.sending = false;
    if (connections.get(connection.key) !== connection) return;
    const { ownId, otherId, sync, queue, host, opened, link } = connection;
    // The length of each entry includes the head of a frame, so a frame with several entries is shorter than their sum.
    let room = limits.frame;
    const carried = queue.length < 2 ? queue : queue.filter((entry, position) => {
      room -= entry[LENGTH] ?? 0;
      return position === 0 || (room >= 0 && (host || opened));
    });
    connection.partial = carried.length < queue.length;
    let data: unknown;
    try {
      data = core["packager.pack"]({ from: ownId, to: otherId, sync, queue: carried });
    } catch {
      return core.end({ connection, error: { code: "failed", message: "the frame cannot be packed" } });
    }
    core["ether.send"]({ data, link });
  });
};

// Runs a function once, in a microtask. That is when frames leave.
const schedule: Members["schedule"] = (run) => queueMicrotask(run);

// Ends a connection from this side: the ended frame goes to the other side (rule 10), and the connection ends here. If
// that frame cannot be packed, none is sent, and the connection ends here all the same.
const end: Members["end"] = ({ connection, error }, core) => {
  if (core.state().connections.get(connection.key) !== connection) return;
  let data: unknown;
  try {
    data = core["packager.pack"]({ from: connection.ownId, to: connection.otherId, error });
  } catch {
    return core.forget({ connection, error });
  }
  connection.ending = true;
  core["ether.send"]({ data, link: connection.link });
  core.forget({ connection, error });
};

// The connection ends on this side: the record is removed, everything waiting is rejected, and `onClose` runs if the
// connection had opened. The other side's ended frame comes only here, so this side does not respond to it (rule 10).
// `open` waits as the call with the index 1, a visitor's `@enter`, and gets the error itself. Any other waiting call
// gets `gone`.
const forget: Members["forget"] = ({ connection, error }, core) => {
  const { connections } = core.state();
  if (connections.get(connection.key) !== connection) return;
  connections.delete(connection.key);
  for (const [index, { reject, timer }] of connection.pendingCalls) {
    clearTimeout(timer);
    reject(new PortalError(index === 1 ? error.code : "gone", error.message));
  }
  if (connection.opened) connection.onClose?.(new PortalError(error.code, error.message));
};

// Exposes actions under their fixed id, the name that visitors enter (rule 1). Throws on invalid arguments and on an
// id that is already exposed. Attaches the ether, if it is not attached, once the actions are in the state.
const expose: Members["expose"] = ({ id, actions, description, type, allow, onOpen, onClose }, core) => {
  const state = core.state();
  if (!isId(id)) throw new TypeError("an id must be 1 to 36 visible ASCII characters (! to ~)");
  if (description !== undefined && typeof description !== "string") throw new TypeError("description must be a string");
  if (type !== undefined && typeof type !== "string") throw new TypeError("type must be a string");
  for (const [name, given] of Object.entries({ allow, onOpen, onClose }))
    if (given !== undefined && typeof given !== "function") throw new TypeError(`${name} must be a function`);
  if (state.exposed.has(id)) throw new Error(`"${id}" is already exposed`);
  state.exposed.set(id, { id, actions: actionsOf(actions), description, type, allow, onOpen, onClose });
  if (!state.attached) {
    state.attached = true;
    core["ether.attach"]();
  }
};

// Calls a function with each item, also after one of these calls has thrown, and then throws the first error. `onClose`
// is the application's code, and `unexpose` and `close` must end every connection, whatever it throws.
const each = <Item>(items: Iterable<Item>, run: (item: Item) => void): void => {
  const thrown: unknown[] = [];
  for (const item of items) {
    try {
      run(item);
    } catch (error) {
      thrown.push(error);
    }
  }
  if (thrown.length > 0) throw thrown[0];
};

// Removes what is exposed under an id: nobody can enter it any more, and its visitors get the ended frame with `gone`
// (rule 10).
const unexpose: Members["unexpose"] = (id, core) => {
  const { exposed, connections } = core.state();
  exposed.delete(id);
  const visitors = [...connections.values()].filter((one) => one.host && one.ownId === id);
  each(visitors, (connection) => core.end({ connection, error: { code: "gone", message: "closed" } }));
};

// Enters a name. Returns a promise that resolves to the host's side once the visitor is accepted. A new id of 64 random
// bits (rule 1), a new connection (rule 6), and `@enter` queued as its entry 1 (rule 2): `open` waits for the reply as
// the call with that index. Invalid arguments reject, and so does a visit beyond `limits.connections`, with `failed`. A
// visitor that waits longer than `timeout` gives up: the promise rejects with `timeout`, and the ended frame leaves.
// Attaches the ether, if it is not attached, once the record is in the state and before `@enter` is queued.
const open: Members["open"] = async (target, core) => {
  const { id, actions = {}, description, type, onClose, timeout, link }: OpenOptions = typeof target === "string" ? { id: target } : target;
  if (!isId(id)) throw new TypeError("an id must be 1 to 36 visible ASCII characters (! to ~)");
  if (description !== undefined && typeof description !== "string") throw new TypeError("description must be a string");
  if (type !== undefined && typeof type !== "string") throw new TypeError("type must be a string");
  if (onClose !== undefined && typeof onClose !== "function") throw new TypeError("onClose must be a function");
  if (timeout !== undefined && !isTimeout(timeout)) throw new TypeError("timeout must be a number of milliseconds from 0 to 2147483647");
  const brought = actionsOf(actions);
  const state = core.state();
  const most = (state.limits ?? LIMITS).connections;
  if (state.connections.size >= most && [...state.connections.values()].filter((one) => !one.host).length >= most) throw new PortalError("failed", "too many visits");
  const ownId = [core.random(), core.random()].map((bits) => bits.toString(16).padStart(8, "0")).join("");
  const connection = core.begin({ ownId, otherId: id, host: false, link, who: undefined, actions: brought, description, type, onClose });
  state.connections.set(connection.key, connection);
  if (!state.attached) {
    state.attached = true;
    core["ether.attach"]();
  }
  return new Promise((resolve, reject) => {
    const giveUp = (): void => {
      reject(new PortalError("timeout", "not accepted in time"));
      core.end({ connection, error: { code: "gone", message: "gave up" } });
    };
    const timer = timeout === undefined ? undefined : setTimeout(giveUp, timeout);
    const { call, close } = connection.caller;
    connection.pendingCalls.set(1, { resolve: () => resolve({ id, call, close }), reject, timer });
    core["remote.enqueue"]({ connection, entry: { call: "@enter" } });
  });
};

// Calls an action of the other side: the entry is queued, and its reply settles the returned promise. While this side
// has `limits.entries` unacknowledged entries, or that many calls that wait for a reply, a call rejects with `failed`,
// and nothing is queued. A call that waits longer than `timeout` ends here with `timeout`, and its reply, if one comes,
// names no waiting call.
//
// A host calls no reserved name except `@describe`. The visitor's core replies to such a call itself, so it may accept
// the call only once it has room for the reply, behind the visitor's own calls. A host with `limits.entries`
// unacknowledged entries accepts none of those before its own call is acknowledged, so neither side could go on.
const remoteCall: Members["remote.call"] = ({ connection, action, payload, timeout }, core) =>
  new Promise((resolve, reject) => {
    if (typeof action !== "string" || action === "") throw new TypeError("an action name must be a non-empty string");
    if (connection.host && action.startsWith("@") && action !== "@describe") throw new TypeError(`"${action}": a host can call no name that starts with @, except @describe`);
    if (timeout !== undefined && !isTimeout(timeout)) throw new TypeError("timeout must be a number of milliseconds from 0 to 2147483647");
    const { connections, limits = LIMITS } = core.state();
    if (Math.max(connection.queue.length, connection.pendingCalls.size) >= limits.entries && connections.get(connection.key) === connection)
      throw new PortalError("failed", "too many waiting calls or replies");
    const index = core["remote.enqueue"]({ connection, entry: { call: action, payload } });
    if (connections.get(connection.key) !== connection) throw new PortalError("gone", "the connection is closed");
    if (index === undefined) throw new TypeError("the payload cannot be packed, or is longer than the frame limit");
    const giveUp = (): void => {
      connection.pendingCalls.delete(index);
      reject(new PortalError("timeout", "no reply in time"));
    };
    connection.pendingCalls.set(index, { resolve, reject, timer: timeout === undefined ? undefined : setTimeout(giveUp, timeout) });
  });

// Asks what is exposed under an id to describe itself: enters, calls `@describe`, and leaves.
const describe: Members["describe"] = async (id, core) => {
  const host = await core.open(id);
  try {
    return await host.call<Description>("@describe");
  } finally {
    host.close();
  }
};

// Removes everything that is exposed, leaves every visit, and detaches the ether, which nothing else does. The
// first `expose` or `open` after this attaches it again.
const close: Members["close"] = (_, core) => {
  const state = core.state();
  const steps = [
    () => each(state.exposed.keys(), core.unexpose),
    () => each(state.connections.values(), (connection) => core.end({ connection, error: { code: "gone", message: "left" } })),
    () => each(state.exposed.keys(), core.unexpose), // what the `onClose` of a visit has exposed
    core["ether.detach"],
    () => void (state.attached = false),
  ];
  each(steps, (step) => step());
};

// 32 unpredictable random bits, as an integer from 0 to 4294967295: for a visitor's id (rule 1) and for the index a
// host counts from (rule 3).
const random: Members["random"] = () => crypto.getRandomValues(new Uint32Array(1))[0];

// Returns whether this caller may use this action of what is exposed under this id. The `allow` that the id was
// exposed with decides, and only `true` allows. Any other value denies, also a promise, whatever it resolves to.
// Without an `allow`, no visitor is accepted, and nobody can use what is not exposed. The value is compared here, so
// that a member that wraps this one reads the decision, and again where the result is used, because a member that
// replaces this one may return any value.
const allow: Members["allow"] = ({ id, caller, action }, core) => core.state().exposed.get(id)?.allow?.(caller, action) === true;

// The core's own members, each under its name. A name with a dot is one member: the part before the dot says which
// side or which part it belongs to. `local` is what arrives for this side: a frame, and each entry in it, which is a
// call or a reply to a call of this side. `remote` is what this side sends to the other side: a call, the reply to a
// call from it, the entry that carries either, and the frame that carries the entries. The core's own `ether.detach`
// does nothing: an ether that has something to release provides its own.
export const members = {
  "local.receive": localReceive,
  begin,
  "local.dispatch": localDispatch,
  "local.reply": localReply,
  "local.call": localCall,
  "remote.reply": remoteReply,
  "remote.enqueue": remoteEnqueue,
  "remote.send": remoteSend,
  schedule,
  end,
  forget,
  expose,
  unexpose,
  open,
  "remote.call": remoteCall,
  describe,
  close,
  random,
  allow,
  "ether.detach": () => {},
} satisfies Partial<Members>;
