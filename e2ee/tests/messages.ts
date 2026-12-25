// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// Key texts, the handshake, data messages and the memory of their counters, tested against `vectors.json`, the test
// cases that every library with this encryption is tested against. The tests that each of these libraries must have are
// numbered, and a check for one of them starts with its number: 1 to 8 are here, and 9 to 23 in `sessions.ts`.
//
// The test cases are in the folder that `E2EE_VECTORS` points to, or else in `e2ee-vectors` next to this repository.
//
//   node tests/messages.ts
//   E2EE_VECTORS=/path/to/e2ee-vectors node tests/messages.ts

import { check, finish, group } from "../../core/tests/support/harness.ts";
import { keyOfText, textOfKey } from "../src/index.ts";
import {
  createReader, DATA, INITIATION, NO_SESSION, PROLOGUE, readInitiation, readResponse, RESPONSE, typeOf, writeData, writeInitiation, writeResponse, type Bytes,
} from "../src/messages.ts";
import { bytesOf, hexOf, keysOf, readVectors } from "./support/cases.ts";

type Name = "initiator" | "responder";
type Side = { staticPrivate: string; staticPublic: string; staticPublicInLink: string; ephemeralPrivate: string; ephemeralPublic: string };
/** A refused message. If the entry names the check that refuses it, the message is accepted without that check. */
type Refused = { message: string; why: string; check?: string };

const file = readVectors<
  {
    name: string;
    link: string;
    prologue: string;
    initiation: string;
    response: string;
    handshakeHash: string;
    keys: { initiatorToResponder: string; responderToInitiator: string };
    data: { from: Name; frame: string; message: string }[];
    refusedInitiations: Refused[];
    acceptedInitiations: { message: string; initiatorStatic: string; note: string }[];
    refusedResponses: Refused[];
    acceptedResponses: { message: string; note: string }[];
    refusedKeyTexts: { text: string; why: string }[];
    acceptedKeyTexts: { text: string; key: string; note: string }[];
    refusedData: ({ from: Name } & Refused)[];
    memory: { key: string; frame: string; sequences: { note: string; steps: { result: string; message: string }[] }[] };
  } & { [name in Name]: Side }
>("vectors.json");
/** The sections of the file that a test has read. */
const tested = new Set<string | symbol>();
const vectors = new Proxy(file, {
  get: (sections, name) => {
    tested.add(name);
    return Reflect.get(sections, name);
  },
});

const initiator = await keysOf(vectors.initiator.staticPrivate);
const responder = await keysOf(vectors.responder.staticPrivate);
const ephemeral = { initiator: await keysOf(vectors.initiator.ephemeralPrivate), responder: await keysOf(vectors.responder.ephemeralPrivate) };
const initiation = bytesOf(vectors.initiation);
const response = bytesOf(vectors.response);
const cipherKeyOf = (hex: string): Promise<CryptoKey> => crypto.subtle.importKey("raw", bytesOf(hex), "AES-GCM", false, ["encrypt", "decrypt"]);
const keyFrom = { initiator: await cipherKeyOf(vectors.keys.initiatorToResponder), responder: await cipherKeyOf(vectors.keys.responderToInitiator) };

/** The counter of a data message. The file also holds it as a number, but `JSON.parse` rounds most numbers above 2^53. */
const counterOf = (message: string): bigint => BigInt(`0x${message.slice(2, 18)}`);

const thrownBy = (run: () => unknown): unknown => {
  try {
    run();
  } catch (thrown) {
    return thrown;
  }
};

await group("key texts", () => {
  for (const side of [vectors.initiator, vectors.responder]) {
    check(`the text of the key ${side.staticPublicInLink}`, textOfKey(bytesOf(side.staticPublic)) === side.staticPublicInLink && hexOf(keyOfText(side.staticPublicInLink)!) === side.staticPublic);
  }
  check("the text of the responder's key is the last part of its link", vectors.link.split(".")[1] === textOfKey(responder.publicKey));
  for (const { text, key, note } of vectors.acceptedKeyTexts) {
    const read = keyOfText(text);
    check(`3: a key text is read: ${note}`, read !== undefined && hexOf(read) === key && textOfKey(read) === text);
  }
  const canonical = Array.from({ length: 30 }, (_, at) => Uint8Array.from({ length: 32 }, (_, byte) => (byte === 31 ? 0x7f : byte === at + 1 ? 0xfe : 0xff)));
  check("3: a key text is read when any one of the bytes 1 to 30 of the key is not ff", canonical.every((key) => thrownBy(() => textOfKey(key)) === undefined && keyOfText(textOfKey(key))?.join() === key.join()));
  for (const { text, why } of vectors.refusedKeyTexts) check(`3: a key text is refused: ${why}`, keyOfText(text) === undefined);
  const text = vectors.responder.staticPublicInLink;
  const noTexts = ["", "bob", text.slice(0, 41), `${text.slice(0, 42)}!`, `${text.slice(0, 42)}é`, `${text}\n`, `${text}AA`];
  check("3: a text that is not base64url is refused, and nothing is thrown", noTexts.every((one) => thrownBy(() => keyOfText(one)) === undefined && keyOfText(one) === undefined));
  const noKeys = [`${"ff".repeat(31)}7f`, `ed${"ff".repeat(30)}7f`, `${"00".repeat(31)}80`, "00".repeat(31), "00".repeat(33)];
  check("textOfKey throws a TypeError for bytes that are not a canonical key", noKeys.every((key) => thrownBy(() => textOfKey(bytesOf(key))) instanceof TypeError));
});

await group("the handshake", async () => {
  const started = (await writeInitiation(initiator, ephemeral.initiator, responder.publicKey))!;
  const read = (await readInitiation(responder, initiation))!;
  check("the test cases are for this handshake", vectors.name === "Noise_IK_25519_AESGCM_SHA256");
  check("both sides use the recorded public keys", [initiator, responder, ephemeral.initiator, ephemeral.responder].map((keys) => hexOf(keys.publicKey)).join() === [vectors.initiator.staticPublic, vectors.responder.staticPublic, vectors.initiator.ephemeralPublic, vectors.responder.ephemeralPublic].join());
  check("the prologue has the recorded bytes", hexOf(PROLOGUE) === vectors.prologue);
  check("the initiation has the recorded bytes", hexOf(started.message) === vectors.initiation);
  check("the responder reads the initiator's key in it", hexOf(read.initiator) === vectors.initiator.staticPublic);
  const written = await writeResponse(read, ephemeral.responder);
  const finished = (await readResponse(initiator, started, response))!;
  check("the response has the recorded bytes", hexOf(written.message) === vectors.response);
  check("both sides have the recorded handshake hash", hexOf(written.hash) === vectors.handshakeHash && hexOf(finished.hash) === vectors.handshakeHash);
  // The keys of a session cannot be exported, so each is compared with the recorded key by how both encrypt one frame.
  const encrypts = (key: CryptoKey): Promise<string> => writeData(key, 0, bytesOf("a0")).then(hexOf);
  const [toResponder, toInitiator] = [await encrypts(keyFrom.initiator), await encrypts(keyFrom.responder)];
  check("the initiator has the recorded keys, one for each direction", (await encrypts(finished.sendKey)) === toResponder && (await encrypts(finished.receiveKey)) === toInitiator);
  check("the responder has the same keys, for the opposite directions", (await encrypts(written.receiveKey)) === toResponder && (await encrypts(written.sendKey)) === toInitiator);
  for (const { message, initiatorStatic, note } of vectors.acceptedInitiations) {
    const accepted = await readInitiation(responder, bytesOf(message));
    check(`4: an initiation is accepted: ${note}`, typeOf(bytesOf(message)) === INITIATION && accepted !== undefined && hexOf(accepted.initiator) === initiatorStatic);
  }
  for (const { message, note } of vectors.acceptedResponses) {
    const accepted = await readResponse(initiator, started, bytesOf(message));
    check(`4: a response is accepted: ${note}`, typeOf(bytesOf(message)) === RESPONSE && accepted !== undefined);
  }
});

await group("data messages", async () => {
  for (const { from, frame, message } of vectors.data) {
    const counter = counterOf(message);
    const read = await createReader(keyFrom[from])(bytesOf(message));
    check(`the data message of the ${from} with the counter ${counter} is read`, typeOf(bytesOf(message)) === DATA && read instanceof Uint8Array && hexOf(read) === frame);
    // The counter of `writeData` is a number, which cannot represent most counters above 2^53. A session sends none.
    if (BigInt(Number(counter)) !== counter) continue;
    check(`the data message of the ${from} with the counter ${counter} is written`, hexOf(await writeData(keyFrom[from], Number(counter), bytesOf(frame))) === message);
  }
});

/** Checks that a message can be decrypted as it is, but not with any one bit changed after its type byte. */
const checkChanges = async (name: string, message: Bytes, read: (message: Bytes) => Promise<unknown>): Promise<void> => {
  const decrypted: number[] = [];
  for (let bit = 8; bit < message.length * 8; bit++) {
    const changed = message.slice();
    changed[bit >> 3] ^= 1 << (bit & 7);
    if ((await read(changed)) !== undefined) decrypted.push(bit);
  }
  const decrypts = (await read(message)) !== undefined;
  check(`1: ${name} with any one bit changed cannot be decrypted${decrypts ? "" : ": it cannot be decrypted unchanged"}${decrypted.length > 0 ? `: it was decrypted with the bits ${decrypted.join()}` : ""}`, decrypts && decrypted.length === 0);
};

// The messages are written here and not read from the test cases, so that they can be decrypted whatever the writer
// hashes.
await group("changed messages", async () => {
  const started = (await writeInitiation(initiator, ephemeral.initiator, responder.publicKey))!;
  const written = await writeResponse((await readInitiation(responder, started.message))!, ephemeral.responder);
  await checkChanges("an initiation", started.message, (message) => readInitiation(responder, message));
  await checkChanges("a response", written.message, (message) => readResponse(initiator, started, message));
  await checkChanges("a data message", await writeData(keyFrom.initiator, 0, bytesOf("a0")), (message) => createReader(keyFrom.initiator)(message));
});

await group("another prologue", async () => {
  const other = new TextEncoder().encode("portals-relay-e2ee/2");
  const { message } = (await writeInitiation(initiator, ephemeral.initiator, responder.publicKey, other))!;
  check("2: an initiation under another prologue cannot be decrypted", (await readInitiation(responder, message)) === undefined);
  check("2: it is decrypted under the same prologue", (await readInitiation(responder, message, other)) !== undefined);
});

/** Runs `work` on a platform that returns a DH result of zero where Node rejects it. */
const returningZero = async (work: () => Promise<void>): Promise<void> => {
  const { deriveBits } = crypto.subtle;
  crypto.subtle.deriveBits = (...args) =>
    deriveBits.apply(crypto.subtle, args).catch((error) => {
      if (error.name !== "OperationError") throw error;
      return new ArrayBuffer(32);
    });
  try {
    await work();
  } finally {
    crypto.subtle.deriveBits = deriveBits;
  }
};

// Each of these messages is refused by the check that its entry names. The size is checked by `typeOf`, before a message
// is read, so a message that is refused for its size is accepted here. The other checks are made when a message is
// read. The first initiation names no check, because it could not be decrypted without the check of the DH result
// either.
await group("refused handshake messages", async () => {
  const started = (await writeInitiation(initiator, ephemeral.initiator, responder.publicKey))!;
  const kinds = [
    { what: "an initiation", type: INITIATION, read: (message: Bytes) => readInitiation(responder, message), refused: vectors.refusedInitiations, checks: ["size", "zero", "authentication", "canonical", "own"] },
    { what: "a response", type: RESPONSE, read: (message: Bytes) => readResponse(initiator, started, message), refused: vectors.refusedResponses, checks: ["size", "zero", "authentication"] },
  ];
  const checkRefused = async (platform: string): Promise<void> => {
    for (const { what, type, read, refused } of kinds)
      for (const { message, why, check: name } of refused) {
        const typed = typeOf(bytesOf(message)) === type;
        const accepted = (await read(bytesOf(message))) !== undefined;
        check(`4: ${what} is refused${platform}: ${why}${typed && accepted ? ": IT WAS ACCEPTED" : ""}`, name === "size" ? !typed && accepted : typed && !accepted);
      }
  };
  await checkRefused("");
  await returningZero(() => checkRefused(", on a platform that returns a DH result of zero"));
  check("4: the recorded response can still be decrypted after the refused ones", (await readResponse(initiator, started, response)) !== undefined);
  for (const { what, refused, checks } of kinds) {
    const missing = checks.filter((name) => !refused.some((one) => one.check === name));
    check(`4: the test cases have ${what} for each check${missing.map((name) => `: none for ${name}`).join("")}`, missing.length === 0);
  }
});

/** Writes an initiation in the name of this public key. The holder of the responder's private key can do that, because
 * the DH result of the two static keys follows from either of the two private keys. */
const writeInNameOf = async (initiatorKey: Bytes): Promise<Bytes> => {
  const { deriveBits } = crypto.subtle;
  const publicKey = await crypto.subtle.importKey("raw", initiatorKey, "X25519", false, []);
  crypto.subtle.deriveBits = (algorithm, key, length) => deriveBits.call(crypto.subtle, key === responder.privateKey ? { name: "X25519", public: publicKey } : algorithm, key, length);
  try {
    return (await writeInitiation({ ...responder, publicKey: initiatorKey }, ephemeral.initiator, responder.publicKey))!.message;
  } finally {
    crypto.subtle.deriveBits = deriveBits;
  }
};

await group("initiations with a key like the responder's own", async () => {
  for (const at of [30, 31]) {
    const key = Uint8Array.from(responder.publicKey, (byte, index) => (index === at ? byte ^ 1 : byte));
    const read = await readInitiation(responder, await writeInNameOf(key));
    check(`an initiation is accepted: the static key differs from the responder's own only in byte ${at}`, read !== undefined && hexOf(read.initiator) === hexOf(key));
  }
});

await group("types and sizes", async () => {
  /** The sizes at which a payload with this type byte is not dropped, of 0 to 300 bytes and one large size. */
  const sizesOf = (type: number): number[] => [...Array(301).keys(), 65_536].filter((size) => typeOf(Uint8Array.from({ length: size }, (_, at) => (at === 0 ? type : 0))) !== undefined);
  const others = Array.from({ length: 256 }, (_, type) => type).filter((type) => ![INITIATION, RESPONSE, DATA, NO_SESSION].includes(type));
  check("5: a payload with another type byte is dropped, whatever its size", others.every((type) => sizesOf(type).length === 0));
  check("5: an initiation that does not have 97 bytes is dropped", sizesOf(INITIATION).join() === "97");
  check("5: a response that does not have 49 bytes is dropped", sizesOf(RESPONSE).join() === "49");
  check("5: a data message of less than 25 bytes is dropped", sizesOf(DATA).join() === [...Array(276).keys()].map((at) => at + 25).concat(65_536).join());
  check('5: a "no session" payload that does not have 1 byte is dropped', sizesOf(NO_SESSION).join() === "1");
});

// A data message whose entry names the authentication cannot be decrypted. Any other one is dropped by `typeOf`,
// without being decrypted, so that no "no session" payload is sent for it.
await group("refused data messages", async () => {
  for (const { from, message, why, check: name } of vectors.refusedData) {
    const bytes = bytesOf(message);
    const refused = name === "authentication" ? typeOf(bytes) === DATA && (await createReader(keyFrom[from])(bytes)) === undefined : typeOf(bytes) === undefined;
    check(`1, 5, 6: a data message is refused: ${why}`, refused);
  }
  check("1: the test cases have a data message that the authentication refuses", vectors.refusedData.some((one) => one.check === "authentication"));
  const last = vectors.refusedData.find(({ message }) => message.startsWith("03ffffffffffffffff"))!;
  check("6: the data message with the counter 2^64 - 1 is dropped for its counter alone, because it can be decrypted", typeOf(bytesOf(last.message)) === undefined && (await createReader(keyFrom[last.from])(bytesOf(last.message))) instanceof Uint8Array);
  const below = Array.from({ length: 8 }, (_, at) => bytesOf(last.message).fill(0xfe, at + 1, at + 2));
  check("6: a data message with any smaller counter is not dropped, such as 2^64 - 2", below.every((message) => typeOf(message) === DATA));
});

await group("the memory of counters", async () => {
  const key = await cipherKeyOf(vectors.memory.key);
  const resultOf = (frame: Bytes | "dropped" | undefined): string => (frame === undefined ? "not opened" : frame === "dropped" ? frame : hexOf(frame) === vectors.memory.frame ? "accepted" : "another frame");
  for (const { note, steps } of vectors.memory.sequences) {
    const read = createReader(key);
    const differing: string[] = [];
    for (const { result, message } of steps) {
      const got = resultOf(await read(bytesOf(message)));
      if (got !== result) differing.push(`the counter ${counterOf(message)} was ${got} and not ${result}`);
    }
    check(`7: the memory of counters: ${note}${differing.map((one) => `: ${one}`).join("")}`, differing.length === 0);
  }

  /** Reads data messages with these counters. A message with a counter below 0 has the counter without the sign, and
   * its last byte is changed. */
  const readAll = async (counters: number[]): Promise<string> => {
    const read = createReader(key);
    const results: string[] = [];
    for (const counter of counters) {
      const message = await writeData(key, Math.abs(counter), bytesOf(vectors.memory.frame));
      if (counter < 0) message[message.length - 1] ^= 1;
      results.push(resultOf(await read(message)));
    }
    return results.join();
  };
  const far = 2 ** 32;
  check("7: a counter that is exactly 2^32 above the highest one", (await readAll([7, 7 + far, 7 + far, 7, 7 + far - 63, 7 + far - 64])) === "accepted,accepted,dropped,dropped,accepted,dropped");
  check("7: a counter that is 2^32 + 1 below the highest one is dropped", (await readAll([7 + far, 6])) === "accepted,dropped");
  check("8: a message that cannot be decrypted does not change the memory, although its counter is far ahead", (await readAll([100, 60, -1000, 100, 60, 37, 36, 101])) === "accepted,accepted,not opened,dropped,dropped,accepted,dropped,accepted");
  check("8: a message that cannot be decrypted does not mark its counter among the 63 below the highest one: the real message is accepted", (await readAll([100, -99, 99, -60, 60, -37, 37, 37])) === "accepted,not opened,accepted,not opened,accepted,not opened,accepted,dropped");
});

const untested = Object.keys(file).filter((section) => !tested.has(section));
check(`every section of the test cases has a test${untested.map((section) => `: ${section} has none`).join("")}`, untested.length === 0);

finish();
