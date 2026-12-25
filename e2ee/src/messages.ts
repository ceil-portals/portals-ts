// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The payloads that two sides send each other. Each starts with one type byte:
//
//   1  initiation   97 bytes               the type, an ephemeral public key (32), the initiator's static public key
//                                          encrypted (48), an empty payload encrypted (16)
//   2  response     49 bytes               the type, an ephemeral public key (32), an empty payload encrypted (16)
//   3  data         25 bytes + the frame   the type, a counter (8, big-endian), the frame encrypted (its length + 16)
//   4  no session   1 byte                 the type
//
// The initiation and the response are the two messages of the handshake `Noise_IK_25519_AESGCM_SHA256` of the Noise
// Protocol Framework, revision 34, each with its type byte in front. `mixHash`, `mixKey`, `encryptAndHash` and
// `decryptAndHash` are the framework's functions with these names, and `e`, `s`, `es`, `ss`, `ee` and `se` are its
// names for the ephemeral and static keys and for the DH results between them.
//
// All crypto is WebCrypto. Every secret key that is made here is a non-extractable `CryptoKey`, a chaining key
// included. The bytes of a secret exist only while a key is derived from them, and are then filled with zero.

import { equal, isCanonical, type KeyPair } from "./keys.ts";

/** Bytes that WebCrypto accepts: a `Uint8Array` that is not a view of shared memory. */
export type Bytes = Uint8Array<ArrayBuffer>;

/** This side's static key pair, with a public key that WebCrypto accepts. */
export type OwnKeys = KeyPair & { publicKey: Bytes };

export const INITIATION = 1, RESPONSE = 2, DATA = 3, NO_SESSION = 4;

export const NOTHING: Bytes = new Uint8Array(0);

const encoder = new TextEncoder();
/** The name of the handshake, padded with zero bytes to the 32 bytes of a hash. */
const NAME = encoder.encode("Noise_IK_25519_AESGCM_SHA256\0\0\0\0");
/** What both sides hash before a handshake. Sides with different prologues cannot decrypt each other's messages. */
export const PROLOGUE = encoder.encode("portals-relay-e2ee/1");

/** The type of a payload, or `undefined` for a payload that is dropped without being decrypted: one with another type
 * byte, one with a size that its type does not allow, or a data message with the counter 2^64 - 1, which is never
 * sent. */
export const typeOf = (payload: Bytes): number | undefined => {
  const { 0: type, length } = payload;
  if (type === INITIATION && length === 97) return type;
  if (type === RESPONSE && length === 49) return type;
  if (type === DATA && length >= 25 && payload.subarray(1, 9).some((byte) => byte < 0xff)) return type;
  if (type === NO_SESSION && length === 1) return type;
  return undefined;
};

// ── crypto ───────────────────────────────────────────────────────────────────

const concat = (...parts: ArrayLike<number>[]): Bytes => {
  const joined = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
};

/** Runs steps that read or write a message. Resolves to `undefined` if the message or a key in it is refused: the
 * steps then reject with a `DOMException` that has the name `refusal`. WebCrypto rejects with an `OperationError` for a
 * message that cannot be decrypted, and `dh` for a public key that it refuses. Any other error comes from the platform
 * or from the application's keys, and is passed on. */
const attempt = async <Value>(steps: () => Promise<Value>, refusal = "OperationError"): Promise<Value | undefined> => {
  try {
    return await steps();
  } catch (error) {
    if (error instanceof DOMException && error.name === refusal) return undefined;
    throw error;
  }
};

/** X25519. A public key is refused if the result with it is 32 zero bytes, because such a result does not depend on the
 * private key. A platform can return that result, reject it in `deriveBits` with an `OperationError`, or reject the key
 * in `importKey` with a `DataError`. */
const dh = async (privateKey: CryptoKey, publicKey: Bytes): Promise<Bytes> => {
  const imported = await attempt(() => crypto.subtle.importKey("raw", publicKey, "X25519", false, []), "DataError");
  if (imported === undefined) throw new DOMException("the public key is refused", "OperationError");
  const result = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: imported }, privateKey, 256));
  if (result.reduce((bits, byte) => bits | byte, 0) === 0) throw new DOMException("the DH result is zero", "OperationError");
  return result;
};

/** The parameters of AES-256-GCM. The nonce is four zero bytes, then the counter as 64 bits, big-endian. */
const gcm = (counter: bigint, additionalData: Bytes): AesGcmParams => {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setBigUint64(4, counter);
  return { name: "AES-GCM", iv, additionalData };
};

/** Imports a chaining key. It is only used as the key of HMAC, so it can be a `CryptoKey`. */
const chainingKeyOf = (bytes: Bytes): Promise<CryptoKey> => crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
/** Imports a key that encrypts or decrypts. */
const cipherKeyOf = (bytes: Bytes): Promise<CryptoKey> => crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);

/** The HKDF of the framework, over HMAC-SHA-256: derives two keys from a chaining key and an input. `importFirst`
 * imports the first one, and the second one is a cipher key. Every array that holds a secret, the input included, is
 * filled with zero. */
const hkdf = async (chainingKey: CryptoKey, input: Bytes, importFirst: (bytes: Bytes) => Promise<CryptoKey>): Promise<[CryptoKey, CryptoKey]> => {
  const mixed = new Uint8Array(await crypto.subtle.sign("HMAC", chainingKey, input));
  const key = await chainingKeyOf(mixed);
  const first = new Uint8Array(await crypto.subtle.sign("HMAC", key, Uint8Array.of(1)));
  const firstAndTwo = concat(first, [2]);
  const second = new Uint8Array(await crypto.subtle.sign("HMAC", key, firstAndTwo));
  const keys: [CryptoKey, CryptoKey] = [await importFirst(first), await cipherKeyOf(second)];
  for (const secret of [input, mixed, first, firstAndTwo, second]) secret.fill(0);
  return keys;
};

// ── the handshake ────────────────────────────────────────────────────────────
// The initiator writes the initiation, the responder reads it and writes the response, and the initiator reads that.
// Each side then derives the two keys of the session from the last chaining key: first the one for initiator to
// responder, then the one for responder to initiator. The published test vectors of this handshake have another
// prologue, payloads that are not empty, and the hash after the response. For them, the prologue and the payloads are
// parameters, and the functions return the payload that they read and the hash.

/** The state of a handshake: the hash of what both sides have seen, and the chaining key. */
type State = { hash: Bytes; chainingKey: CryptoKey };

/** What the initiator keeps until the response arrives. */
export type Started = { state: State; ephemeral: KeyPair };

const mixHash = async (state: State, data: Uint8Array): Promise<void> => {
  state.hash = new Uint8Array(await crypto.subtle.digest("SHA-256", concat(state.hash, data)));
};

/** Mixes a DH result into the chaining key. Returns the cipher key for the next encrypted part. No other part is
 * encrypted with that key, so its counter is always 0. */
const mixKey = async (state: State, input: Bytes): Promise<CryptoKey> => {
  const [chainingKey, cipherKey] = await hkdf(state.chainingKey, input, chainingKeyOf);
  state.chainingKey = chainingKey;
  return cipherKey;
};

const encryptAndHash = async (state: State, key: CryptoKey, plaintext: Bytes): Promise<Bytes> => {
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(gcm(0n, state.hash), key, plaintext));
  await mixHash(state, encrypted);
  return encrypted;
};

const decryptAndHash = async (state: State, key: CryptoKey, encrypted: Bytes): Promise<Bytes> => {
  const plaintext = new Uint8Array(await crypto.subtle.decrypt(gcm(0n, state.hash), key, encrypted));
  await mixHash(state, encrypted);
  return plaintext;
};

/** The state before the first message. The initiator knows the responder's static key from the start. */
const initialize = async (prologue: Bytes, responder: Bytes): Promise<State> => {
  const state = { hash: NAME, chainingKey: await chainingKeyOf(NAME) };
  await mixHash(state, prologue);
  await mixHash(state, responder);
  return state;
};

/** Writes an initiation: `-> e, es, s, ss`. Resolves to `undefined` if `dh` refuses the responder's key. */
export const writeInitiation = (keys: OwnKeys, ephemeral: KeyPair, responder: Bytes, prologue = PROLOGUE, payload = NOTHING) =>
  attempt(async () => {
    const state = await initialize(prologue, responder);
    await mixHash(state, ephemeral.publicKey);
    const es = await mixKey(state, await dh(ephemeral.privateKey, responder));
    const s = await encryptAndHash(state, es, keys.publicKey);
    const ss = await mixKey(state, await dh(keys.privateKey, responder));
    const encrypted = await encryptAndHash(state, ss, payload);
    return { message: concat([INITIATION], ephemeral.publicKey, s, encrypted), state, ephemeral };
  });

/** Reads an initiation. Resolves to `undefined` if it is refused: it cannot be decrypted, or the static key in it is
 * not canonical or is this side's own. */
export const readInitiation = (keys: OwnKeys, message: Bytes, prologue = PROLOGUE) =>
  attempt(async () => {
    const state = await initialize(prologue, keys.publicKey);
    const e = message.subarray(1, 33);
    await mixHash(state, e);
    const es = await mixKey(state, await dh(keys.privateKey, e));
    const initiator = await decryptAndHash(state, es, message.subarray(33, 81));
    const ss = await mixKey(state, await dh(keys.privateKey, initiator));
    const payload = await decryptAndHash(state, ss, message.subarray(81));
    return isCanonical(initiator) && !equal(initiator, keys.publicKey) ? { initiator, payload, state, e } : undefined;
  });

/** Writes the response to an initiation that `readInitiation` read: `<- e, ee, se`. */
export const writeResponse = async ({ initiator, state, e }: { initiator: Bytes; state: State; e: Bytes }, ephemeral: KeyPair, payload = NOTHING) => {
  await mixHash(state, ephemeral.publicKey);
  await mixKey(state, await dh(ephemeral.privateKey, e));
  const se = await mixKey(state, await dh(ephemeral.privateKey, initiator));
  const encrypted = await encryptAndHash(state, se, payload);
  const [receiveKey, sendKey] = await hkdf(state.chainingKey, NOTHING, cipherKeyOf);
  return { message: concat([RESPONSE], ephemeral.publicKey, encrypted), sendKey, receiveKey, hash: state.hash };
};

/** Reads a response to an initiation that this side sent. Resolves to `undefined` if it cannot be decrypted. The steps
 * change a copy of the state, so that another response can still be decrypted. */
export const readResponse = (keys: OwnKeys, started: Started, message: Bytes) =>
  attempt(async () => {
    const state = { ...started.state };
    const e = message.subarray(1, 33);
    await mixHash(state, e);
    await mixKey(state, await dh(started.ephemeral.privateKey, e));
    const se = await mixKey(state, await dh(keys.privateKey, e));
    const payload = await decryptAndHash(state, se, message.subarray(33));
    const [sendKey, receiveKey] = await hkdf(state.chainingKey, NOTHING, cipherKeyOf);
    return { payload, sendKey, receiveKey, hash: state.hash };
  });

// ── data messages ────────────────────────────────────────────────────────────

/** Writes a data message. A counter must never be used twice with one key. */
export const writeData = async (key: CryptoKey, counter: number, frame: Bytes): Promise<Bytes> => {
  const head = new Uint8Array(9);
  head[0] = DATA;
  new DataView(head.buffer).setBigUint64(1, BigInt(counter));
  return concat(head, new Uint8Array(await crypto.subtle.encrypt(gcm(BigInt(counter), NOTHING), key, frame)));
};

/** Creates the function that reads the data messages of one direction of a session. It resolves to the frame, or to
 * `undefined` if the message cannot be decrypted. It remembers the counters of the messages that it decrypted, and
 * resolves to `"dropped"` if the counter of a decrypted message is one of them, or is 64 or more below the highest. */
export const createReader = (key: CryptoKey) => {
  // The highest counter of a decrypted message, and 64 bits: bit n is set if the message with the counter `highest - n`
  // was decrypted.
  let highest = -1n;
  let decrypted = 0n;
  return async (message: Bytes): Promise<Bytes | "dropped" | undefined> => {
    const counter = new DataView(message.buffer, message.byteOffset).getBigUint64(1);
    const frame = await attempt(async () => new Uint8Array(await crypto.subtle.decrypt(gcm(counter, NOTHING), key, message.subarray(9))));
    // Only a decrypted message changes anything here, so only the holder of the key can move the highest counter.
    if (frame === undefined) return undefined;
    const above = counter - highest;
    if (above > 0n) {
      decrypted = above < 64n ? BigInt.asUintN(64, decrypted << above) | 1n : 1n;
      highest = counter;
      return frame;
    }
    if (above <= -64n || (decrypted >> -above) & 1n) return "dropped";
    decrypted |= 1n << -above;
    return frame;
  };
};
