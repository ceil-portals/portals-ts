// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The sessions of one side. The other end of a session is a remote side, which is an address and a public key: payloads
// are sent to the address, and the key identifies the side.
//
// A session is confirmed when this side knows that the other side derived the same keys: as the initiator when it has
// decrypted the response, and as the responder when it has decrypted a data message. Only a confirmed session sends,
// passes a frame to the core and belongs to a remote side. The reason is that whoever has this side's private key can
// write an initiation in the name of any public key, but cannot derive the keys of the session that follows from it.
//
// Nothing here runs on a timer. What is past its time is forgotten at the next input, before that input is handled.

import { createKeys, equal, isCanonical, type KeyPair } from "./keys.ts";
import {
  createReader, DATA, INITIATION, NO_SESSION, NOTHING, readInitiation, readResponse, RESPONSE, typeOf, writeData, writeInitiation, writeResponse, type Bytes, type Started,
} from "./messages.ts";

/** The result of an input:
 * - `payload`: a payload to send to an address;
 * - `frame`: a frame that arrived, for the core, and the remote side that sent it;
 * - `state`: a session with this remote side has just become current, so the core should send the state of its
 *   connections with that side. */
export type Output =
  | { kind: "payload"; address: string; payload: Uint8Array }
  | { kind: "frame"; address: string; key: Uint8Array; frame: Uint8Array }
  | { kind: "state"; address: string; key: Uint8Array };

export type SessionsOptions = {
  /** This side's static key pair. Its public key identifies this side to every other side. */
  keys: KeyPair;
  /** Returns a new key pair for one initiation or one response. Default: `createKeys`. */
  ephemeral?: () => Promise<KeyPair>;
  /** Returns the wall-clock time in milliseconds. Default: `Date.now`. */
  now?: () => number;
  /** The number of data messages after which a session sends no more: an integer from 1 to 2^32. Default: 2^32. */
  maxDataMessages?: number;
};

/** Both functions resolve to the outputs, in order. Inputs are handled one at a time, in the order of the calls, also
 * when a call is made before the promise of the one before it has resolved. */
export type Sessions = {
  /** Sends a frame to a remote side. Without a session, the frame is dropped and a handshake starts. The outputs are
   * empty for a frame of more than 65,510 bytes, for a key that is not canonical, for this side's own key, and for a
   * key with which every DH result is zero. When a handshake is due and cannot start, for example because `ephemeral`
   * rejects, the frame is still sent if the current session can send it. Otherwise the call rejects. The next frame
   * tries the handshake again. */
  send(address: string, key: Uint8Array, frame: Uint8Array): Promise<Output[]>;
  /** Handles a payload that arrived from an address. */
  arrive(address: string, payload: Uint8Array): Promise<Output[]>;
};

type Session = {
  sendKey: CryptoKey;
  read: ReturnType<typeof createReader>;
  /** The number of data messages sent, which is also the counter of the next one. */
  sent: number;
  /** When this side derived the keys. */
  at: number;
  /** Whether the other side may have forgotten the session. Sending continues, and a new handshake starts. */
  doubted: boolean;
};

type RemoteSide = {
  address: string;
  key: Bytes;
  /** The confirmed session that this side sends in. */
  current?: Session;
  /** The two sessions that were current before it, the newest first. The other side may still send in them. */
  previous: Session[];
  /** The initiation that this side sent, while it waits for the response, and when it was made. */
  started?: Started & { message: Bytes; at: number };
  /** When an initiation was last sent. */
  initiatedAt: number;
  /** When the remote side began to be silent: at a data message of this side, after which none arrived. */
  silentSince: number;
  /** When the last data message was sent. It is `-Infinity` when a data message has arrived since, or a session has
   * become current, so that `silentSince` starts again at the next one. */
  sentAt: number;
};

/** An unconfirmed session, with the initiation that it comes from, the initiator's key and the response. */
type Unconfirmed = { session: Session; key: Bytes; initiation: Bytes; response: Bytes };

// The limits. Every time is in milliseconds.

/** The largest frame in bytes. Its data message has 65,535 bytes, the most that a length of 16 bits can state. */
const LARGEST_FRAME = 65_510;
/** The maximum number of remote sides. A new one replaces the one that was used longest ago. */
const REMOTE_SIDES = 256;
/** The maximum number of remote sides at one address. A new one replaces the one there that was used longest ago. */
const REMOTE_SIDES_PER_ADDRESS = 4;
/** The maximum number of unconfirmed sessions, of which each address has at most one. A new one replaces the oldest. */
const UNCONFIRMED = 64;
/** How long an unconfirmed session is held. */
const UNCONFIRMED_AGE = 30_000;
/** How long an initiation that this side sent is held, waits for its response and is sent again. */
const STARTED_AGE = 30_000;
/** The minimum time between two initiations to one remote side. */
const INITIATION_INTERVAL = 1_000;
/** The minimum time between two "no session" payloads to one address. */
const NO_SESSION_INTERVAL = 1_000;
/** The maximum number of addresses that a "no session" payload is sent to within `NO_SESSION_INTERVAL`. */
const NO_SESSION_ADDRESSES = 64;
/** How long this side sends data messages to a remote side that sends none, before it starts a new handshake. */
const SILENCE = 5_000;
/** The age of a session after which this side starts a new handshake: one hour. */
const RENEWAL_AGE = 3_600_000;
/** The age of a session after which it is forgotten: two hours. */
const SESSION_AGE = 7_200_000;
/** The maximum number of data messages that this side sends in one session. The option `maxDataMessages` can lower
 * it. */
const MAX_DATA_MESSAGES = 2 ** 32;

const newSession = ({ sendKey, receiveKey }: { sendKey: CryptoKey; receiveKey: CryptoKey }, at: number): Session => ({ sendKey, read: createReader(receiveKey), sent: 0, at, doubted: false });

/** The address and the key of a remote side, for an output. The key is a copy: the application may overwrite it. */
const idOf = ({ address, key }: RemoteSide) => ({ address, key: key.slice() });

/** The output for a frame that a remote side sent. An empty frame only confirms a session, and is not for the core. */
const frameOf = (side: RemoteSide, frame: Bytes): Output[] => (frame.length > 0 ? [{ kind: "frame", ...idOf(side), frame }] : []);

/** Creates the sessions of one side. Throws a `TypeError` if its public key is not canonical, or if `maxDataMessages`
 * is not an integer from 1 to 2^32. */
export const createSessions = ({ keys, ephemeral = createKeys, now: wallClock = Date.now, maxDataMessages = MAX_DATA_MESSAGES }: SessionsOptions): Sessions => {
  const own = { privateKey: keys.privateKey, publicKey: new Uint8Array(keys.publicKey) };
  if (!isCanonical(own.publicKey)) throw new TypeError("keys.publicKey must be the 32 bytes of an X25519 public key");
  if (!Number.isInteger(maxDataMessages) || maxDataMessages < 1 || maxDataMessages > MAX_DATA_MESSAGES) throw new TypeError("maxDataMessages must be an integer from 1 to 2^32");

  let remoteSides: RemoteSide[] = []; // in the order of their last use
  const unconfirmed = new Map<string, Unconfirmed>(); // by the initiator's address, the oldest first
  const noSessionSent = new Map<string, number>(); // when a "no session" payload was last sent, by address

  const remoteSidesAt = (address: string): RemoteSide[] => remoteSides.filter((side) => side.address === address);

  /** Returns the remote side with this address and key, or a new one, which is not held until it is used. */
  const remoteSideOf = (address: string, key: Bytes): RemoteSide =>
    remoteSidesAt(address).find((side) => equal(side.key, key)) ?? { address, key, previous: [], initiatedAt: -Infinity, silentSince: 0, sentAt: -Infinity };

  /** Marks a remote side as used, and holds it. A new one replaces the one that was used longest ago if a limit is
   * reached: the one at its address, or the one of all. */
  const use = (side: RemoteSide): void => {
    const there = remoteSidesAt(side.address);
    const replaced = there.includes(side) ? side : there.length >= REMOTE_SIDES_PER_ADDRESS ? there[0] : remoteSides.length >= REMOTE_SIDES ? remoteSides[0] : undefined;
    remoteSides = [...remoteSides.filter((one) => one !== replaced), side];
  };

  /** Makes a confirmed session the current one. */
  const confirm = (side: RemoteSide, session: Session): void => {
    if (side.current !== undefined) side.previous = [side.current, ...side.previous].slice(0, 2);
    side.current = session;
    side.sentAt = -Infinity;
  };

  /** Forgets what is past its time. */
  const forget = (now: number): void => {
    for (const side of remoteSides) {
      if (side.current !== undefined && now - side.current.at > SESSION_AGE) side.current = undefined;
      side.previous = side.previous.filter((session) => now - session.at <= SESSION_AGE);
      if (side.started !== undefined && now - side.started.at >= STARTED_AGE) side.started = undefined;
    }
    remoteSides = remoteSides.filter((side) => side.current !== undefined || side.previous.length > 0 || side.started !== undefined);
    for (const [address, { session }] of unconfirmed) if (now - session.at >= UNCONFIRMED_AGE) unconfirmed.delete(address);
    for (const [address, at] of noSessionSent) if (now - at >= NO_SESSION_INTERVAL) noSessionSent.delete(address);
  };

  /** The next data message of the current session. The silence of the remote side is counted from this message if it is
   * not being counted yet, or if this side sent nothing for `SILENCE` milliseconds: the last message before such a
   * pause is often one that needs no response. */
  const dataMessage = async (side: RemoteSide, session: Session, frame: Bytes, now: number): Promise<Output> => {
    if (now - side.sentAt >= SILENCE) side.silentSince = now;
    side.sentAt = now;
    // The counter is read and advanced here, before the crypto begins, so no other message can have the same one.
    const counter = session.sent++;
    return { kind: "payload", address: side.address, payload: await writeData(session.sendKey, counter, frame) };
  };

  const frameToSend = async (address: string, key: Bytes, frame: Bytes, now: number): Promise<Output[]> => {
    if (!isCanonical(key) || equal(key, own.publicKey) || frame.length > LARGEST_FRAME) return [];
    const side = remoteSideOf(address, key);
    const outputs: Output[] = [];
    const session = side.current !== undefined && side.current.sent < maxDataMessages ? side.current : undefined;
    if (session !== undefined) {
      outputs.push(await dataMessage(side, session, frame, now));
      if (now - side.silentSince >= SILENCE) session.doubted = true;
    }
    const renew = session === undefined || session.doubted || now - session.at > RENEWAL_AGE;
    if (renew && now - side.initiatedAt >= INITIATION_INTERVAL) {
      try {
        if (side.started === undefined) {
          const written = await writeInitiation(own, await ephemeral(), key);
          // With this key every DH result is zero, so there can be no session with it, and no remote side is held for
          // it.
          if (written === undefined) return [];
          side.started = { ...written, at: now };
        }
        side.initiatedAt = now;
        outputs.push({ kind: "payload", address, payload: side.started.message.slice() });
      } catch (error) {
        // A data message that is already encrypted is still returned. The next frame tries the handshake again.
        if (session === undefined) throw error;
      }
    }
    use(side);
    return outputs;
  };

  /** Responds to an initiation. The same initiation again gets the same response, and any other one replaces the
   * unconfirmed session of its address. No remote side changes, because anyone can send a copy of an old initiation. */
  const initiationArrived = async (address: string, message: Bytes, now: number): Promise<Output[]> => {
    let held = unconfirmed.get(address);
    if (held === undefined || !equal(held.initiation, message)) {
      const initiation = await readInitiation(own, message);
      if (initiation === undefined) return [];
      const response = await writeResponse(initiation, await ephemeral());
      held = { session: newSession(response, now), key: initiation.initiator, initiation: message, response: response.message };
      unconfirmed.delete(address);
      const [oldest] = unconfirmed.keys();
      if (unconfirmed.size >= UNCONFIRMED) unconfirmed.delete(oldest);
      unconfirmed.set(address, held);
    }
    return [{ kind: "payload", address, payload: held.response.slice() }];
  };

  /** Makes the session that this side started current. The empty data message confirms it to the other side. */
  const responseArrived = async (address: string, message: Bytes, now: number): Promise<Output[]> => {
    for (const side of remoteSidesAt(address)) {
      const response = side.started && (await readResponse(own, side.started, message));
      if (response === undefined) continue;
      const session = newSession(response, now);
      side.started = undefined;
      confirm(side, session);
      return [await dataMessage(side, session, NOTHING, now), { kind: "state", ...idOf(side) }];
    }
    return [];
  };

  const dataArrived = async (address: string, message: Bytes, now: number): Promise<Output[]> => {
    for (const side of remoteSidesAt(address)) {
      for (const session of [side.current, ...side.previous]) {
        const frame = await session?.read(message);
        if (frame === undefined) continue;
        if (frame === "dropped") return [];
        side.sentAt = -Infinity;
        use(side);
        return frameOf(side, frame);
      }
    }
    const held = unconfirmed.get(address);
    const frame = await held?.session.read(message);
    if (held !== undefined && frame instanceof Uint8Array) {
      const side = remoteSideOf(address, held.key);
      unconfirmed.delete(address);
      confirm(side, held.session);
      use(side);
      return [...frameOf(side, frame), { kind: "state", ...idOf(side) }];
    }
    if (noSessionSent.has(address) || noSessionSent.size >= NO_SESSION_ADDRESSES) return [];
    noSessionSent.set(address, now);
    return [{ kind: "payload", address, payload: Uint8Array.of(NO_SESSION) }];
  };

  const payloadArrived = async (address: string, payload: Bytes, now: number): Promise<Output[]> => {
    const type = typeOf(payload);
    if (type === INITIATION) return initiationArrived(address, payload, now);
    if (type === RESPONSE) return responseArrived(address, payload, now);
    if (type === DATA) return dataArrived(address, payload, now);
    // Anyone can send "no session", so it only starts a handshake at the next frame. Nothing is forgotten for it.
    if (type === NO_SESSION) for (const { current } of remoteSidesAt(address)) if (current !== undefined) current.doubted = true;
    return [];
  };

  let last = 0; // the wall-clock time of the last input
  let passed = 0; // the time that has passed from one input to the next, added up
  let handled: Promise<unknown> = Promise.resolve(); // resolves when every input so far is handled

  /** Handles an input when every input before it is handled. Its time is the time of the call. An input with an earlier
   * time than the one before it adds nothing to the time that passed, so a clock that is set back delays nothing. */
  const inOrder = (handle: (now: number) => Promise<Output[]>): Promise<Output[]> => {
    const time = wallClock();
    const now = (passed += Math.max(0, time - last));
    last = time;
    const outputs = handled.then(() => {
      forget(now);
      return handle(now);
    });
    handled = outputs.catch(() => {}); // an input that fails does not stop the ones after it
    return outputs;
  };

  return {
    // The arrays are copied at the call, because the application may overwrite them before the input is handled.
    // `slice` would not copy a `Buffer` of Node.
    send: async (address, key, frame) => {
      const [keyBytes, frameBytes] = [new Uint8Array(key), new Uint8Array(frame)];
      return inOrder((now) => frameToSend(address, keyBytes, frameBytes, now));
    },
    arrive: async (address, payload) => {
      const bytes = new Uint8Array(payload);
      return inOrder((now) => payloadArrived(address, bytes, now));
    },
  };
};
