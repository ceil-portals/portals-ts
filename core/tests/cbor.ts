// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// `cbor` against the bytes of the portals library in C: every frame that two programs using it, a host and a visitor,
// sent each other in one run, unpacked to frames written out by hand, and packed back to the same bytes. Then payloads
// of every kind, and what a core does with bytes that have a part it cannot read: the test acts as the ether, and
// passes a core hand-written frames as bytes.
//
//   FRAMES_OUT=frames.jsonl node tests/cbor.ts
//
// also appends every frame that a core sent to the file, one per line, as JSON text.

import { cbor, createCore, type Ether, type Extension, type Core } from "../src/index.ts";
import { check, drawn, finish, group, keep, tick, watch } from "./support/harness.ts";

const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);
const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const bytesOf = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));

/** A core over `cbor` whose ether is the test: what it sends waits in `sent`, and is recorded as JSON text. */
const node = (extend: Extension = {}) => {
  const sent: Uint8Array[] = [];
  const ether: Ether<Uint8Array> = {
    attach: () => {},
    send: ({ data }) => {
      sent.push(data);
      keep(JSON.stringify(core["packager.unpack"](data)));
    },
  };
  const core: Core = createCore({ ether, packager: cbor, extend });
  return { core, sent };
};

const { core } = node();

// ── the frames of the C library ───────────────────────────────────────────────

const V1 = "59606f76b8930dce", V2 = "a4bab82543c619ae"; // the C visitor's ids in its two visits

/** The 46 bytes of the portals paradigm's example, then every frame that two programs using the C library, a host and
 * a visitor, sent each other in one run, each once, in the order they were sent, each with the frame that it holds. */
const C_FRAMES: [string, object][] = [
  ["85006673656e736f7270336131616136653233666535343032310381518419a00303004aa16763656c7369757315", { from: "sensor", to: "3a1aa6e23fe54021", sync: 3, queue: [{ index: 40963, reply: 3, payload: { celsius: 21 } }] }],
  ["850070353936303666373662383933306463656673656e736f7200814982016640656e746572", { from: V1, to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }] }],
  ["85006673656e736f7270353936303666373662383933306463650181468319f28b0100", { from: "sensor", to: V1, sync: 1, queue: [{ index: 62091, reply: 1 }] }],
  ["850070353936303666373662383933306463656673656e736f7219f28b814c820269406465736372696265", { from: V1, to: "sensor", sync: 62091, queue: [{ index: 2, call: "@describe" }] }],
  [
    "85006673656e736f7270353936303666373662383933306463650281584f8419f28c02005847a36269646673656e736f726b6465736372697074696f6e68612073656e736f7267616374696f6e73a56472656164a0646563686fa06361736ba06462756d70a065636c6f7365a0",
    { from: "sensor", to: V1, sync: 2, queue: [{ index: 62092, reply: 2, payload: { id: "sensor", description: "a sensor", actions: { read: {}, echo: {}, ask: {}, bump: {}, close: {} } } }] },
  ],
  ["850070353936303666373662383933306463656673656e736f7219f28c814782036472656164", { from: V1, to: "sensor", sync: 62092, queue: [{ index: 3, call: "read" }] }],
  ["85006673656e736f7270353936303666373662383933306463650381518419f28d03004aa16763656c7369757315", { from: "sensor", to: V1, sync: 3, queue: [{ index: 62093, reply: 3, payload: { celsius: 21 } }] }],
  [
    "850070353936303666373662383933306463656673656e736f7219f28d81581d8304646563686f55836a68c3a96c6c6f20e29c931a00011170a1616101",
    { from: V1, to: "sensor", sync: 62093, queue: [{ index: 4, call: "echo", payload: ["héllo ✓", 70000, { a: 1 }] }] },
  ],
  [
    "85006673656e736f7270353936303666373662383933306463650481581c8419f28e040055836a68c3a96c6c6f20e29c931a00011170a1616101",
    { from: "sensor", to: V1, sync: 4, queue: [{ index: 62094, reply: 4, payload: ["héllo ✓", 70000, { a: 1 }] }] },
  ],
  ["850070353936303666373662383933306463656673656e736f7219f28e814682056361736b", { from: V1, to: "sensor", sync: 62094, queue: [{ index: 5, call: "ask" }] }],
  ["85006673656e736f7270353936303666373662383933306463650581498219f28f646e616d65", { from: "sensor", to: V1, sync: 5, queue: [{ index: 62095, call: "name" }] }],
  ["850070353936303666373662383933306463656673656e736f7219f28f8149840619f28f00426163", { from: V1, to: "sensor", sync: 62095, queue: [{ index: 6, reply: 62095, payload: "c" }] }],
  ["85006673656e736f72703539363036663736623839333064636506814f8419f2900500486768656c6c6f2063", { from: "sensor", to: V1, sync: 6, queue: [{ index: 62096, reply: 5, payload: "hello c" }] }],
  ["850070353936303666373662383933306463656673656e736f7219f2908149820766736563726574", { from: V1, to: "sensor", sync: 62096, queue: [{ index: 7, call: "secret" }] }],
  ["85006673656e736f7270353936303666373662383933306463650781468319f2910701", { from: "sensor", to: V1, sync: 7, queue: [{ index: 62097, reply: 7, error: { code: "denied" } }] }],
  ["850070353936303666373662383933306463656673656e736f7219f291814a8208676e6f7468696e67", { from: V1, to: "sensor", sync: 62097, queue: [{ index: 8, call: "nothing" }] }],
  ["85006673656e736f7270353936303666373662383933306463650881468319f2920802", { from: "sensor", to: V1, sync: 8, queue: [{ index: 62098, reply: 8, error: { code: "unknown" } }] }],
  ["850070353936303666373662383933306463656673656e736f7219f292814782096462756d70", { from: V1, to: "sensor", sync: 62098, queue: [{ index: 9, call: "bump" }] }],
  ["85006673656e736f7270353936303666373662383933306463650981488419f29309004101", { from: "sensor", to: V1, sync: 9, queue: [{ index: 62099, reply: 9, payload: 1 }] }],
  ["850070353936303666373662383933306463656673656e736f7219f2938147820a6462756d70", { from: V1, to: "sensor", sync: 62099, queue: [{ index: 10, call: "bump" }] }],
  ["85006673656e736f7270353936303666373662383933306463650a81488419f2940a004102", { from: "sensor", to: V1, sync: 10, queue: [{ index: 62100, reply: 10, payload: 2 }] }],
  ["850070353936303666373662383933306463656673656e736f7219f2948147820b6462756d70", { from: V1, to: "sensor", sync: 62100, queue: [{ index: 11, call: "bump" }] }],
  ["85006673656e736f7270353936303666373662383933306463650b81488419f2950b004103", { from: "sensor", to: V1, sync: 11, queue: [{ index: 62101, reply: 11, payload: 3 }] }],
  ["850370353936303666373662383933306463656673656e736f7204646c656674", { from: V1, to: "sensor", error: { code: "gone", message: "left" } }],
  ["850070613462616238323534336336313961656673656e736f7200814982016640656e746572", { from: V2, to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }] }],
  ["85006673656e736f7270613462616238323534336336313961650181468319349a0100", { from: "sensor", to: V2, sync: 1, queue: [{ index: 13466, reply: 1 }] }],
  ["850070613462616238323534336336313961656673656e736f7219349a8148820265636c6f7365", { from: V2, to: "sensor", sync: 13466, queue: [{ index: 2, call: "close" }] }],
  ["85006673656e736f7270613462616238323534336336313961650281468319349b0200", { from: "sensor", to: V2, sync: 2, queue: [{ index: 13467, reply: 2 }] }],
  ["85036673656e736f7270613462616238323534336336313961650466636c6f736564", { from: "sensor", to: V2, error: { code: "gone", message: "closed" } }],
  ["850070613462616238323534336336313961656673656e736f7219349b80", { from: V2, to: "sensor", sync: 13467, queue: [] }],
  ["84036673656e736f72706134626162383235343363363139616504", { from: "sensor", to: V2, error: { code: "gone" } }],
];

await group("the frames of the C library", () => {
  const read = C_FRAMES.filter(([hex, frame]) => same(core["packager.unpack"](bytesOf(hex)), frame));
  check(`the example of the paradigm and C's ${C_FRAMES.length - 1} different frames unpack to the frames written out by hand`, read.length === C_FRAMES.length);
  const written = C_FRAMES.filter(([hex, frame]) => hexOf(core["packager.pack"](frame as never) as Uint8Array) === hex);
  check("those frames, packed, are the very bytes that C wrote", written.length === C_FRAMES.length);
});

// ── CBOR written out by hand, as hex: each function returns one item ───────────

const encoder = new TextEncoder();
/** The head of an item: its major type, and a number below 65536. */
const head = (major: number, n: number): string => hexOf(new Uint8Array(n < 24 ? [(major << 5) | n] : n < 256 ? [(major << 5) | 24, n] : [(major << 5) | 25, n >> 8, n & 255]));
const uint = (n: number): string => head(0, n);
const text = (words: string): string => head(3, encoder.encode(words).length) + hexOf(encoder.encode(words));
const wrap = (hex: string): string => head(2, hex.length / 2) + hex;
const list = (...items: string[]): string => head(4, items.length) + items.join("");

// ── payloads ──────────────────────────────────────────────────────────────────

/** The frame of a call whose payload is these bytes: [0, "a", "b", 0, [<[1, "c", <payload>]>]]. */
const carrying = (payload: string): string => list(uint(0), text("a"), text("b"), uint(0), list(wrap(list(uint(1), text("c"), wrap(payload)))));
const payloadIn = (hex: string): unknown => (core["packager.unpack"](bytesOf(hex)) as { queue: { payload?: unknown }[] }).queue[0].payload;
const alike = (one: unknown, other: unknown): boolean =>
  one instanceof Uint8Array ? other instanceof Uint8Array && hexOf(one) === hexOf(other) : typeof one === "number" ? Object.is(one, other) : same(one, other);
/** The values that pack to these bytes, and unpack from them unchanged. */
const kept = (table: [unknown, string][]): unknown[] =>
  table.filter(([value, hex]) => {
    const packed = core["packager.pack"]({ from: "a", to: "b", sync: 0, queue: [{ index: 1, call: "c", payload: value }] }) as Uint8Array;
    return hexOf(packed) === carrying(hex) && alike(payloadIn(carrying(hex)), value);
  });

await group("payloads", () => {
  const wholes: [number, string][] = [
    [0, "00"], [23, "17"], [24, "1818"], [255, "18ff"], [256, "190100"], [65535, "19ffff"], [65536, "1a00010000"], [4294967295, "1affffffff"],
    [4294967296, "1b0000000100000000"], [Number.MAX_SAFE_INTEGER, "1b001fffffffffffff"], [-1, "20"], [-24, "37"], [-25, "3818"], [-256, "38ff"],
    [-257, "390100"], [-4294967296, "3affffffff"], [Number.MIN_SAFE_INTEGER, "3b001ffffffffffffe"],
  ];
  check("a whole number takes the fewest bytes, from 1 to 9, on either side of zero, and comes back", kept(wholes).length === wholes.length);
  const floats: [number, string][] = [
    [1.5, "fb3ff8000000000000"], [-0.1, "fbbfb999999999999a"], [2 ** 53, "fb4340000000000000"], [Infinity, "fb7ff0000000000000"], [NaN, "fb7ff8000000000000"],
  ];
  check("any other number is a float of 64 bits, a whole number beyond 2^53 and NaN too, and comes back", kept(floats).length === floats.length);
  const others: [unknown, string][] = [
    ["", "60"], ["grüße ☃", "6b6772c3bcc39f6520e29883"], ["😀", "64f09f9880"], ["﻿bom", "66efbbbf626f6d"], [true, "f5"], [false, "f4"], [null, "f6"],
    [[], "80"], [[1, [2, "x"], {}], "830182026178a0"], [{}, "a0"], [{ a: 1, b: [true, null] }, "a2616101616282f5f6"], [new Uint8Array(), "40"],
    [new Uint8Array([0, 1, 255]), "430001ff"], [{ bytes: new Uint8Array([7]) }, "a16562797465734107"],
  ];
  check("texts in UTF-8, true, false, null, lists, maps with text keys and bytes come back as they were", kept(others).length === others.length);

  // The bytes are read back without the hex of the checks above, which would take long for almost a megabyte.
  const pack = (payload: unknown): Uint8Array => core["packager.pack"]({ from: "a", to: "b", sync: 0, queue: [{ index: 1, call: "c", payload }] }) as Uint8Array;
  const long = [23, 24, 255, 256, 65535, 65536, 900000].map((length) => Uint8Array.from({ length }, (_, at) => at % 251));
  const back = long.map((bytes) => (core["packager.unpack"](pack(bytes)) as { queue: { payload?: unknown }[] }).queue[0].payload);
  check(
    "bytes of a length at which their head or the head of a wrapper gets longer come back as they were, and so do 900,000 of them",
    long.every((bytes, place) => back[place] instanceof Uint8Array && same(Array.from(bytes), Array.from(back[place]))),
  );
  // The string in front moves the items after it by one byte at a time, so each of them ends exactly at the end of
  // the array that `pack` writes into for one of the lengths.
  const items = [0.5, -1.25, 1e300, 23, 24, 255, 256, 65536, 4294967296, -1, "é", new Uint8Array([1, 2, 3]), [0.25], { key: 0.75 }];
  const moved = Array.from({ length: 300 }, (_, length) => ["x".repeat(length), ...items]);
  check(
    "numbers, strings, bytes, arrays and maps come back as they were at every offset in the array that pack writes into",
    moved.every((payload) => same((core["packager.unpack"](pack(payload)) as { queue: { payload?: unknown }[] }).queue[0].payload, payload)),
  );
  /** Packs this payload 20 times, and returns the shortest time in milliseconds. */
  const shortest = (payload: unknown): number =>
    Math.min(
      ...Array.from({ length: 20 }, () => {
        const start = performance.now();
        pack(payload);
        return performance.now() - start;
      }),
    );
  check("a payload of 900,000 bytes, or of a string of that length, is packed in less than 5 milliseconds", shortest(long[6]) < 5 && shortest("x".repeat(900000)) < 5);
  const numbers = Array.from({ length: 100000 }, (_, at) => at);
  const start = performance.now();
  pack(numbers);
  check("the time to pack a list grows with its length, and not with the square of it: 100,000 numbers take less than half a second", performance.now() - start < 500);

  const read: [string, unknown][] = [
    ["f93c00", 1], ["f9c400", -4], ["f90001", 2 ** -24], ["f97c00", Infinity], ["f97e00", NaN], ["fa47c35000", 100000], ["fa3fc00000", 1.5],
    ["1800", 0], ["1b0000000000000005", 5], ["1bffffffffffffffff", 2 ** 64], ["3bffffffffffffffff", -(2 ** 64)],
  ];
  check(
    "floats of 16 and 32 bits are read, and so is a whole number in more bytes than it needs, or beyond 2^53, as JSON reads it",
    read.every(([hex, value]) => alike(payloadIn(carrying(hex)), value)),
  );

  const left = payloadIn(hexOf(core["packager.pack"]({ from: "a", to: "b", sync: 0, queue: [{ index: 1, call: "c", payload: { a: 1, b: undefined } }] }) as Uint8Array));
  const proto = payloadIn(carrying("a1695f5f70726f746f5f5f01")) as object;
  check(
    'a key whose value is undefined is left out, as JSON leaves it out, and a key such as "__proto__" is a key of its own',
    same(left, { a: 1 }) && Object.hasOwn(left as object, "b") === false && Object.hasOwn(proto, "__proto__") && Object.getPrototypeOf(proto) === Object.prototype,
  );

  const refused = [[undefined], [1, , 3], () => 1, Symbol("s"), 10n, "\ud800", { ["\udc00"]: 1 }].filter((payload) => {
    try {
      core["packager.pack"]({ from: "a", to: "b", sync: 0, queue: [{ index: 1, call: "c", payload }] });
      return false;
    } catch (thrown) {
      return thrown instanceof TypeError;
    }
  });
  check("what is not plain data cannot be packed: undefined in a list, a function, a symbol, a bigint, half of a pair of surrogates", refused.length === 7);
});

// ── what a core does with a part that it cannot read ────────────────────────
// The host "sensor" counts from 50000, so the frames of the visitor that it accepted carry the sync 50000.

const VISITOR = "3a1aa6e23fe54021";
let bumps = 0;

type Sent = { sync?: number; queue?: { index: number; reply?: number; payload?: unknown }[]; error?: { code: string } };
/** What a core has sent since the last call, unpacked. */
const out = (from: { sent: Uint8Array[] }): Sent[] => from.sent.splice(0).map((data) => core["packager.unpack"](data) as Sent);
/** The code of each ended frame, and an empty string for a connection frame. */
const ended = (frames: Sent[]): string => frames.map((frame) => frame.error?.code ?? "").join();

/** Passes hand-written frames to a core, one at a time, and waits for what they trigger. */
const hand = async (to: { core: Core }, ...frames: string[]): Promise<void> => {
  for (const frame of frames) to.core["local.receive"]({ data: bytesOf(frame) });
  await tick();
};

/** A frame of the visitor to the sensor: [0, VISITOR, "sensor", sync, [entry, ...]], each entry given unwrapped. */
const visiting = (entries: string[], sync = uint(50000)): string => list(uint(0), text(VISITOR), text("sensor"), sync, list(...entries.map(wrap)));
const bump = (index: number): string => list(uint(index), text("bump"));

/** The host "sensor" with the visitor accepted. What it has sent so far is dropped, and `closed` lists how its
 * connections ended. */
const sensor = async () => {
  const s = { ...node({ random: () => 49999 }), closed: [] as string[] };
  s.core.expose({
    id: "sensor",
    actions: { bump: () => ++bumps, echo: (payload) => payload },
    allow: () => true,
    onClose: (_caller, error) => void s.closed.push(`${error.code}:${error.message}`),
  });
  await hand(s, visiting([list(uint(1), text("@enter"))], uint(0)));
  s.sent.splice(0);
  return s;
};

await group("a head that cannot be read", async () => {
  const heads = [
    visiting([bump(2)], text("50000")), // a sync that is a string
    visiting([bump(2)], "1b000000000000c350"), // 50000 in 9 bytes
    visiting([bump(2)], "39c34f"), // -50000
    list(uint(0), text(VISITOR), text("sensor"), uint(50000)), // no queue
    list(uint(0), text(VISITOR), text("sensor"), uint(50000), "a0"), // a queue that is a map
    list(uint(0), text(VISITOR), text("sensor"), uint(50000), `9f${wrap(bump(2))}ff`), // an indefinite-length queue
  ];
  bumps = 0;
  const said: string[] = [];
  for (const frame of heads) {
    const s = await sensor();
    await hand(s, frame);
    said.push(ended(out(s)));
  }
  check(
    "a sync or a queue that cannot be read ends the connection with failed, as in C: a text, 9 bytes, below zero, none, a map, a list that does not state its length",
    said.join(" ") === "failed failed failed failed failed failed" && bumps === 0,
  );
  const s = await sensor();
  await hand(s, list(uint(0), text("stranger"), text("sensor"), text("1"), list()));
  check("in a frame of a connection that the host does not know, it is answered with gone, as in C", ended(out(s)) === "gone");
});

await group("an entry that cannot be read", async () => {
  // Each is the next entry, after one that runs and before one that would run.
  const broken = [
    list(text("x"), text("bump")), // an index that is a string
    list(uint(0), text("bump")), // an index of 0
    list("1b0000000000000003", text("bump")), // an index in 9 bytes
    uint(3), // not an array
    "820364", // cut short inside its wrapper: [3, a string of 4 bytes that are not there
    list(uint(3), list()), // a second item that is neither a string nor a number
    list(uint(3), text("echo"), uint(1)), // a payload that is not wrapped
    list(uint(3), uint(1), text("x")), // a reply whose code is a string
    list(uint(3), uint(1), uint(3), wrap("00")), // an error whose message is not a string
    list(uint(3), uint(1), uint(0), text("x")), // a value that is not wrapped
  ];
  bumps = 0;
  const said: string[] = [];
  for (const entry of broken) {
    const s = await sensor();
    await hand(s, visiting([bump(2), entry, bump(4)]));
    said.push(`${ended(out(s))}:${s.closed.join()}`);
  }
  check(
    `a next entry that cannot be read ends the connection with failed, as in C, and the entry before it was taken and nothing after it: ${broken.length} kinds`,
    said.every((one) => one === "failed:failed:an entry cannot be read") && bumps === broken.length,
  );

  const s = await sensor();
  await hand(s, list(uint(0), text(VISITOR), text("sensor"), uint(50000), list(wrap(bump(2)), bump(3), wrap(bump(4)))));
  const notWrapped = ended(out(s));
  const t = await sensor();
  await hand(t, visiting([bump(2), bump(3)]).slice(0, -4));
  check(
    "an entry that is not a byte string, and one cut short with its frame, cannot be stepped over: the connection ends with failed, as in C",
    notWrapped === "failed" && ended(out(t)) === "failed" && bumps === broken.length + 2,
  );

  bumps = 0;
  const u = await sensor();
  await hand(u, visiting([list(uint(1), list()), list(uint(5), text("echo"), uint(1))]));
  const stands = out(u);
  await hand(u, visiting([bump(2)]));
  check(
    "an entry that cannot be read and is a repeat or early is skipped by its index alone, and the connection goes on, as in C",
    same(stands, [{ from: "sensor", to: VISITOR, sync: 1, queue: [] }]) && bumps === 1 && u.closed.length === 0,
  );
});

await group("a payload that cannot be read", async () => {
  // A tag, undefined, another simple value, an indefinite-length array, two values, a key that is a number, and a value
  // cut short, each in its wrapper.
  const payloads = ["c100", "f7", "f0", "9f01ff", "0102", "a10102", "8201"].map(wrap);
  bumps = 0;
  const wrong: string[] = [];
  for (const payload of payloads) {
    const s = await sensor();
    await hand(s, visiting([bump(2), list(uint(3), text("echo"), payload), bump(4)]));
    const [frame] = out(s);
    const failed = { index: 50002, reply: 3, error: { code: "failed", message: "the payload cannot be read" } };
    if (!same(frame?.queue?.[1], failed) || frame?.queue?.length !== 3 || s.closed.length > 0) wrong.push(payload);
  }
  check(`a call whose payload is wrapped, but cannot be read, is replied to with failed, and the calls around it run: ${payloads.length} kinds`, wrong.length === 0 && bumps === 2 * payloads.length);
});

await group("what is read and what is not", async () => {
  bumps = 0;
  const s = await sensor();
  await hand(s, `86${uint(0)}${text(VISITOR)}${text("sensor")}${uint(50000)}${list(wrap(list(uint(2), text("bump"), wrap("01"), text("note"))))}${text("abc")}`);
  check("items after the ones named are not read, in a frame and in an entry", bumps === 1 && out(s)[0]?.queue?.[0]?.reply === 2);

  const t = await sensor();
  await hand(t, list(uint(0), text(VISITOR), text("sensor"), uint(50000), head(4, 2) + wrap(bump(2))));
  check("a frame that carries fewer entries than it says is read as far as it goes, as in C", bumps === 2 && ended(out(t)) === "" && t.closed.length === 0);

  const u = await sensor();
  await hand(u, visiting([list(uint(2), text("echo"), wrap(""))]));
  const [reply] = out(u)[0]?.queue ?? [];
  check("a payload wrapped in no bytes is no payload", same(reply, { index: 50001, reply: 2 }) && !Object.hasOwn(reply ?? {}, "payload"));
});

await group("the ended frame", async () => {
  const endings = [
    list(uint(3), text(VISITOR), text("sensor"), uint(9), text("busy")), // a code that has no name
    list(uint(3), text(VISITOR), text("sensor"), uint(0)), // the code 0
    list(uint(3), text(VISITOR), text("sensor")), // no code
    list(uint(3), text(VISITOR), text("sensor"), uint(4), wrap("00")), // a message that is not a string
    list(uint(3), text(VISITOR), text("sensor"), text("x"), text("y")), // a code that is a string
  ];
  const closed: string[] = [];
  let answered = 0;
  for (const ending of endings) {
    const s = await sensor();
    await hand(s, visiting([]), ending);
    closed.push(...s.closed);
    answered += out(s).length;
  }
  check(
    "the ended frame ends the connection whatever it carries, and nothing answers it: as in C, a code above 5, 0, none or not a number is failed, and a message that is not text is left out",
    closed.join() === "failed:busy,failed:failed,failed:failed,gone:gone,failed:failed" && answered === 0,
  );
});

await group("a visitor", async () => {
  const visitor = () => node({ random: drawn([0x3a1aa6e2, 0x3fe54021]) });
  const toVisitor = (...entries: string[]): string => list(uint(0), text("sensor"), text(VISITOR), uint(1), list(...entries.map(wrap)));

  const v = visitor();
  const opening = watch(v.core.open("sensor"));
  await tick();
  out(v);
  await hand(v, toVisitor(list(uint(50000), uint(1), text("x"))));
  check("a reply to @enter that cannot be read ends the visit with failed, as in C: open rejects with it, and the ended frame says it", opening.code === "failed" && ended(out(v)) === "failed");

  const w = visitor();
  const entering = w.core.open("sensor");
  await tick();
  out(w);
  await hand(w, toVisitor(list(uint(7), list()), list(uint(50000), uint(1), uint(0))));
  const host = await entering;
  const asked = watch(host.call("bump"));
  await tick();
  out(w);
  await hand(w, list(uint(0), text("sensor"), text(VISITOR), uint(2), list(wrap(list(uint(50001), uint(2), uint(9), text("later"))))));
  check(
    "an entry that cannot be read before the reply to @enter is skipped, and a code above 5 in a reply is read as failed, as in C, and the connection goes on",
    asked.code === "failed" && w.core.state().connections.size === 1,
  );
  w.core.close();
});

finish();
