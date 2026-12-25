// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The sessions, tested against `sessions.json`, the test cases that every library with this encryption is tested
// against. Each scenario is a list of steps, and a step is one input to one side: a frame to send, or a payload that
// arrived from an address. The outputs of that side must be the recorded ones, in order. The keys and the time are in
// the test cases, so every run is the same. A check for a test that each library must have starts with its number, as
// in `messages.ts`. The other checks are about what the test cases do not cover: default options, keys that differ in
// one byte, arrays that the application uses again, secrets in memory, keys that the platform refuses to import, and
// calls that fail.
//
// The test cases are in the folder that `E2EE_VECTORS` points to, or else in `e2ee-vectors` next to this repository.
//
//   node tests/sessions.ts
//   E2EE_VECTORS=/path/to/e2ee-vectors node tests/sessions.ts

import { check, finish, group, tick } from "../../core/tests/support/harness.ts";
import { createKeys, createSessions, textOfKey, type KeyPair, type Output, type Sessions, type SessionsOptions } from "../src/index.ts";
import { bytesOf, hexOf, keysOf, readVectors } from "./support/cases.ts";

declare const Buffer: { from(text: string, encoding: "hex"): Uint8Array };

/** An input or an output, with bytes as hexadecimal text. */
type Recorded = { kind: string; address: string; key?: string; frame?: string; payload?: string };
type Scenario = {
  test: number;
  name: string;
  sides: { [name: string]: { staticPrivate: string; ephemeralPrivate: string[]; limits?: { dataMessages?: number } } };
  steps: { at: number; side: string; note?: string; input: Recorded; outputs: Recorded[] }[];
};

const { scenarios } = readVectors<{ scenarios: Scenario[] }>("sessions.json");

/** Outputs as text, with every key of each, to compare them. */
const textOf = (outputs: (Output | Recorded)[]): string =>
  outputs.map((one) => Object.entries(one).sort().map(([name, value]) => `${name}=${value instanceof Uint8Array ? hexOf(value) : value}`).join(" ")).join(", ");

/** The same text for people, with only the first bytes of each array. */
const short = (text: string): string => `[${text.replace(/([0-9a-f]{12})[0-9a-f]+/g, "$1...")}]`;

type Options = {
  /** Whether each call is made when the one before it has resolved. Default: true. */
  awaited?: boolean;
  /** Whether every array is overwritten: one that is passed, right after the call, and one that is returned. */
  overwritten?: boolean;
  /** Called after each step. */
  after?: () => void;
};

/** Plays a scenario. Returns the first difference from the recorded outputs, or an empty string. */
const play = async ({ sides, steps }: Scenario, { awaited = true, overwritten = false, after }: Options = {}): Promise<string> => {
  let time = 0;
  // The sides that requested more ephemeral keys than are recorded. The error alone does not show it, because `send` can
  // resolve although `ephemeral` rejected.
  const exhausted = new Set<string>();
  const sessions: { [side: string]: Sessions } = {};
  for (const [side, { staticPrivate, ephemeralPrivate, limits }] of Object.entries(sides)) {
    const unused = [...ephemeralPrivate];
    const ephemeral = async (): Promise<KeyPair> => {
      const next = unused.shift();
      if (next !== undefined) return keysOf(next);
      exhausted.add(side);
      throw new Error("no ephemeral key is left");
    };
    const keys = await keysOf(staticPrivate);
    sessions[side] = createSessions({ keys, ephemeral, now: () => time, maxDataMessages: limits?.dataMessages });
    if (overwritten) keys.publicKey.fill(0);
  }

  const run = async (step: number): Promise<string> => {
    const { at, side, note, input, outputs } = steps[step];
    const passed = [input.key, input.frame ?? input.payload].filter((hex) => hex !== undefined).map((hex) => Buffer.from(hex, "hex"));
    time = at;
    const call = input.kind === "send" ? sessions[side].send(input.address, passed[0], passed[1]) : sessions[side].arrive(input.address, passed[0]);
    if (overwritten) for (const array of passed) array.fill(0);
    const where = `step ${step + 1} of ${side} at ${at} ms (${note ?? "no note"})`;
    const returned = await call.catch((error: Error) => error);
    if (exhausted.has(side)) return `${where} requested more ephemeral keys than are recorded`;
    if (returned instanceof Error) return `${where} rejected with: ${returned.message}`;
    const [got, expected] = [textOf(returned), textOf(outputs)];
    if (overwritten) for (const array of returned.flatMap((output) => Object.values(output))) if (array instanceof Uint8Array) array.fill(0);
    after?.();
    return got === expected ? "" : `${where} returned ${short(got)} and not ${short(expected)}`;
  };

  const results: string[] = [];
  if (awaited) for (const step of steps.keys()) results.push(await run(step));
  else results.push(...(await Promise.all(Array.from(steps.keys(), run))));
  return results.find((one) => one !== "") ?? "";
};

/** Plays every scenario. Returns the first difference of each one that has any. */
const playAll = async (options: Options): Promise<string> => {
  const differences: string[] = [];
  for (const scenario of scenarios) {
    const difference = await play(scenario, options);
    if (difference !== "") differences.push(`: scenario ${scenario.test}: ${difference}`);
  }
  return differences.join("");
};

for (const scenario of scenarios)
  await group(`${scenario.test}: ${scenario.name}`, async () => {
    const difference = await play(scenario);
    check(`${scenario.test}: ${scenario.name}, ${scenario.steps.length} steps${difference && `: ${difference}`}`, difference === "");
  });

const missing = Array.from({ length: 14 }, (_, at) => at + 9).filter((number) => !scenarios.some(({ test }) => test === number));
check(`each of the tests 9 to 22 has a scenario${missing.map((number) => `: ${number} has none`).join("")}`, missing.length === 0);

// ── two sides in one process ─────────────────────────────────────────────────

const encoder = new TextEncoder();
const decoder = new TextDecoder();

type Name = "alice" | "bob";

/** Alice and bob, each with a key pair, and with these options. `carry` passes the payloads among the outputs of one
 * side to the other side, and so on until none is left. `seen` lists the frames and the requests for the state in the
 * order in which they came. */
const pair = async (options: Partial<SessionsOptions>) => {
  const keys = { alice: await createKeys(), bob: await createKeys() };
  const sides = { alice: createSessions({ keys: keys.alice, ...options }), bob: createSessions({ keys: keys.bob, ...options }) };
  const seen: string[] = [];
  const carry = async (from: Name, outputs: Output[]): Promise<void> => {
    const to = from === "alice" ? "bob" : "alice";
    for (const output of outputs) {
      if (output.kind === "payload") await carry(to, await sides[to].arrive(from, output.payload));
      else seen.push(`${from}: ${output.kind} ${output.kind === "frame" ? decoder.decode(output.frame) : ""} of ${textOfKey(output.key) === textOfKey(keys[to].publicKey) ? to : "somebody else"}`);
    }
  };
  const send = async (from: Name, text: string): Promise<Output[]> => {
    const to = from === "alice" ? "bob" : "alice";
    return sides[from].send(to, keys[to].publicKey, encoder.encode(text));
  };
  return { keys, sides, seen, carry, send };
};

await group("the default options", async () => {
  const { keys, sides, seen, carry, send } = await pair({ ephemeral: undefined, now: undefined, maxDataMessages: undefined });
  await carry("alice", await send("alice", "one"));
  await carry("alice", await send("alice", "two"));
  await carry("bob", await send("bob", "3"));
  check("with only a key pair for each side, a handshake completes and frames arrive both ways, one of a single byte", seen.join() === "bob: state  of alice,alice: state  of bob,bob: frame two of alice,alice: frame 3 of bob");
  check("createKeys returns a new key pair each time, with a non-extractable private key", hexOf(keys.alice.publicKey) !== hexOf(keys.bob.publicKey) && Object.values(keys).every(({ privateKey, publicKey }) => !privateKey.extractable && publicKey.length === 32));
  const initiations = await Promise.all(["somewhere", "elsewhere"].map((address) => sides.alice.send(address, keys.bob.publicKey, encoder.encode("one"))));
  const ephemeral = initiations.map(([output]) => (output.kind === "payload" ? hexOf(output.payload.subarray(1, 33)) : ""));
  check("each initiation has another ephemeral key", ephemeral[0].length === 64 && ephemeral[0] !== ephemeral[1]);
});

await group("a remote side with one previous session", async () => {
  let time = 0;
  const { sides, send } = await pair({ now: () => time });
  /** Passes the payloads among the outputs of one side to the other side at this time. */
  const deliver = async (at: number, to: Name, outputs: Output[]): Promise<Output[]> => {
    time = at;
    const next: Output[] = [];
    for (const output of outputs) if (output.kind === "payload") next.push(...(await sides[to].arrive(to === "alice" ? "bob" : "alice", output.payload)));
    return next;
  };
  // Both sides start at the same time. Alice derives the keys of bob's session at 20 and those of her own at 30, and
  // bob's becomes her current one last. So the current session is the older one, and is forgotten first.
  const [fromAlice, fromBob] = [await send("alice", "dropped"), await send("bob", "dropped")];
  const toAlice = await deliver(10, "bob", fromAlice);
  const toBob = await deliver(20, "alice", fromBob);
  const emptyOfAlice = await deliver(30, "alice", toAlice);
  await deliver(50, "alice", await deliver(40, "bob", toBob));
  await deliver(50, "bob", emptyOfAlice);
  const twoHours = 7_200_000;
  time = twoHours + 5;
  const [late] = await send("bob", "late");
  const arrived = await deliver(twoHours + 25, "alice", [late]);
  check("20: a remote side is still held when all it has is one previous session: a frame in it is decrypted", textOf(arrived).includes(hexOf(encoder.encode("late"))));
});

await group("keys that differ in one byte", async () => {
  const { keys, sides } = await pair({ now: () => 0 });
  /** Whether alice starts a handshake for a frame to a side with this key, at bob's address. */
  const starts = async (key: Uint8Array): Promise<boolean> => (await sides.alice.send("bob", key, encoder.encode("dropped"))).length === 1;
  const changed = (key: Uint8Array, at: number): Uint8Array => Uint8Array.from(key, (byte, index) => (index === at ? byte ^ 1 : byte));
  // The second frame to bob starts no handshake, because the first one did in the same second.
  const [bob, own] = [keys.bob.publicKey, keys.alice.publicKey];
  const toBob = [await starts(bob), await starts(bob), await starts(changed(bob, 30)), await starts(changed(bob, 31))];
  check("two keys at one address that differ only in byte 30 or 31 are two remote sides", toBob.join() === "true,false,true,true");
  const toOwn = [await starts(own), await starts(changed(own, 30)), await starts(changed(own, 31))];
  check("a frame for a key that differs from this side's own only in byte 30 or 31 is not dropped", toOwn.join() === "false,true,true");
});

// ── calls that are not awaited ───────────────────────────────────────────────

/** Runs `work` while the first call of this WebCrypto function is 20 ms slower than the calls after it. */
const withSlowFirst = async <Value>(name: "encrypt" | "decrypt", work: () => Promise<Value>): Promise<Value> => {
  const real = crypto.subtle[name];
  let calls = 0;
  crypto.subtle[name] = async (...args) => {
    if (calls++ === 0) await tick(20);
    return real.apply(crypto.subtle, args);
  };
  try {
    return await work();
  } finally {
    crypto.subtle[name] = real;
  }
};

await group("calls that are not awaited", async () => {
  const { sides, seen, carry, send } = await pair({ now: () => 0 });
  await carry("alice", await send("alice", "dropped"));
  seen.splice(0);
  const resolved: number[] = [];
  const noting = async (call: Promise<Output[]>, at: number): Promise<Output[]> => {
    const outputs = await call;
    resolved.push(at);
    return outputs;
  };
  const sent = await withSlowFirst("encrypt", () => Promise.all(["one", "two"].map((text) => send("alice", text)).map(noting)));
  const payloads = sent.map(([output]) => (output.kind === "payload" ? output.payload : new Uint8Array()));
  check("23: two frames passed without waiting have two counters in order", payloads.map((payload) => hexOf(payload.subarray(0, 9))).join() === "030000000000000001,030000000000000002" && resolved.splice(0).join() === "0,1");

  const [one, two] = payloads;
  const arrived = await withSlowFirst("decrypt", () => Promise.all([one, one, two].map((payload) => sides.bob.arrive("alice", payload)).map(noting)));
  for (const outputs of arrived) {
    seen.push(`${outputs.length}`);
    await carry("bob", outputs);
  }
  check("23: payloads passed without waiting are handled in order: a frame, the same data message again, another frame", seen.join() === "1,bob: frame one of alice,0,1,bob: frame two of alice" && resolved.join() === "0,1,2");

  const difference = await playAll({ awaited: false });
  check(`23: every scenario has the same outputs when no call is awaited${difference}`, difference === "");
});

await group("arrays", async () => {
  const difference = await playAll({ awaited: false, overwritten: true });
  check(`an array that was passed or returned may be overwritten, the public key of createSessions included${difference}`, difference === "");
});

// ── secrets ──────────────────────────────────────────────────────────────────

await group("secrets", async () => {
  // The DH results and the outputs of HMAC are secret, and so are the bytes that become a key. What HMAC receives is a
  // DH result, an output of HMAC or a single public byte. The first chaining key is the public name of the handshake.
  const secrets: Uint8Array[] = [];
  const extractable: boolean[] = [];
  const { deriveBits, sign, importKey } = crypto.subtle;
  const keep = (bits: ArrayBuffer): ArrayBuffer => {
    secrets.push(new Uint8Array(bits));
    return bits;
  };
  crypto.subtle.deriveBits = (...args) => deriveBits.apply(crypto.subtle, args).then(keep);
  crypto.subtle.sign = (algorithm, key, data) => {
    if (data.byteLength > 1) secrets.push(data as Uint8Array);
    return sign.call(crypto.subtle, algorithm, key, data).then(keep);
  };
  crypto.subtle.importKey = ((...args: [string, Uint8Array, unknown, boolean, KeyUsage[]]) => {
    const [format, bytes, algorithm, ...rest] = args;
    if (format === "raw") {
      extractable.push(rest[0]);
      if (algorithm !== "X25519" && !decoder.decode(bytes).startsWith("Noise_IK")) secrets.push(bytes);
    }
    return (importKey as (...args: unknown[]) => Promise<CryptoKey>).apply(crypto.subtle, args);
  }) as typeof importKey;

  let count = 0;
  let left = 0;
  const after = (): void => {
    count += secrets.length;
    left += secrets.splice(0).filter((secret) => secret.some((byte) => byte !== 0)).length;
  };
  let difference = "";
  try {
    difference = await playAll({ after });
  } finally {
    Object.assign(crypto.subtle, { deriveBits, sign, importKey });
  }
  check(`the bytes of every secret are filled with zero when a call resolves: ${count} arrays, ${left} not filled${difference}`, count > 10_000 && left === 0 && difference === "");
  check("no key that the package imports is extractable", extractable.length > 1_000 && !extractable.includes(true));
});

// ── calls that fail ──────────────────────────────────────────────────────────

/** A private key without the usage `deriveBits`, which WebCrypto refuses to use. */
const { privateKey: unusable } = (await crypto.subtle.generateKey("X25519", false, ["deriveKey"])) as CryptoKeyPair;

await group("calls that fail", async () => {
  const keys = { alice: await createKeys(), bob: await createKeys() };
  const frame = encoder.encode("one");
  let calls = 0;
  const failing = createSessions({
    keys: keys.alice,
    ephemeral: async () => {
      if (calls++ === 0) throw new Error("no key pair");
      return createKeys();
    },
  });
  const [failed, next] = await Promise.allSettled([failing.send("bob", keys.bob.publicKey, frame), failing.send("bob", keys.bob.publicKey, frame)]);
  check("a call rejects with the error of ephemeral, and the next call is handled", failed.status === "rejected" && failed.reason.message === "no key pair" && next.status === "fulfilled" && next.value.length === 1);

  // A key pair that WebCrypto cannot use is not a message that is refused.
  const [refused] = await Promise.allSettled([createSessions({ keys: { ...keys.alice, privateKey: unusable } }).send("bob", keys.bob.publicKey, frame)]);
  check("a call rejects when the private key does not have the usage deriveBits", refused.status === "rejected" && refused.reason.name === "InvalidAccessError");

  /** The name of the error that `createSessions` throws with these options, or `none`. */
  const thrownWith = (options: Partial<SessionsOptions>): string => {
    try {
      createSessions({ keys: keys.alice, ...options });
      return "none";
    } catch (error) {
      return (error as Error).name;
    }
  };
  const noKeys = [new Uint8Array(0), bytesOf(`f6${"ff".repeat(30)}7f`)];
  check("createSessions throws a TypeError for a public key that is empty or not canonical", noKeys.every((publicKey) => thrownWith({ keys: { ...keys.alice, publicKey } }) === "TypeError"));
  check("createSessions accepts 1 and 2^32 as maxDataMessages", [1, 2 ** 32].every((maxDataMessages) => thrownWith({ maxDataMessages }) === "none"));
  const noLimits = [2 ** 32 + 1, 0, -1, 1.5, NaN, Infinity, "3" as unknown as number];
  check("createSessions throws a TypeError for a maxDataMessages that is above 2^32, below 1 or not an integer", noLimits.every((maxDataMessages) => thrownWith({ maxDataMessages }) === "TypeError"));
});

/** Three public keys with which every DH result is zero: 0, 1 and one of order 8. */
const refusedKeys = ["00".repeat(32), `01${"00".repeat(31)}`, "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800"];

/** Makes eight calls on a platform whose `importKey` rejects with an error of this name for the keys that `refuses`
 * selects. For each of the three keys, an initiation with this ephemeral key arrives, and a frame is sent to the key.
 * Then an unchanged initiation arrives, and a frame is sent to bob's key. Returns the number of outputs of each call,
 * or the name of the error that the call rejects with. */
const callsOn = async (name: string, refuses: (algorithm: unknown, key: Uint8Array) => boolean): Promise<string> => {
  const { keys, sides, send } = await pair({ now: () => 0 });
  const [output] = await send("alice", "dropped");
  const initiation = output.kind === "payload" ? output.payload : new Uint8Array();
  const { importKey } = crypto.subtle;
  crypto.subtle.importKey = (async (...args: [string, Uint8Array, unknown, boolean, KeyUsage[]]) => {
    if (refuses(args[2], args[1])) throw new DOMException("the key is refused", name);
    return (importKey as (...args: unknown[]) => Promise<CryptoKey>).apply(crypto.subtle, args);
  }) as typeof importKey;
  try {
    const calls = refusedKeys.map(bytesOf).flatMap((key) => {
      const changed = initiation.slice();
      changed.set(key, 1);
      return [sides.bob.arrive("alice", changed), sides.alice.send("carol", key, encoder.encode("one"))];
    });
    calls.push(sides.bob.arrive("alice", initiation), sides.alice.send("dave", keys.bob.publicKey, encoder.encode("one")));
    return (await Promise.all(calls.map((call) => call.then((outputs) => outputs.length, (error: Error) => error.name)))).join();
  } finally {
    crypto.subtle.importKey = importKey;
  }
};

await group("keys that the platform refuses to import", async () => {
  const isRefusedKey = (algorithm: unknown, key: Uint8Array): boolean => algorithm === "X25519" && refusedKeys.includes(hexOf(key));
  check("a payload with a public key that importKey rejects with a DataError is dropped, as is a frame to that key, and the next calls are handled", (await callsOn("DataError", isRefusedKey)) === `${"0,".repeat(6)}1,1`);
  check("another error of importKey for such a public key is passed on, and the next calls are handled", (await callsOn("NotSupportedError", isRefusedKey)) === `${"NotSupportedError,".repeat(6)}1,1`);
  check("a DataError of importKey for a cipher key is passed on", (await callsOn("DataError", (algorithm) => algorithm === "AES-GCM")) === `${"0,".repeat(6)}DataError,DataError`);
});

await group("a handshake that cannot start", async () => {
  let time = 0;
  let ephemeral = createKeys;
  const { sides, seen, carry, send } = await pair({ now: () => time, ephemeral: () => ephemeral(), maxDataMessages: 4 });
  /** Sends a frame of alice with this function as `ephemeral`, and carries the payloads. Returns the type of each
   * payload, with the counter of a data message, or the message of the error if the call rejects. */
  const sendWith = async (source: () => Promise<KeyPair>, text: string): Promise<string> => {
    ephemeral = source;
    const outputs = await send("alice", text).catch((error: Error) => error.message);
    if (typeof outputs === "string") return outputs;
    await carry("alice", outputs);
    return outputs.map((output) => (output.kind === "payload" ? hexOf(output.payload.subarray(0, output.payload[0] === 3 ? 9 : 1)) : output.kind)).join("+");
  };
  const reject = async (): Promise<KeyPair> => {
    throw new Error("no key pair");
  };
  const returnUnusable = async (): Promise<KeyPair> => ({ ...(await createKeys()), privateKey: unusable });
  /** Sends a frame to one more remote side at bob's address, which has at most four. */
  const addRemoteSide = async (): Promise<void> => {
    ephemeral = createKeys;
    await sides.alice.send("bob", (await createKeys()).publicKey, encoder.encode("dropped"));
  };

  await sendWith(createKeys, "dropped");
  for (let added = 0; added < 3; added++) await addRemoteSide();
  // The "no session" payload makes alice doubt the session, so a handshake is due at her next frame.
  time = 1_000;
  await sides.alice.arrive("bob", Uint8Array.of(4));
  seen.splice(0);
  const inSession = [await sendWith(reject, "one"), await sendWith(returnUnusable, "two")];
  check("a frame is sent in the current session when the handshake that is due cannot start, and no counter is skipped", inSession.join() === "030000000000000001,030000000000000002" && seen.join() === "bob: frame one of alice,bob: frame two of alice");
  // The fifth remote side at this address replaces the one that was used longest ago, which is not bob.
  await addRemoteSide();
  check("the next frame starts the handshake, and the remote side counts as used", (await sendWith(createKeys, "three")) === "030000000000000003+01");
  // The new session sends its last three data messages, and the next handshake is due.
  time = 2_000;
  for (const text of ["four", "five", "six"]) await sendWith(createKeys, text);
  const without = [await sendWith(reject, "seven"), await sendWith(createKeys, "seven"), await sendWith(createKeys, "eight")];
  check("without a session that can send, the call rejects, and the next one starts the handshake", without.join() === "no key pair,01,030000000000000001" && seen.at(-1) === "bob: frame eight of alice");
});

finish();
