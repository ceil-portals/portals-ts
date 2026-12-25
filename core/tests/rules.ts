// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The rules of version 1, one by one. The test acts as the ether: it passes a core hand-written frames, and reads
// what the core sends. Frames are carried one at a time, so every run is the same. They are JSON text, and for rule 20
// also the bytes of `cbor`.
//
// The host is "sensor". Its action `bump` counts how often it ran. The numbers are fixed in advance through `random`:
// the sensor counts each connection it begins from the next of the numbers it was created with, and a visitor's two
// draws make the id VISITOR.
//
//   FRAMES_OUT=frames.jsonl node tests/rules.ts
//
// also appends every frame that a core sent to the file, one per line, as JSON text. The frames that a test writes
// directly are not among them.

import { cbor, createCore, json, PortalError, type Caller, type Connection, type Exposed, type Extension, type Core, type Frame, type Packager, type Side } from "../src/index.ts";
import { check, drawn, finish, group, keep, tick, watch } from "./support/harness.ts";

/** A frame that a core sent, read back. */
type SentError = { code: string; message?: string };
type SentEntry = { index: number; call?: string; reply?: number; payload?: unknown; error?: SentError };
type Sent = { from: string; to: string; sync?: number; queue?: SentEntry[]; error?: SentError };

/** A core, the frames it sent that nobody has carried yet, and the connections its callbacks saw open and end. */
type Node = { core: Core; sent: Sent[]; opened: string[]; closed: string[] };

const VISITOR = "3a1aa6e23fe54021";
let bumps = 0;

/** A core whose ether is the test: what it sends waits in `sent`. */
const node = (extend: Extension, packager: Packager = json): Node => {
  const sent: Sent[] = [];
  const send = ({ data }: { data: unknown }, core: Core): void => void sent.push(JSON.parse(keep(JSON.stringify(core["packager.unpack"](data)))));
  return { core: createCore({ ether: { attach: () => {}, send }, packager, extend }), sent, opened: [], closed: [] };
};

/** The host "sensor" on its own core, after a start or a restart. Each connection it begins counts from the next
 * of `starts`, then from 7. */
const sensor = (starts: number[], extra: Partial<Exposed> = {}, packager?: Packager): Node => {
  const s = node({ random: () => (starts.shift() ?? 7) - 1 }, packager);
  s.core.expose({
    id: "sensor",
    description: "a sensor",
    actions: { bump: () => ++bumps, echo: (payload) => payload },
    allow: () => true,
    onOpen: (caller) => void s.opened.push(caller.connection),
    onClose: (_caller, error) => void s.closed.push(`${error.code}:${error.message}`),
    ...extra,
  });
  return s;
};

/** A visitor whose id is always VISITOR. */
const visitor = (packager?: Packager): Node => node({ random: drawn([0x3a1aa6e2, 0x3fe54021]) }, packager);

/** What a core has sent since the last call. */
const out = (from: Node): Sent[] => from.sent.splice(0);

/** A core's only connection: its record, as stored in the state. */
const one = (from: Node): Connection => [...from.core.state().connections.values()][0];

/** Makes a core's only connection resend its frame, as an ether does over a medium that can lose a frame, and waits
 * until the frame has left. */
const sendAgain = async (from: Node): Promise<void> => {
  from.core["remote.send"](one(from));
  await tick();
};

/** Passes frames to a core on its link 1, one at a time, and waits for what they trigger. A string and bytes are passed
 * as they are. Anything else is packed as the core packs a frame. */
const carry = async (frames: unknown[], to: Node, arrival: { who?: unknown; shared?: boolean; onlyResponds?: boolean } = {}): Promise<void> => {
  for (const frame of frames) to.core["local.receive"]({ data: typeof frame === "string" || frame instanceof Uint8Array ? frame : to.core["packager.pack"](frame as Frame), link: 1, ...arrival });
  await tick();
};

/** Passes a frame to a core as an ether does, and returns the message of the error that propagated out of the core. */
const handed = (frame: unknown, to: Node): string => {
  try {
    to.core["local.receive"]({ data: JSON.stringify(frame), link: 1 });
    return "nothing";
  } catch (thrown) {
    return thrown instanceof Error ? thrown.message : String(thrown);
  }
};

/** Carries what each of two cores has sent to the other, until neither has more to send. */
const settle = async (one: Node, other: Node): Promise<void> => {
  await tick();
  while (one.sent.length + other.sent.length > 0) {
    await carry(out(one), other);
    await carry(out(other), one);
  }
};

/** The code of each frame that ends a connection, and an empty string for a connection frame. */
const ended = (frames: Sent[]): string => frames.map((frame) => frame.error?.code ?? "").join();

const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);

/** A visitor that has entered the sensor, with both sides quiet: the connection has opened, and nothing is waiting to
 * be acknowledged. `first` is the visitor's first frame. */
const entered = async (starts: number[], extra?: Partial<Exposed>, packager?: Packager) => {
  const v = visitor(packager);
  const s = sensor(starts, extra, packager);
  const opening = v.core.open({ id: "sensor", onClose: (error) => void v.closed.push(`${error.code}:${error.message}`) });
  await tick();
  const first = out(v);
  await carry(first, s);
  await settle(v, s);
  return { v, s, first, host: await opening };
};

/** A frame the visitor could send next: its entry 2 calls `bump`. */
const right = { from: VISITOR, to: "sensor", sync: 50000, queue: [{ index: 2, call: "bump" }] };

// ── ids ───────────────────────────────────────────────────────────────────────
await group("rule 1", async () => {
  const fresh = node({});
  const openings = [watch(fresh.core.open("sensor")), watch(fresh.core.open("sensor"))];
  await tick();
  const ids = out(fresh).map((frame) => frame.from);
  fresh.core.close();
  await tick();
  check(
    "rule 1: a visitor makes a new id for each connection, 16 hex digits of 64 random bits",
    ids.length === 2 && ids.every((id) => /^[0-9a-f]{16}$/.test(id)) && ids[0] !== ids[1] && openings.every((opening) => opening.code === "gone"),
  );

  const v = visitor();
  const s = sensor([50000]);
  watch(v.core.open("sensor"));
  await tick();
  const first = out(v);
  await carry(first, s);
  check("rule 1: the id is two draws of random, and the host answers under its fixed id", first[0]?.from === VISITOR && out(s)[0]?.from === "sensor");
});

// ── beginning a connection ────────────────────────────────────────────────────
await group("rule 2", async () => {
  const v = visitor();
  const opening = watch(v.core.open("sensor"));
  await tick();
  const first = out(v);
  check(
    "rule 2: a connection begins with the visitor's frame: sync 0 and one entry, @enter with the index 1",
    same(first, [{ from: VISITOR, to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }] }]),
  );
  await sendAgain(v);
  await carry([{ from: "sensor", to: VISITOR, sync: 1, queue: [{ index: 50000, call: "hello" }] }], v);
  await sendAgain(v);
  const more = out(v);
  check(
    "rule 2: until @enter is replied to, the visitor sends this frame and nothing else",
    more.length === 2 && more.every((frame) => same(frame, first[0])) && !opening.done,
  );

  // A call that is made through the members before the visitor is accepted.
  bumps = 0;
  const w = visitor();
  const s = sensor([50000]);
  const entering = w.core.open("sensor");
  const early = watch(w.core["remote.call"]({ connection: one(w), action: "bump" }));
  await tick();
  const alone = out(w);
  await carry(alone, s);
  await carry(out(s), w);
  await entering;
  const [follows] = out(w);
  await carry([follows], s);
  await settle(w, s);
  check(
    "rule 2: a call made before @enter is replied to waits behind it, and follows once the visitor is let in",
    same(alone, first) && follows?.sync === 50000 && same(follows.queue, [{ index: 2, call: "bump" }]) && early.value === 1,
  );

  const quitter = visitor();
  const giving = watch(quitter.core.open({ id: "sensor", timeout: 5 }));
  await tick(40);
  const said = out(quitter);
  check(
    "rule 2: a visitor that gives up sends the ended frame",
    same(said[1], { from: VISITOR, to: "sensor", error: { code: "gone", message: "gave up" } }) && said.length === 2 && giving.code === "timeout",
  );
});

await group("rule 3", async () => {
  bumps = 0;
  const v = visitor();
  const s = sensor([50000]);
  watch(v.core.open("sensor"));
  await tick();
  await carry(out(v), s);
  check(
    "rule 3: the host replies to @enter with a reply that carries nothing, in an entry whose index it picked at random",
    same(out(s), [{ from: "sensor", to: VISITOR, sync: 1, queue: [{ index: 50000, reply: 1 }] }]),
  );

  const picked: (number | undefined)[] = [];
  for (const bits of [65536, 4294967295]) {
    const host = node({ random: () => bits });
    host.core.expose({ id: "sensor", actions: {}, allow: () => true });
    await carry([{ from: VISITOR, to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }] }], host);
    picked.push(out(host)[0]?.queue?.[0]?.index);
  }
  check("rule 3: the index is 1 and 16 random bits, so it is from 1 to 65536", picked.join() === "1,65536");

  const w = sensor([50000]);
  const crowded = [{ index: 1, call: "@enter", payload: "x", reply: 9, error: 5 }, { index: 2, call: "bump" }, "not an entry"];
  await carry([{ from: VISITOR, to: "sensor", sync: 0, queue: crowded }], w);
  check(
    "rule 3: a first frame is a beginning by its sync and by the index and the name of its first entry: the rest is not read",
    out(w)[0]?.queue?.[0]?.index === 50000 && bumps === 0,
  );
});

await group("rule 3, not let in", async () => {
  const asked: string[] = [];
  const s = sensor([50000], {
    allow: (_caller, action) => {
      asked.push(action);
      return action !== "@enter";
    },
  });
  const v = visitor();
  const opening = watch(v.core.open("sensor"));
  const behind = watch(v.core["remote.call"]({ connection: one(v), action: "bump" }));
  await tick();
  const first = out(v);
  await carry(first, s);
  const answer = out(s);
  await carry(first, s); // the same first frame once more
  const again = out(s);
  await carry(answer, v);
  check(
    "rule 3: a visitor that is not let in is answered with the ended frame and denied, and open rejects with it",
    ended(answer) === "denied" && opening.code === "denied" && out(v).length === 0,
  );
  check("rule 3: nothing is kept, so the same first frame is asked about again", ended(again) === "denied" && asked.join() === "@enter,@enter");
  check("rule 3: a call that waited behind @enter rejects with gone: what it came to is not known", behind.code === "gone");
});

await group("rule 3, an allow that throws", async () => {
  const denied = [{ from: "sensor", to: VISITOR, error: { code: "denied", message: "not accepted" } }];
  const wrong: string[] = [];
  for (const thrown of [new Error("the accounts cannot be read"), new PortalError("failed", "later")]) {
    let asked = 0;
    const s = sensor([50000], {
      allow: () => {
        asked++;
        throw thrown;
      },
    });
    const v = visitor();
    const opening = watch(v.core.open("sensor"));
    await tick();
    const [first] = out(v);
    const left = [handed(first, s), handed(first, s)]; // the second one is asked about again, because nothing is kept
    const sent = out(s);
    await carry(sent, v);
    if (left.join() !== "nothing,nothing" || asked !== 2 || !same(sent, [...denied, ...denied]) || opening.code !== "denied" || s.core.state().connections.size > 0) wrong.push(thrown.name);
  }
  check(
    "rule 3: a visitor for which allow throws is denied, as if allow had returned false: it gets the same ended frame, nothing is kept, and the error does not propagate out of the core",
    wrong.length === 0,
  );
});

await group("rule 4", async () => {
  // An error in the reply. The host's own reply is not delivered, and an error is delivered in its place.
  const v = visitor();
  const s = sensor([50000, 300]);
  const opening = watch(v.core.open("sensor"));
  await tick();
  const first = out(v);
  await carry(first, s);
  out(s);
  await carry([{ from: "sensor", to: VISITOR, sync: 1, queue: [{ index: 50000, reply: 1, error: { code: "denied", message: "not now" } }] }], v);
  const said = out(v);
  await carry(said, s);
  await carry(first, s); // the same first frame once more, which begins a connection again only if the host dropped the connection
  check(
    "rule 4: an error in the reply to @enter means not let in: open rejects with it, and the visitor's ended frame passes it on",
    opening.code === "denied" && same(said, [{ from: VISITOR, to: "sensor", error: { code: "denied", message: "not now" } }]),
  );
  check("rule 4: and the host drops the connection", out(s)[0]?.queue?.[0]?.index === 300);

  // A payload in the reply.
  bumps = 0;
  const w = visitor();
  const t = sensor([50000]);
  const entering = w.core.open("sensor");
  await tick();
  await carry(out(w), t);
  out(t);
  await carry([{ from: "sensor", to: VISITOR, sync: 1, queue: [{ index: 50000, reply: 1, payload: "hello" }] }], w);
  const host = await entering;
  const asked = watch(host.call("bump"));
  await settle(w, t);
  check("rule 4: a payload in the reply to @enter is not read: the visitor is let in, and a call runs", host.id === "sensor" && asked.value === 1 && bumps === 1);

  // Other entries around the reply.
  const x = visitor();
  const third = watch(x.core.open("sensor"));
  await tick();
  out(x);
  const queue = [{ index: 7, call: "hello" }, { index: 8, call: "odd", reply: 1 }, { index: 40961, reply: 1 }, { index: 40962, call: "@describe" }];
  await carry([{ from: "sensor", to: VISITOR, sync: 1, queue }], x);
  const [stands] = out(x);
  check(
    "rule 4: the visitor takes the reply to @enter whatever its index, skips every entry before it unread, and counts the host's entries on from there",
    third.done && third.code === undefined && stands?.sync === 40962 && same(stands.queue, [{ index: 2, reply: 40962, payload: { actions: {} } }]),
  );
});

// ── rule 5, in four runs: a host that restarts, and frames that come late ────
await group("rule 5, a", async () => {
  // a. The host restarts, and the visitor resends its unacknowledged call.
  bumps = 0;
  const { v, s, host } = await entered([50000]);
  const asked = watch(host.call("bump"));
  await tick();
  await carry(out(v), s); // bump runs
  out(s); // its reply is lost
  const restarted = sensor([100]);
  await sendAgain(v);
  await carry(out(v), restarted);
  const answer = out(restarted);
  await carry(answer, v);
  check("rule 5: a. the host restarts and the call is said again: gone", ended(answer) === "gone" && asked.code === "gone" && v.closed.join() === "gone:no such connection");
  check("rule 5: a. bump ran once", bumps === 1);
});
await group("rule 5, b", async () => {
  // b. As in a, and a copy of the first frame arrives after the restart, before the call is resent.
  bumps = 0;
  const { v, s, host, first } = await entered([50000]);
  const asked = watch(host.call("bump"));
  await tick();
  await carry(out(v), s);
  out(s); // lost
  const restarted = sensor([100]);
  await carry(first, restarted); // it begins a connection that counts from 100
  out(restarted); // its reply goes nowhere
  await sendAgain(v);
  await carry(out(v), restarted);
  const answer = out(restarted);
  await carry(answer, v);
  check("rule 5: b. a late copy of the first frame after the restart: still gone", ended(answer) === "gone" && asked.code === "gone");
  check("rule 5: b. bump ran once", bumps === 1);
  check("rule 5: b. the connection that the late copy began never opened", restarted.opened.length === 0 && restarted.closed.length === 0);
});
await group("rule 5, c", async () => {
  // c. Enter, one call, leave. Then the same frames arrive once more.
  bumps = 0;
  const { v, s, host, first } = await entered([50000, 100]);
  const asked = watch(host.call("bump"));
  await tick();
  const call = out(v);
  await carry(call, s);
  await settle(v, s);
  host.close();
  const left = out(v);
  await carry(left, s);
  await carry([...first, ...call, ...left], s);
  check("rule 5: c. enter, call, leave, and the same frames once more: bump ran once", asked.value === 1 && bumps === 1 && ended(out(s)) === "gone");
});
await group("rule 5, d", async () => {
  // d. As in b, with nothing left to acknowledge. Then the visitor makes a new call.
  bumps = 0;
  const { v, s, host, first } = await entered([50000]);
  const one = watch(host.call("bump"));
  await settle(v, s); // the call, its reply, and the visitor acknowledges the reply: nothing is left to acknowledge
  const restarted = sensor([100]);
  await carry(first, restarted);
  out(restarted);
  const asked = watch(host.call("bump"));
  await tick();
  await carry(out(v), restarted);
  const answer = out(restarted);
  await carry(answer, v);
  check("rule 5: d. a new call after the restart and the late first frame: gone", one.value === 1 && ended(answer) === "gone" && asked.code === "gone" && bumps === 1);
});

// ── rule 5: which sync the host accepts entries from ──────────────────────────
await group("rule 5", async () => {
  const v = visitor();
  const s = sensor([50000]);
  const opening = v.core.open("sensor");
  await tick();
  await carry(out(v), s);
  await carry(out(s), v);
  await opening;
  const before = s.opened.length;
  await carry(out(v), s); // the visitor's sync is 50000: the index of the host's reply to @enter
  check("rule 5: the connection has opened when a frame first passes the test, not at the beginning", before === 0 && s.opened.join() === VISITOR);

  // The sensor has sent 50000, the reply to @enter, and 50001, the reply to one bump.
  const bumped = async () => {
    const w = await entered([50000]);
    await carry([right], w.s);
    out(w.s);
    return w.s;
  };
  const after = (sync: number) => ({ from: VISITOR, to: "sensor", sync, queue: [{ index: 3, call: "bump" }] });

  bumps = 0;
  const one = await bumped();
  await carry([after(49999)], one);
  const below = out(one);
  await carry([after(50001)], one); // a frame that the connection would have accepted
  check("rule 5: a sync below the first index is answered gone, and the connection is forgotten", ended(below) === "gone" && ended(out(one)) === "gone" && bumps === 1);

  bumps = 0;
  const two = await bumped();
  await carry([after(50002)], two);
  check("rule 5: a sync above the last index sent is answered gone", ended(out(two)) === "gone" && bumps === 1 && two.closed.join() === "gone:not this connection");

  bumps = 0;
  const three = await bumped();
  await carry([after(0)], three);
  const stands = out(three);
  const ranBefore = bumps;
  await carry([after(50001)], three);
  check(
    "rule 5: from sync 0 the host takes nothing, and answers with where it stands",
    ranBefore === 1 && same(stands, [{ from: "sensor", to: VISITOR, sync: 2, queue: [{ index: 50001, reply: 2, payload: 1 }] }]),
  );
  check("rule 5: and the connection goes on: the same entry under a right sync runs", bumps === 2);

  const four = await bumped();
  await carry([{ from: VISITOR, to: "sensor", sync: 50001, queue: [] }], four); // all of the host's entries are acknowledged
  const quiet = out(four).length;
  await carry([{ from: VISITOR, to: "sensor", sync: 0, queue: [] }], four);
  check(
    "rule 5: from sync 0 the host answers with where it stands, even when neither side has more to say",
    quiet === 0 && same(out(four), [{ from: "sensor", to: VISITOR, sync: 2, queue: [] }]),
  );
});

await group("rule 5, on a visitor", async () => {
  const ids = { from: "sensor", to: VISITOR };
  /** Passes a visitor with two unacknowledged calls, its entries 2 and 3, a frame with this `sync` and the reply to the
   * first one. Its record is read afterwards, also if the state no longer holds it. */
  const receiving = async (sync: number, queue: unknown = [{ index: 50001, reply: 2, payload: 21 }]) => {
    const { v, host } = await entered([50000]);
    const calls = [watch(host.call("bump")), watch(host.call("bump"))];
    await tick();
    out(v);
    const record = one(v);
    await carry([{ ...ids, sync, queue }], v);
    return { v, record, calls, sent: out(v) };
  };
  for (const [which, sync] of [["one above the visitor's last index", 4], ["0", 0], ["the largest number", 4294967295]] as const) {
    const { v, record, calls, sent } = await receiving(sync);
    check(
      `rule 5: a visitor ends the connection with gone at a sync of ${which}: it acknowledges and accepts nothing, its calls reject with gone, and onClose is called`,
      same(sent, [{ from: VISITOR, to: "sensor", error: { code: "gone", message: "not this connection" } }]) &&
        record.queue.length === 2 && record.sync === 50000 && calls.every(({ code }) => code === "gone") && v.closed.join() === "gone:not this connection" && v.core.state().connections.size === 0,
    );
  }
  const valid = await Promise.all([1, 2, 3].map((sync) => receiving(sync)));
  check(
    "rule 5: a visitor accepts the entries of a frame whose sync is the index of one of its own entries, from 1 to the last one",
    valid.map(({ record, calls, sent }) => `${sent[0]?.sync} ${record.queue.length} ${calls[0].value}`).join() === "50001 2 21,50001 1 21,50001 0 21",
  );
  const { sent } = await receiving(4, null);
  check("rule 5: a queue that cannot be read ends the connection with failed before the sync is tested (rule 15)", ended(sent) === "failed");

  const codes: string[] = [];
  for (const sync of [0, 2]) {
    const v = visitor();
    const opening = watch(v.core.open("sensor"));
    await tick();
    out(v);
    await carry([{ ...ids, sync, queue: [{ index: 50000, reply: 1 }] }], v);
    codes.push(`${ended(out(v))} ${opening.code} ${v.core.state().connections.size}`);
  }
  check("rule 5: before a visitor is accepted, 1 is the only valid sync: at 0 and at 2 the connection ends with gone, and open rejects with it", codes.join() === "gone gone 0,gone gone 0");
});

// ── entries ───────────────────────────────────────────────────────────────────
await group("rules 6 and 7", async () => {
  bumps = 0;
  const { v, s, host } = await entered([50000]);
  const calls = [watch(host.call("bump")), watch(host.call("bump")), watch(host.call("bump"))];
  await tick();
  const [whole] = out(v);
  check("rule 6: a visitor counts its entries from 1: @enter is 1, and its calls follow", whole?.queue?.map((entry) => entry.index).join() === "2,3,4");
  check("rule 7: a frame carries the sender's entries that are not confirmed yet, from the oldest on", whole?.sync === 50000 && whole.queue?.length === 3);
  await carry([{ ...whole, queue: whole?.queue?.slice(0, 2) }], s); // the visitor's queue, cut after two
  const [cut] = out(s);
  check("rule 7: a queue cut short is taken as far as it goes", bumps === 2 && cut?.sync === 3);
  check("rule 6: a host counts its entries on from its random number", cut?.queue?.map((entry) => entry.index).join() === "50001,50002");
  await carry([cut], v);
  const [rest] = out(v);
  await carry([rest], s);
  const [last] = out(s);
  await carry([last], v);
  check(
    "rule 7: the rest follows when the first are confirmed, and is taken",
    rest?.queue?.map((entry) => entry.index).join() === "4" && bumps === 3 && last?.sync === 4 && calls.map((call) => call.value).join() === "1,2,3",
  );
});

await group("rule 8", async () => {
  bumps = 0;
  const { v, s, host } = await entered([50000]);
  watch(host.call("bump"));
  watch(host.call("bump"));
  await tick();
  const [whole] = out(v);
  await carry([{ ...whole, queue: whole?.queue?.slice(1) }], s); // entry 3 without entry 2
  check("rule 8: an entry that is early is skipped", bumps === 0 && same(out(s), [{ from: "sensor", to: VISITOR, sync: 1, queue: [] }]));
  await carry([whole, whole], s);
  const replies = out(s);
  check(
    "rule 8: it is taken when it comes next, and a repeat is dropped: each action ran once",
    bumps === 2 && replies.length === 1 && replies[0]?.sync === 3 && replies[0].queue?.map((entry) => entry.reply).join() === "2,3",
  );
  await carry([{ ...whole, queue: [{ index: 2, call: 7 }, { index: 3, reply: "x" }] }], s);
  check("rule 8: a repeat is skipped by its index alone, even when the rest of it cannot be read", out(s).length === 0 && s.closed.length === 0 && bumps === 2);
});

await group("rule 9", async () => {
  const wrong = [
    { index: 2, call: "bump", reply: 1 }, // it calls and replies
    { index: 2, call: "bump", error: { code: "failed" } }, // a call with an error
    { index: 2, reply: 1, payload: 1, error: { code: "failed" } }, // a value and an error
  ];
  bumps = 0;
  const said: string[] = [];
  for (const entry of wrong) {
    const { s } = await entered([50000]);
    await carry([{ ...right, queue: [entry, { index: 3, call: "bump" }] }], s);
    said.push(ended(out(s)));
  }
  check(
    "rule 9: an entry that calls and replies, a call with an error, and a reply with a value and an error each end the connection with failed",
    said.join(" ") === "failed failed failed" && bumps === 0,
  );

  const { v, s, host } = await entered([50000]);
  const valued = watch(host.call("echo", null));
  const bare = watch(host.call("echo"));
  await tick();
  const [asked] = out(v);
  await carry([asked], s);
  const [answered] = out(s);
  await carry([answered], v);
  const payloads = (frame: Sent | undefined) => frame?.queue?.map((entry) => (Object.hasOwn(entry, "payload") ? JSON.stringify(entry.payload) : "none")).join();
  check(
    "rule 9: null is a value of its own, and no payload is none, in a call and in a reply",
    payloads(asked) === "null,none" && payloads(answered) === "null,none" && valued.done && valued.value === null && bare.done && bare.value === undefined,
  );
});

// ── ending a connection ───────────────────────────────────────────────────────
await group("rule 10", async () => {
  const { v, s, host } = await entered([50000]);
  host.close();
  const left = out(v);
  await carry(left, s);
  check("rule 10: leaving is the ended frame with gone", same(left, [{ from: VISITOR, to: "sensor", error: { code: "gone", message: "left" } }]));
  check("rule 10: the ended frame ends the connection for the receiver, and nothing answers it", s.closed.join() === "gone:left" && out(s).length === 0);

  const one = await entered([50000]);
  const two = await entered([50000]);
  await carry([{ from: "sensor", to: VISITOR, error: "gone" }], one.v);
  await carry([{ from: "sensor", to: VISITOR, error: { code: "gone", message: 5 } }], two.v);
  check(
    "rule 10: an ended frame whose error cannot be read ends the connection with failed, one whose message is not text ends it without the message, and nothing answers either",
    one.v.closed.join() === "failed:failed" && two.v.closed.join() === "gone:gone" && out(one.v).length + out(two.v).length === 0,
  );
});

await group("rule 11", async () => {
  const s = sensor([50000]);
  const stray = { from: "stranger", to: "elsewhere", sync: 4, queue: [{ index: 5, call: "read" }] };
  const beginning = { from: "stranger", to: "elsewhere", sync: 0, queue: [{ index: 1, call: "@enter" }] };
  await carry([stray, beginning], s, { shared: true });
  check(
    "rule 11: on a medium that other ends share, a frame of a connection it does not know gets no answer, and neither does a beginning for a name that is not exposed here",
    out(s).length === 0,
  );
  await carry([stray, beginning], s);
  check("rule 11: on a link of its own, both are answered with gone", ended(out(s)) === "gone,gone");
  await carry([{ ...stray, to: "sensor" }], s, { shared: true });
  check("rule 11: addressed to a name that is exposed here, it is answered with gone even on a shared medium", ended(out(s)) === "gone");

  const almost = [
    { from: "stranger", to: "sensor", sync: 0, queue: [{ index: 2, call: "@enter" }] },
    { from: "stranger", to: "sensor", sync: 0, queue: [{ index: 1, call: "bump" }] },
    { from: "stranger", to: "sensor", sync: 1, queue: [{ index: 1, call: "@enter" }] },
    { from: "stranger", to: "sensor", sync: 0, queue: [] },
  ];
  await carry(almost, s, { shared: true });
  check("rule 11: a first frame with another sync, another index or another name is no beginning, and is answered with gone", ended(out(s)) === "gone,gone,gone,gone");

  const inherited = ["constructor", "__proto__", "toString"].map((to) => ({ ...beginning, to }));
  await carry(inherited, s, { shared: true });
  const quiet = out(s).length;
  await carry(inherited, s);
  check(
    "rule 11: a frame to an id that a plain object would inherit, such as constructor, __proto__ or toString, is a frame to a name that is not exposed",
    quiet === 0 && ended(out(s)) === "gone,gone,gone" && s.core.state().connections.size === 0,
  );
});

await group("rule 12", async () => {
  // The host's next index is set to the largest number through the state, because counting up to it would take ages.
  bumps = 0;
  const { s } = await entered([50000]);
  one(s).next = 4294967295;
  await carry([right], s);
  const [top] = out(s);
  await carry([{ from: VISITOR, to: "sensor", sync: 4294967295, queue: [{ index: 3, call: "bump" }] }], s);
  const over = out(s);
  check("rule 12: numbers go up to 4294967295, and a side reads any number up to there", top?.queue?.[0]?.index === 4294967295 && bumps === 2);
  check(
    "rule 12: a host that would need a larger number ends the connection with gone, after the action has run",
    same(over, [{ from: "sensor", to: VISITOR, error: { code: "gone", message: "index limit reached" } }]) && s.closed.join() === "gone:index limit reached",
  );

  const w = await entered([50000]);
  one(w.v).next = 4294967295;
  const last = watch(w.host.call("bump")); // it gets the index 4294967295
  const beyond = watch(w.host.call("bump")); // it would need 4294967296
  await tick();
  check(
    "rule 12: a visitor that would need a larger number ends the connection with gone, and its calls that wait reject with gone",
    ended(out(w.v)) === "gone" && last.code === "gone" && beyond.code === "gone" && w.v.closed.join() === "gone:index limit reached",
  );
});

// ── handling unreadable input ─────────────────────────────────────────────────
await group("rule 13", async () => {
  bumps = 0;
  const { s } = await entered([50000]);
  await carry([{ ...right, error: { code: "gone", message: "left" } }], s);
  check("rule 13: a frame with both queue and error is dropped", out(s).length === 0 && bumps === 0 && s.closed.length === 0);
  await carry([{ to: "sensor", sync: 50000, queue: right.queue }, { from: VISITOR, sync: 50000, queue: right.queue }], s);
  check("rule 13: a frame that names one side only is dropped", out(s).length === 0 && bumps === 0 && s.closed.length === 0);
  const text = JSON.stringify(right);
  const none = { from: VISITOR, to: "sensor", sync: 50000 };
  const ids = [7, "", "x".repeat(37), "a b", "sensör", "a\u007f"].map((id) => ({ ...right, from: id }));
  await carry([text.slice(0, -1), [right], "null", 7, ...ids, { ...right, to: "x".repeat(37) }, none], s);
  check(
    "rule 13: data that is not JSON or not an object, an id that is not 1 to 36 visible ASCII characters, and a frame with neither queue nor error are dropped",
    out(s).length === 0 && bumps === 0,
  );
  await carry([right], s);
  check("rule 13: and the connection goes on: the same call in a right frame runs", bumps === 1);
});

await group("rule 14", async () => {
  // Unknown keys, at the top of a frame and in an entry.
  bumps = 0;
  const one = await entered([50000]);
  await carry([{ ...right, trace: "abc", queue: [{ index: 2, call: "bump", note: "x" }] }], one.s);
  check("rule 14: a key that it does not know is ignored, in a frame and in an entry", bumps === 1 && out(one.s)[0]?.queue?.[0]?.reply === 2);

  // An unknown code, in a reply and in the ended frame.
  const two = await entered([50000]);
  const asked = watch(two.host.call("bump"));
  await tick();
  out(two.v);
  const busy = { code: "busy", message: "later" };
  await carry([{ from: "sensor", to: VISITOR, sync: 2, queue: [{ index: 50001, reply: 2, error: busy }] }], two.v);
  const three = await entered([50000]);
  await carry([{ from: "sensor", to: VISITOR, error: busy }], three.v);
  check("rule 14: a code that it does not know is read as failed, in a reply and in the ended frame", asked.code === "failed" && three.v.closed.join() === "failed:later");

  // Reserved names.
  const four = await entered([50000]);
  const [ping, again, describing] = ["@ping", "@enter", "@describe"].map((name) => watch(four.host.call(name)));
  await settle(four.v, four.s);
  check("rule 14: a call to a reserved name that it does not know is replied to with unknown", ping.code === "unknown");
  check("rule 14: @enter anywhere but at the beginning is replied to with failed", again.code === "failed");
  check(
    "rule 14: @describe answers with the id, the description and one {} for each action",
    same(describing.value, { id: "sensor", description: "a sensor", actions: { bump: {}, echo: {} } }),
  );
  await carry([{ from: "sensor", to: VISITOR, sync: 4, queue: [{ index: 50004, call: "@describe" }] }], four.v);
  check(
    "a visitor replies to @describe too: with no id, and with one {} for each action that it provided, which is none here",
    same(out(four.v)[0]?.queue, [{ index: 5, reply: 50004, payload: { actions: {} } }]),
  );

  // Names that a plain object would inherit.
  const five = await entered([50000]);
  const inherited = ["constructor", "__proto__", "toString", "hasOwnProperty"].map((name) => watch(five.host.call(name)));
  await settle(five.v, five.s);
  check(
    "rule 14: an action name that a plain object would inherit, such as constructor, __proto__ or toString, is unknown",
    inherited.every((reply) => reply.code === "unknown"),
  );
});

await group("a host's calls to reserved names", async () => {
  const { v, s } = await entered([50000]);
  const { caller, next, pendingCalls } = one(s);
  const refused = ["@", "@enter", "@ping"].map((name) => watch(caller.call(name)));
  await tick();
  check(
    "a host's call to a name that starts with @ rejects with a TypeError, and nothing is queued or sent",
    refused.every(({ code }) => code === "TypeError") && one(s).next === next && pendingCalls.size === 0 && out(s).length === 0,
  );
  const described = watch(caller.call("@describe"));
  await settle(v, s);
  check("a host's call to @describe is sent, and the visitor replies to it", same(described.value, { actions: {} }));
});

await group("a call to an empty name", async () => {
  const { v, s, host } = await entered([50000]);
  const sides = [one(v), one(s)];
  const next = sides.map((side) => side.next);
  const refused = [watch(host.call("")), watch(one(s).caller.call(""))];
  await tick();
  check(
    "a call to an action with an empty name rejects with a TypeError, from a visitor and from a host, and nothing is queued or sent",
    refused.every(({ code }) => code === "TypeError") && sides.every((side, place) => side.next === next[place] && side.pendingCalls.size === 0) && out(v).length + out(s).length === 0,
  );
});

await group("rule 15", async () => {
  bumps = 0;
  const { s } = await entered([50000]);
  await carry([{ ...right, queue: [{ index: 2, call: "bump" }, { index: 3 }, { index: 4, call: "bump" }] }], s);
  check("rule 15: a next entry that cannot be read ends the connection with failed", ended(out(s)) === "failed" && s.closed.join() === "failed:an entry cannot be read");
  check("rule 15: the entry before it was taken, and nothing after it", bumps === 1);

  const heads = [
    { ...right, sync: "50000" }, // a sync that is not a number
    { ...right, sync: 4294967296 }, // a number above the largest
    { ...right, sync: 50000.5 }, // a number that is not an integer
    { ...right, sync: -1 },
    { ...right, sync: null },
    { from: VISITOR, to: "sensor", queue: right.queue }, // no sync
    { ...right, queue: { index: 2, call: "bump" } }, // a queue that is not an array
    { ...right, queue: null },
  ];
  bumps = 0;
  const said: string[] = [];
  for (const head of heads) {
    const w = await entered([50000]);
    await carry([head], w.s);
    said.push(ended(out(w.s)));
  }
  check(
    "rule 15: a sync that is not a whole number from 0 to 4294967295, or a queue that is not a list, ends the connection with failed",
    said.length === 8 && said.every((codes) => codes === "failed") && bumps === 0,
  );

  const broken = [
    "bump", // not an object, so it has no index
    null,
    { index: "2", call: "bump" }, // an index that is not a number
    { index: 0, call: "bump" }, // an index below 1
    { index: 4294967296, call: "bump" }, // an index above the largest
    { index: 2.5, call: "bump" },
    { index: 2 }, // neither a call nor a reply
    { index: 2, call: 7 }, // a name that is not a string
    { index: 2, call: "" }, // a name that is empty
    { index: 2, reply: "1" }, // a reply that is not a number
    { index: 2, reply: 0 }, // a reply below 1
    { index: 2, reply: 1, error: "failed" }, // an error that is not an object
    { index: 2, reply: 1, error: { code: "failed", message: 7 } }, // a message that is not a string
  ];
  bumps = 0;
  const codes: string[] = [];
  for (const entry of broken) {
    const w = await entered([50000]);
    await carry([{ ...right, queue: [entry, { index: 3, call: "bump" }] }], w.s);
    codes.push(ended(out(w.s)));
  }
  check(
    "rule 15: an entry that cannot be read ends the connection with failed: not an object, an index, a name or a reply of the wrong kind, an error that is not an object, a message that is not text",
    codes.length === 13 && codes.every((code) => code === "failed") && bumps === 0,
  );

  // Early entries, each of a kind that ends the connection when it is the next one. Entry 2 is the next one.
  bumps = 0;
  const early = await entered([50000]);
  await carry([{ ...right, queue: [{ index: 3, call: 7 }, { index: 4, reply: "x" }, { index: 5 }] }], early.s);
  const stands = out(early.s);
  await carry([right], early.s);
  check(
    "rule 15: an early entry is skipped by its index alone, even when the rest of it cannot be read, and the connection goes on",
    same(stands, [{ from: "sensor", to: VISITOR, sync: 1, queue: [] }]) && early.s.closed.length === 0 && bumps === 1,
  );
});

// ── obligations of each side ──────────────────────────────────────────────────
await group("rule 16", async () => {
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms, ms));
  const { v, s, host } = await entered([50000], { actions: { wait } });
  const slow = watch(host.call("wait", 30));
  const fast = watch(host.call("wait", 3));
  await tick();
  const [calls] = out(v);
  await carry([calls], s);
  const confirmed = out(s);
  await tick(60);
  const answers = out(s);
  await carry(answers, v);
  check("rule 16: a call gets its index when it is made", calls?.queue?.map((entry) => `${entry.index}:${entry.payload}`).join() === "2:30,3:3");
  check("rule 16: while an action has not ended, the host's frame only confirms its call", same(confirmed, [{ from: "sensor", to: VISITOR, sync: 3, queue: [] }]));
  check(
    "rule 16: a reply gets its index when its action has ended, so replies need not follow the order of their calls",
    answers.at(-1)?.queue?.map((entry) => `${entry.index}:${entry.reply}`).join() === "50001:3,50002:2" && slow.value === 30 && fast.value === 3,
  );
});

await group("rule 17", async () => {
  bumps = 0;
  const { v, s, host } = await entered([50000]);
  const asked = watch(host.call("bump"));
  await tick();
  const [call] = out(v);
  await carry([call, call, call], s);
  const frames = out(s);
  check(
    "rule 17: a call that is taken is replied to once, however often it arrives",
    bumps === 1 && frames.length === 1 && same(frames[0]?.queue, [{ index: 50001, reply: 2, payload: 1 }]),
  );
  await carry(frames, v);
  await carry([{ from: "sensor", to: VISITOR, sync: 2, queue: [{ index: 50002, reply: 2, payload: "again" }, { index: 50003, reply: 9 }] }], v);
  check("rule 17: a reply that names no waiting call is ignored", asked.value === 1 && v.closed.length === 0 && out(v).at(-1)?.sync === 50003);

  const w = await entered([50000], { actions: { big: () => 10n, shy: () => () => 1 } });
  const [big, shy] = [watch(w.host.call("big")), watch(w.host.call("shy"))];
  await settle(w.v, w.s);
  check("rule 17: a call whose value cannot be packed is still replied to once, with failed", big.code === "failed" && shy.code === "failed");

  // A host whose `allow` throws at a call.
  const moody = await entered([50000], {
    allow: (_caller, action) => {
      if (action === "bump") throw new Error("allow broke");
      if (action === "echo") throw new PortalError("denied", "not today");
      return true;
    },
  });
  const [broke, refused] = [watch(moody.host.call("bump")), watch(moody.host.call("echo"))];
  await tick();
  const [calls] = out(moody.v);
  const up = [handed(calls, moody.s), handed(calls, moody.s)]; // the second time, the first call is a duplicate, and the second one is next
  await tick();
  await carry(out(moody.s), moody.v);
  check(
    "rule 17: a call is replied to when the host's allow throws, with failed or with the code of a PortalError, and the error still goes up to whoever handed the frame in",
    up.join() === "allow broke,not today" && broke.code === "failed" && refused.code === "denied",
  );
});

await group("rule 17, an allow that ends the connection", async () => {
  bumps = 0;
  let host: Node;
  for (const [what, end] of [
    ["closes the connection", (caller: Caller) => caller.close()],
    ["unexposes the name", () => host.core.unexpose("sensor")],
  ] as const) {
    const asked: string[] = [];
    const { s } = await entered([50000], {
      allow: (caller, action) => {
        if (action !== "@enter") end(caller);
        asked.push(action);
        return true;
      },
    });
    host = s;
    await carry([{ ...right, queue: [{ index: 2, call: "bump" }, { index: 3, call: "bump" }] }], s);
    check(
      `rule 17: when allow ${what} and returns true, the action does not run, nothing more of the frame is accepted, and only the ended frame is sent`,
      bumps === 0 && asked.join() === "@enter,bump" && ended(out(s)) === "gone" && s.core.state().connections.size === 0,
    );
  }
});

await group("rule 18", async () => {
  bumps = 0;
  const { v, s, host } = await entered([50000]);
  const asked = watch(host.call("bump"));
  await tick();
  const [call] = out(v);
  await sendAgain(v);
  check("rule 18: a side sends its entries that are not confirmed again, in a frame that the ether has sent again", same(out(v), [call]));
  await carry([call], s);
  const [reply] = out(s);
  await sendAgain(s);
  check("rule 18: a side that accepts an entry sends its sync, and each later frame carries it too", reply?.sync === 2 && same(out(s), [reply]) && bumps === 1);
  await carry([reply], v);
  const [confirm] = out(v);
  await sendAgain(v);
  check(
    "rule 18: an entry is confirmed when a frame carries a sync at or above its index, and no later frame carries it",
    asked.value === 1 && same(confirm, { from: VISITOR, to: "sensor", sync: 50001, queue: [] }) && same(out(v), [confirm]),
  );
  await carry([confirm], s);
  const answered = out(s).length;
  await sendAgain(s);
  check(
    "rule 18: a frame that only confirms is not answered, and the host's next frame carries no entry either",
    answered === 0 && same(out(s), [{ from: "sensor", to: VISITOR, sync: 2, queue: [] }]),
  );
});

await group("rule 18, the frames that a side responds to", async () => {
  /** What the frame carries; how many unacknowledged entries this side has when it arrives; how many of these its `sync`
   * acknowledges, or "none at all" for a `sync` of 0; its entry, if it has one; and over which links this side responds:
   * over any link, only over one on which it can send only in response to a frame, or over none. */
  type Line = [what: string, own: number, acknowledges: number | "none at all", entry: "new" | "old" | "early" | undefined, links: "any" | "only responds" | "none"];
  const lines: Line[] = [
    ["an entry that it accepts", 0, 0, "new", "any"],
    ["an entry that it accepts, while its own entries wait", 2, 0, "new", "any"],
    ["an entry that it has accepted before", 0, 0, "old", "any"],
    ["an entry that it has accepted before, and a sync that acknowledges all of its entries", 2, 2, "old", "any"],
    ["an entry that it has accepted before, while its own entries wait", 2, 0, "old", "only responds"],
    ["an entry that is early", 0, 0, "early", "any"],
    ["an entry that is early, while its own entries wait", 2, 0, "early", "only responds"],
    ["no entry, and a sync that acknowledges all of its entries", 2, 2, undefined, "none"],
    ["no entry, and a sync that acknowledges one of its two entries", 2, 1, undefined, "only responds"],
    ["no entry, while its own entries wait", 2, 0, undefined, "only responds"],
    ["no entry, while it has none of its own", 0, 0, undefined, "none"],
  ];
  const fresh: Line = ["no entry and a sync of 0", 0, "none at all", undefined, "any"]; // a visitor ends the connection (rule 5)
  for (const [name, all] of [["host", [...lines, fresh]], ["visitor", lines]] as const)
    for (const [what, own, acknowledges, entry, links] of all) {
      /** How many frames this side sends in return. Each must carry its `sync` and all its unacknowledged entries. */
      const responses = async (onlyResponds: boolean): Promise<number> => {
        const { v, s } = await entered([50000]);
        const [side, ids, acknowledged] = name === "host" ? [s, { from: VISITOR, to: "sensor" }, 50000] : [v, { from: "sensor", to: VISITOR }, 1];
        const record = one(side);
        for (let call = 0; call < own; call++) void watch(record.caller.call("bump"));
        await tick();
        out(side);
        // The entry replies to a call that this side has not made, so this side queues nothing for it (rule 17).
        const queue = entry === undefined ? [] : [{ index: record.sync + { old: 0, new: 1, early: 2 }[entry], reply: 999 }];
        await carry([{ ...ids, sync: acknowledges === "none at all" ? 0 : acknowledged + acknowledges, queue }], side, { onlyResponds });
        const sent = out(side);
        const whole = sent.every((frame) => frame.sync === record.sync && frame.queue?.length === own - (Number(acknowledges) || 0));
        return whole ? sent.length : NaN;
      };
      const counts = [await responses(false), await responses(true)];
      check(
        `rule 18: a ${name} ${links === "none" ? "does not respond" : "responds"} to a frame with ${what}${links === "only responds" ? ", only over a link on which it can send in no other way" : ""}`,
        counts.join() === { any: "1,1", "only responds": "0,1", none: "0,0" }[links],
      );
    }
});

// ── sender identity ───────────────────────────────────────────────────────────
await group("rule 19", async () => {
  bumps = 0;
  const v = visitor();
  const s = sensor([50000]);
  const opening = v.core.open("sensor");
  await tick();
  await carry(out(v), s, { who: "alice" });
  await carry(out(s), v);
  await opening;
  await carry(out(v), s, { who: "alice" });
  await carry([right], s, { who: "eve" });
  await carry([right], s); // the ether identifies nobody
  await carry([{ from: VISITOR, to: "sensor", error: { code: "gone", message: "left" } }], s, { who: "eve" });
  check(
    "rule 19: a frame of the connection that comes from anybody else is dropped, the ended frame too, and nothing answers",
    bumps === 0 && out(s).length === 0 && s.closed.length === 0,
  );
  await carry([right], s, { who: "alice" });
  check("rule 19: the one who began the connection is still served", bumps === 1 && out(s)[0]?.queue?.[0]?.reply === 2);
});

await group("rule 19, on a visit", async () => {
  const ids = { from: "sensor", to: VISITOR };
  const w = visitor();
  const entering = watch(w.core.open("sensor"));
  await tick();
  await carry([{ ...ids, sync: 1, queue: [{ index: 300, reply: 1 }] }], w, { who: "eve" });
  await carry([{ ...ids, sync: 1, queue: [{ index: 50000, reply: 1 }] }], w, { who: "alice" });
  check(
    "rule 19: before it is accepted, a visitor accepts a frame from any sender, so whoever sends the first reply to @enter is the sender that it remembers",
    entering.done && entering.code === undefined && one(w).who === "eve" && one(w).sync === 300,
  );

  const v = visitor();
  const shown: unknown[] = [];
  const opening = watch(v.core.open({ id: "sensor", actions: { show: (payload, caller) => void shown.push([payload, caller.who]) }, onClose: (error) => void v.closed.push(error.code) }));
  await tick();
  await carry([{ ...ids, sync: 1, queue: [{ index: 50000, reply: 1 }] }], v, { who: "alice" });
  const asked = watch((opening.value as Side).call("bump"));
  await tick();
  out(v);
  // The sender of these knows both ids.
  const forged = [
    { ...ids, sync: 2, queue: [{ index: 50001, call: "show", payload: "forged" }] },
    { ...ids, sync: 2, queue: [{ index: 50001, reply: 2, payload: "forged" }] },
    { ...ids, error: { code: "gone", message: "left" } },
    { ...ids, sync: 9, queue: [] }, // the visitor has not sent an entry 9 (rule 5)
    { ...ids, sync: 2, queue: null }, // it cannot be read (rule 15)
  ];
  await carry(forged, v, { who: "eve" });
  await carry(forged, v); // the ether identifies nobody
  check(
    "rule 19: a visitor drops a frame from anybody but the sender that accepted it: no action runs, no call is settled, the visit does not end, nothing is acknowledged, and nothing is sent",
    shown.length === 0 && !asked.done && v.closed.length === 0 && one(v).queue.length === 1 && one(v).sync === 50000 && out(v).length === 0,
  );
  await carry([{ ...ids, sync: 2, queue: [{ index: 50001, call: "show", payload: "hello" }, { index: 50002, reply: 2, payload: 1 }] }], v, { who: "alice" });
  check("rule 19: that sender's frames are accepted, and the visitor's actions see it as caller.who", same(shown, [["hello", "alice"]]) && asked.value === 1);

  const { v: u } = await entered([50000]); // the ether identified nobody
  const describe = { ...ids, sync: 1, queue: [{ index: 50001, call: "@describe" }] };
  await carry([describe], u, { who: "eve" });
  const dropped = out(u).length === 0;
  await carry([describe], u);
  check("rule 19: if the ether identified nobody when the visitor was accepted, a frame of an identified sender is dropped, as on a host", dropped && out(u).length === 1);
});

// ── frames of another version ─────────────────────────────────────────────────

/** How a frame of another version is written for each packager: as a frame of version 1 that also has the key `v`, or
 * that has another first item, given here as the bytes of its number. So a core that reads more of it than the two ids
 * acts on it as on a frame of version 1. None of `wrong` is an id, and `undefined` omits the key. */
const FORMATS: { name: string; packager: Packager; another: (frame: object, value?: any) => unknown; values: unknown[]; what: string; wrong: unknown[] }[] = [
  {
    name: "json",
    packager: json,
    another: (frame, v = 2) => JSON.stringify({ ...frame, v }),
    values: [1, 2, null, "2"],
    what: "whatever the value of v is: 1, 2, null or a string",
    wrong: ["", "a b", "sensör", "x".repeat(37), 7, undefined],
  },
  {
    name: "cbor",
    packager: cbor,
    another: (frame, first = [4]) => {
      const [items, , ...rest] = node({}, cbor).core["packager.pack"](frame as Frame) as Uint8Array;
      return Uint8Array.from([items, ...first, ...rest]);
    },
    values: [[1], [2], [4], [24, 255], [26, 255, 255, 255, 255]],
    what: "whatever its first item is: 1, 2, 4, 255 or 4294967295",
    wrong: ["", "a b", "sensör", "x".repeat(37)],
  },
];

for (const { name, packager, another, values, what, wrong } of FORMATS) {
  const failure = { code: "failed", message: "the frame is of another version" };

  await group(`rule 20, ${name}`, async () => {
    const asked: string[] = [];
    const s = sensor([50000], { allow: (_caller, action) => (asked.push(action), true) }, packager);
    /** What the host sends in return for these frames, first over a link that is shared, then over one that is not. */
    const responses = async (...frames: unknown[]): Promise<Sent[]> => {
      for (const shared of [true, false]) await carry(frames, s, { shared });
      return out(s);
    };
    /** Whether no connection has begun, and no callback has been called. */
    const untouched = (): boolean => s.core.state().connections.size + asked.length + s.opened.length + s.closed.length === 0;

    const beginning = { from: VISITOR, to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }] };
    const response = { from: "sensor", to: VISITOR, error: failure };
    check(
      `rule 20, ${name}: a host responds with the ended frame and failed to a frame of another version that is addressed to its name, over any link: no connection begins, and neither allow nor onOpen is called`,
      same(await responses(another(beginning)), [response, response]) && untouched(),
    );
    check(
      `rule 20, ${name}: a core does not respond to one that is addressed to a name that it does not expose, also over a link that is not shared`,
      (await responses(another({ ...beginning, to: "elsewhere" }))).length === 0 && untouched(),
    );
    const each = await responses(...values.map((value) => another(beginning, value)));
    check(`rule 20, ${name}: a frame is of another version ${what}`, each.length === 2 * values.length && each.every((one) => same(one, response)) && untouched());
    const unread = await responses(...wrong.flatMap((id) => [another({ ...beginning, from: id }), another({ ...beginning, to: id })]));
    const dropped = unread.length === 0 && untouched();
    await carry([beginning], s);
    check(
      `rule 20, ${name}: one with a from or a to that is not an id is dropped, and a frame of version 1 that comes after it begins a connection`,
      dropped && ended(out(s)) === "" && s.core.state().connections.size === 1 && asked.join() === "@enter",
    );
  });

  await group(`rule 20, ${name}, before a visitor is accepted`, async () => {
    const v = visitor(packager);
    const opening = watch(v.core.open({ id: "sensor", onClose: ({ code }) => void v.closed.push(code) }));
    await tick();
    out(v);
    await carry([another({ from: "sensor", to: VISITOR, sync: 1, queue: [{ index: 50000, reply: 1 }] })], v);
    check(
      `rule 20, ${name}: a visitor that is not accepted yet ends the connection: the ended frame is sent, open rejects with failed, and onClose is not called`,
      same(out(v), [{ from: VISITOR, to: "sensor", error: failure }]) && opening.code === "failed" && v.closed.length + v.core.state().connections.size === 0,
    );
  });

  for (const side of ["host", "visitor"])
    await group(`rule 20, ${name}, on an open connection of a ${side}`, async () => {
      bumps = 0;
      const { v, s, host } = await entered([50000], {}, packager);
      const [receiver, from, to] = side === "host" ? [s, VISITOR, "sensor"] : [v, "sensor", VISITOR];
      const record = one(receiver);
      /** This side would accept the entry of this frame in version 1: it is next, and replies to this side's latest entry. */
      const frame = (): unknown => another({ from, to, sync: record.next - 1, queue: [{ index: record.sync + 1, reply: record.next - 1, payload: "read" }] });

      await carry([frame()], receiver, { who: "eve" });
      const dropped = out(receiver).length === 0;
      const next = watch(host.call("bump"));
      await settle(v, s);
      check(
        `rule 20, ${name}: a ${side} drops a frame of another version from anybody but the sender that it remembers (rule 19): the connection stays open, and the next call runs`,
        dropped && next.value === 1 && v.closed.length + s.closed.length === 0,
      );

      const waiting = watch(record.caller.call("bump"));
      await tick();
      out(receiver);
      await carry([frame()], receiver);
      check(
        `rule 20, ${name}: from that sender, it ends the connection of a ${side} with failed, as in rule 15: the ended frame is sent, onClose is called, and a call that waits for its reply rejects with gone`,
        same(out(receiver), [{ from: to, to: from, error: failure }]) &&
          receiver.closed.join() === `failed:${failure.message}` && waiting.code === "gone" && receiver.core.state().connections.size === 0,
      );
    });
}

// ── links ─────────────────────────────────────────────────────────────────────
await group("links", async () => {
  /** A core whose ether records the link of each frame that leaves. */
  const linked = (extend: Extension) => {
    const links: unknown[] = [];
    const send = ({ data, link }: { data: string; link: unknown }): void => {
      keep(data);
      links.push(link);
    };
    return { links, core: createCore({ ether: { attach: () => {}, send }, extend }) };
  };
  const hand = (frame: unknown, to: Core, link: string): void => to["local.receive"]({ data: JSON.stringify(frame), link });

  const host = linked({ random: () => 49999 });
  host.core.expose({ id: "sensor", actions: { bump: () => 1 }, allow: () => true });
  hand({ from: VISITOR, to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }] }, host.core, "one");
  await tick();
  hand(right, host.core, "two");
  await tick();
  hand({ from: "stranger", to: "elsewhere", sync: 3, queue: [] }, host.core, "three");
  hand({ v: 2, from: VISITOR, to: "sensor" }, host.core, "four"); // it ends the connection (rule 20)
  hand({ v: 2, from: VISITOR, to: "sensor" }, host.core, "five");
  check(
    "a host responds on the link that the visitor's latest frame came on, also when that frame is of another version, and to a frame of a connection it does not know on the link that it came on",
    host.links.join() === "one,two,three,four,five",
  );

  const guest = linked({ random: drawn([0x3a1aa6e2, 0x3fe54021]) });
  const opening = guest.core.open({ id: "sensor", link: "chosen" });
  await tick();
  hand({ from: "sensor", to: VISITOR, sync: 1, queue: [{ index: 50000, reply: 1 }] }, guest.core, "another");
  await opening;
  await tick();
  check("a visitor sends on the link that it entered over, wherever the host's frames come from", guest.links.join() === "chosen,chosen");
});

finish();
