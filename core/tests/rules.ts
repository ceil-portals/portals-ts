// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The rules of version 1, one by one. The test acts as the ether: it passes a portal hand-written frames, and reads
// what the portal sends. Frames are carried one at a time, so every run is the same.
//
// The host is "sensor". Its action `bump` counts how often it ran. The numbers are fixed in advance through `random`:
// the sensor counts each connection it begins from the next of the numbers it was created with, and a visitor's two
// draws make the id VISITOR.
//
//   FRAMES_OUT=frames.jsonl node tests/rules.ts
//
// also appends every frame that a portal sent to the file, one per line. The frames that a test writes by hand are not
// among them.

import { createPortal, PortalError, type Connection, type Exposed, type Extension, type Portal } from "../src/index.ts";
import { check, drawn, finish, group, keep, tick, watch } from "./support/harness.ts";

/** A frame that a portal sent, read back. */
type SentError = { code: string; message?: string };
type SentEntry = { index: number; call?: string; reply?: number; payload?: unknown; error?: SentError };
type Sent = { from: string; to: string; sync?: number; queue?: SentEntry[]; error?: SentError };

/** A portal, the frames it sent that nobody has carried yet, and the connections its callbacks saw open and end. */
type Node = { portal: Portal; sent: Sent[]; opened: string[]; closed: string[] };

const VISITOR = "3a1aa6e23fe54021";
let bumps = 0;

/** A portal whose ether is the test: what it sends waits in `sent`. */
const node = (extend: Extension): Node => {
  const sent: Sent[] = [];
  const portal = createPortal({ ether: { etherAttach: () => {}, etherSend: ({ data }) => void sent.push(JSON.parse(keep(data))) }, extend });
  return { portal, sent, opened: [], closed: [] };
};

/** The host "sensor" on its own portal, after a start or a restart. Each connection it begins counts from the next
 * of `starts`, then from 7. */
const sensor = (starts: number[], extra: Partial<Exposed> = {}): Node => {
  const s = node({ random: () => (starts.shift() ?? 7) - 1 });
  s.portal.expose({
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
const visitor = (): Node => node({ random: drawn([0x3a1aa6e2, 0x3fe54021]) });

/** What a portal has sent since the last call. */
const out = (from: Node): Sent[] => from.sent.splice(0);

/** A portal's only connection: its record, as stored in the state. */
const one = (from: Node): Connection => [...from.portal.state().connections.values()][0];

/** Makes a portal's only connection resend its frame, as an ether does over a medium that can lose a frame, and waits
 * until the frame has left. */
const sendAgain = async (from: Node): Promise<void> => {
  from.portal.send(one(from));
  await tick();
};

/** Passes frames to a portal on its link 1, one at a time, and waits for what they trigger. A frame that is not a
 * string is a JSON value. */
const carry = async (frames: unknown[], to: Node, arrival: { who?: unknown; shared?: boolean } = {}): Promise<void> => {
  for (const frame of frames) to.portal.receive({ data: typeof frame === "string" ? frame : JSON.stringify(frame), link: 1, ...arrival });
  await tick();
};

/** Carries what each of two portals has sent to the other, until neither has more to send. */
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
const entered = async (starts: number[], extra?: Partial<Exposed>) => {
  const v = visitor();
  const s = sensor(starts, extra);
  const opening = v.portal.open({ id: "sensor", onClose: (error) => void v.closed.push(`${error.code}:${error.message}`) });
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
  const openings = [watch(fresh.portal.open("sensor")), watch(fresh.portal.open("sensor"))];
  await tick();
  const ids = out(fresh).map((frame) => frame.from);
  fresh.portal.close();
  await tick();
  check(
    "rule 1: a visitor makes a new id for each connection, 16 hex digits of 64 random bits",
    ids.length === 2 && ids.every((id) => /^[0-9a-f]{16}$/.test(id)) && ids[0] !== ids[1] && openings.every((opening) => opening.code === "gone"),
  );

  const v = visitor();
  const s = sensor([50000]);
  watch(v.portal.open("sensor"));
  await tick();
  const first = out(v);
  await carry(first, s);
  check("rule 1: the id is two draws of random, and the host answers under its fixed id", first[0]?.from === VISITOR && out(s)[0]?.from === "sensor");
});

// ── beginning a connection ────────────────────────────────────────────────────
await group("rule 2", async () => {
  const v = visitor();
  const opening = watch(v.portal.open("sensor"));
  await tick();
  const first = out(v);
  check(
    "rule 2: a connection begins with the visitor's frame: sync 0 and one entry, @enter with the index 1",
    same(first, [{ from: VISITOR, to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }] }]),
  );
  await sendAgain(v);
  await carry([{ from: "sensor", to: VISITOR, sync: 1, queue: [{ index: 50000, call: "hello" }] }], v);
  const more = out(v);
  check(
    "rule 2: until @enter is replied to, the visitor sends this frame and nothing else",
    more.length === 2 && more.every((frame) => same(frame, first[0])) && !opening.done,
  );

  // A call that is made through the members before the visitor is accepted.
  bumps = 0;
  const w = visitor();
  const s = sensor([50000]);
  const entering = w.portal.open("sensor");
  const early = watch(w.portal.call({ connection: one(w), action: "bump" }));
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
  const giving = watch(quitter.portal.open({ id: "sensor", timeout: 5 }));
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
  watch(v.portal.open("sensor"));
  await tick();
  await carry(out(v), s);
  check(
    "rule 3: the host replies to @enter with a reply that carries nothing, in an entry whose index it picked at random",
    same(out(s), [{ from: "sensor", to: VISITOR, sync: 1, queue: [{ index: 50000, reply: 1 }] }]),
  );

  const picked: (number | undefined)[] = [];
  for (const bits of [65536, 4294967295]) {
    const host = node({ random: () => bits });
    host.portal.expose({ id: "sensor", actions: {}, allow: () => true });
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
  const opening = watch(v.portal.open("sensor"));
  const behind = watch(v.portal.call({ connection: one(v), action: "bump" }));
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

await group("rule 4", async () => {
  // An error in the reply. The host's own reply is not delivered, and an error is delivered in its place.
  const v = visitor();
  const s = sensor([50000, 300]);
  const opening = watch(v.portal.open("sensor"));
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
  const entering = w.portal.open("sensor");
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
  const third = watch(x.portal.open("sensor"));
  await tick();
  out(x);
  const queue = [{ index: 7, call: "hello" }, { index: 8, call: "odd", reply: 1 }, { index: 40961, reply: 1 }, { index: 40962, call: "@describe" }];
  await carry([{ from: "sensor", to: VISITOR, sync: 1, queue }], x);
  const [stands] = out(x);
  check(
    "rule 4: the visitor takes the reply to @enter whatever its index, skips every entry before it unread, and counts the host's entries on from there",
    third.done && third.code === undefined && stands?.sync === 40962 && same(stands.queue, [{ index: 2, reply: 40962, error: { code: "unknown", message: 'no action "@describe"' } }]),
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
  const opening = v.portal.open("sensor");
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
  const after = out(s);
  check("rule 8: a repeat is skipped by its index alone, even when the rest of it cannot be read", after.length === 1 && ended(after) === "" && bumps === 2);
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
    quiet === 0 && ended(out(s)) === "gone,gone,gone" && s.portal.state().connections.size === 0,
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
    "rule 14: a visitor replies to @describe with unknown",
    same(out(four.v)[0]?.queue, [{ index: 5, reply: 50004, error: { code: "unknown", message: 'no action "@describe"' } }]),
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
  /** Passes a frame in as an ether does, and returns the message of the error that propagated out of the portal. */
  const handed = (frame: unknown): string => {
    try {
      moody.s.portal.receive({ data: JSON.stringify(frame), link: 1 });
      return "nothing";
    } catch (thrown) {
      return thrown instanceof Error ? thrown.message : String(thrown);
    }
  };
  const up = [handed(calls), handed(calls)]; // the second time, the first call is a duplicate, and the second one is next
  await tick();
  await carry(out(moody.s), moody.v);
  check(
    "rule 17: a call is replied to when the host's allow throws, with failed or with the code of a PortalError, and the error still goes up to whoever handed the frame in",
    up.join() === "allow broke,not today" && broke.code === "failed" && refused.code === "denied",
  );
});

await group("rule 18", async () => {
  bumps = 0;
  const { v, s, host } = await entered([50000]);
  const asked = watch(host.call("bump"));
  await tick();
  const [call] = out(v);
  await sendAgain(v);
  await carry([{ from: "sensor", to: VISITOR, sync: 1, queue: [] }], v); // a frame that acknowledges nothing new
  check(
    "rule 18: a side sends its entries that are not confirmed again: in a frame that the ether has sent again, and when a frame arrives meanwhile",
    same(out(v), [call, call]),
  );
  await carry([call], s);
  const [reply] = out(s);
  await carry([call], s);
  check("rule 18: a side that receives a frame with entries says its sync, whether it took any of them or not", same(out(s), [reply]) && bumps === 1);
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

// ── sender identity ───────────────────────────────────────────────────────────
await group("rule 19", async () => {
  bumps = 0;
  const v = visitor();
  const s = sensor([50000]);
  const opening = v.portal.open("sensor");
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

// ── links ─────────────────────────────────────────────────────────────────────
await group("links", async () => {
  /** A portal whose ether records the link of each frame that leaves. */
  const linked = (extend: Extension) => {
    const links: unknown[] = [];
    const etherSend = ({ data, link }: { data: string; link: unknown }): void => {
      keep(data);
      links.push(link);
    };
    return { links, portal: createPortal({ ether: { etherAttach: () => {}, etherSend }, extend }) };
  };
  const hand = (frame: unknown, to: Portal, link: string): void => to.receive({ data: JSON.stringify(frame), link });

  const host = linked({ random: () => 49999 });
  host.portal.expose({ id: "sensor", actions: { bump: () => 1 }, allow: () => true });
  hand({ from: VISITOR, to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }] }, host.portal, "one");
  await tick();
  hand(right, host.portal, "two");
  await tick();
  hand({ from: "stranger", to: "elsewhere", sync: 3, queue: [] }, host.portal, "three");
  check(
    "a host answers on the link that the visitor's latest frame came on, and a frame of a connection it does not know on the link that it came on",
    host.links.join() === "one,two,three",
  );

  const guest = linked({ random: drawn([0x3a1aa6e2, 0x3fe54021]) });
  const opening = guest.portal.open({ id: "sensor", link: "chosen" });
  await tick();
  hand({ from: "sensor", to: VISITOR, sync: 1, queue: [{ index: 50000, reply: 1 }] }, guest.portal, "another");
  await opening;
  await tick();
  check("a visitor sends on the link that it entered over, wherever the host's frames come from", guest.links.join() === "chosen,chosen");
});

finish();
