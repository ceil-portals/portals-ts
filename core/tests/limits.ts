// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The limits of a core, one by one: what happens at a limit, and just below it. In most tests, the test acts as the
// ether: it passes a core hand-written frames, and reads what the core sends. A visitor becomes quiet when the test sets
// the time of its latest frame back in the record, so nothing waits for that. The others connect two cores by a local
// ether. The packagers apply `depth`, so tests/packagers.ts tests what happens at that limit.
//
//   FRAMES_OUT=frames.jsonl node tests/limits.ts
//
// also appends every frame that a core sent to the file, one per line. The frames that a test writes itself are not
// among them.

import { createCore, json, jsonBytes, type Actions, type Caller, type Connection, type Entry, type Exposed, type Extend, type Extension, type Frame, type Limits, type Packager, type State } from "../src/index.ts";
import { createLocalEther, type LocalEther } from "../../ether/src/index.ts";
import { check, codeOf, counting, finish, group, keep, tick, watch } from "./support/harness.ts";

/** A frame that a core sent, read back. */
type SentEntry = { index: number; call?: string; reply?: number; payload?: unknown; error?: { code: string } };
type Sent = { from: string; to: string; sync: number; queue: SentEntry[]; error?: { code: string } };

const DEFAULTS = { connections: 64, entries: 256, frame: 1048576, depth: 64, quiet: 60000 };
const encoder = new TextEncoder();
const ethers: LocalEther[] = [];

const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);

/** What each frame is, with its receiver: the code of an ended frame, or "state" for a connection frame. */
const kinds = (frames: Sent[]): string => frames.map((frame) => `${frame.to} ${frame.error?.code ?? "state"}`).join();

/** A core whose ether is the test: `out` returns what the core has sent since the last call. */
const node = (limits?: Partial<Limits>, extend: Extension = {}, packager: Packager = json) => {
  const sent: Sent[] = [];
  const core = createCore({ ether: { attach: () => {}, send: ({ data }, core) => void sent.push(core["packager.unpack"](keep(data)) as Sent) }, packager, extend, limits });
  return { core, out: () => sent.splice(0) };
};

/** The host "sensor" on its own core. Each connection that it begins counts from 100. */
const sensor = (limits?: Partial<Limits>, extra: Partial<Exposed> = {}, extend: Extension = {}, packager: Packager = json) => {
  const { core, out } = node(limits, { random: () => 99, ...extend }, packager);
  const closed: string[] = [];
  core.expose({ id: "sensor", actions: {}, allow: () => true, onClose: (caller, error) => void closed.push(`${caller.connection} ${error.code}`), ...extra });
  /** Passes the host a frame from this visitor, and returns what the host sent. */
  const pass = async (from: string, sync: number, queue: Entry[] = []): Promise<Sent[]> => {
    core["local.receive"]({ data: JSON.stringify({ from, to: "sensor", sync, queue }), link: 1 });
    await tick();
    return out();
  };
  const enter = (from: string): Promise<Sent[]> => pass(from, 0, [{ index: 1, call: "@enter" }]);
  return {
    core,
    out,
    closed,
    pass,
    enter,
    /** The visitor enters, and its connection opens. */
    visit: async (from: string): Promise<void> => {
      await enter(from);
      await pass(from, 100);
    },
    /** The record of this visitor's connection. */
    of: (from: string): Connection => [...core.state().connections.values()].find((one) => one.otherId === from) as Connection,
    /** The visitors that the host holds, oldest first. */
    held: (): string => [...core.state().connections.values()].filter((one) => one.host).map((one) => one.otherId).join(),
  };
};

/** Two cores on a local ether, each with its own limits. `home` exposes "sensor", and `away` has entered it. `caller` is
 * the visitor as the host sees it. The ether carries at most 5000 frames: no timer fires while two cores respond to each
 * other without a pause, so a test in which they never stop would not end. */
const pair = async (actions: Actions, homeLimits: Partial<Limits>, awayLimits: Partial<Limits> = {}, provided: Actions = {}, packager: Packager = json) => {
  const ether = createLocalEther();
  ethers.push(ether);
  const extend = (from: number): Extend => (base) => ({
    random: counting(from),
    "ether.send": (frame, core) => {
      if (ether.sent.length < 5000) base["ether.send"](frame, core);
    },
  });
  const home = createCore({ ether, packager, extend: extend(0), limits: homeLimits });
  const away = createCore({ ether: ether.peer(), packager, extend: extend(1000), limits: awayLimits });
  const callers: Caller[] = [];
  home.expose({ id: "sensor", actions, allow: () => true, onOpen: (caller) => void callers.push(caller) });
  const side = await away.open({ id: "sensor", actions: provided });
  await tick();
  return { ether, home, away, side, caller: callers[0] };
};

/** The packager `json`, which calls this function with each frame that it packs and the text of it. When the function
 * throws, the frame is not packed. */
const watched = (called: (frame: Frame, text: string) => void): Packager<string> => ({
  ...json,
  pack: (frame, core) => {
    const text = json.pack(frame, core);
    called(frame, text);
    return text;
  },
});

/** The first frame of this visitor, as text or bytes of exactly this length. A key that no rule names fills it up, and
 * starts with an é, which is one character and two bytes. */
const sized = <Data extends string | Uint8Array>(from: string, length: number, data: (text: string) => Data): Data => {
  const filled = (filler: string): Data => data(JSON.stringify({ from, to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }], filler: `é${filler}` }));
  return filled("x".repeat(length - filled("").length));
};

// ── the option ────────────────────────────────────────────────────────────────
await group("the option", () => {
  /** The limits of a core that is created with these, or the error that `createCore` throws. */
  const made = (limits?: Partial<Limits>): unknown => {
    try {
      return node(limits).core.state().limits;
    } catch (thrown) {
      return String(thrown);
    }
  };
  check("a core that is created without limits has the default ones, in its state", same(made(), DEFAULTS));
  check("a limit that is set replaces its default, and the others keep theirs", same(made({ frame: 256, quiet: 1 }), { ...DEFAULTS, frame: 256, quiet: 1 }));
  const wrong = [["connections", 0], ["entries", 0], ["entries", NaN], ["entries", "5"], ["frame", 255], ["quiet", -1]] as const;
  check(
    "a limit that is not a number, is below 1, or for frame is below 256, throws a TypeError that names it",
    wrong.every(([name, value]) => made({ [name]: value }) === `TypeError: limits.${name} must be a number of at least ${name === "frame" ? 256 : 1}, or Infinity`),
  );
  const off = made({ connections: Infinity, entries: Infinity, frame: Infinity, quiet: Infinity });
  check("every limit except depth can be Infinity", Object.values(off as Limits).join() === "Infinity,Infinity,Infinity,64,Infinity");
  const wrongDepths = [0, -1, 0.5, 512.5, 513, Infinity, NaN, "5"];
  check(
    "a depth that is not a number from 1 to 512 throws a TypeError that states the range, and 1 and 512 are accepted",
    wrongDepths.every((depth) => made({ depth: depth as number }) === "TypeError: limits.depth must be a number from 1 to 512") &&
      [1, 512].every((depth) => same(made({ depth }), { ...DEFAULTS, depth })),
  );
});

await group("a replaced state", async () => {
  const bare: State = { exposed: new Map(), connections: new Map() };
  const s = sensor({ frame: 300 }, {}, { state: () => bare });
  s.core["local.receive"]({ data: sized("alice", 1048577, String) });
  await tick();
  const dropped = s.out().length === 0 && s.held() === "";
  s.core["local.receive"]({ data: sized("bob", 1048576, String) });
  await tick();
  check("a replaced state without limits has the default ones, whatever the option was", dropped && kinds(s.out()) === "bob state" && s.held() === "bob");

  const own: State = { exposed: new Map(), connections: new Map(), limits: { ...DEFAULTS, connections: 1 } };
  const t = sensor({ connections: 2 }, {}, { state: () => own });
  await t.visit("alice");
  check("a replaced state with limits has its own", kinds(await t.enter("bob")) === "bob failed");
});

// ── frame ─────────────────────────────────────────────────────────────────────
await group("frame, arriving", async () => {
  const sorts: { name: string; packager: Packager; data: (text: string) => string | Uint8Array }[] = [
    { name: "a string in characters", packager: json, data: String },
    { name: "a Uint8Array in bytes", packager: jsonBytes, data: (text) => encoder.encode(text) },
  ];
  for (const { name, packager, data } of sorts) {
    let unpacked = 0;
    const counted: Packager = { pack: packager.pack, unpack: (data, core) => (unpacked++, packager.unpack(data, core)) };
    const { core, out } = node({ frame: 300 }, { random: () => 99 }, counted);
    core.expose({ id: "sensor", actions: {}, allow: () => true });
    core["local.receive"]({ data: sized("alice", 301, data) });
    await tick();
    const dropped = out().length === 0 && core.state().connections.size === 0 && unpacked === 0;
    core["local.receive"]({ data: sized("bob", 300, data) });
    await tick();
    check(`frame, ${name}: a longer frame is dropped before it is unpacked, with no response and no connection`, dropped);
    check(`frame, ${name}: a frame of exactly that length is read`, kinds(out()) === "bob state");
  }
});

await group("frame, leaving", async () => {
  const limits = { frame: 300 };
  let packed = 0;
  const { ether, home, away, side } = await pair({ echo: (text: string) => text }, limits, limits, {}, watched(() => packed++));
  const texts = Array.from({ length: 10 }, (_, n) => String(n).repeat(60));
  const order: string[] = [];
  for (const text of texts) void side.call("echo", text).then((value) => order.push(value));
  await tick();
  const longest = Math.max(...ether.sent.map((data) => String(data).length));
  check(
    "frame: when the entries of a side do not fit in one frame, it carries the oldest ones, and the others follow: all calls resolve, in order",
    longest <= 300 && order.join() === texts.join(),
  );
  // Each entry is packed once when it is queued, in a separate frame.
  const queued = [home, away].flatMap((core) => [...core.state().connections.values()]).reduce((sum, { first, next }) => sum + next - first, 0);
  check("frame: a frame is packed once, however many entries wait", queued === 22 && packed === ether.sent.length + queued);
});

await group("frame, replies that are never acknowledged", async () => {
  let longest = 0;
  const packager = watched((_, text) => (longest = Math.max(longest, text.length)));
  const s = sensor({ frame: 4096 }, { actions: { text: () => "x".repeat(1000) } }, {}, packager);
  await s.visit("alice");
  const calls = Array.from({ length: 50 }, (_, position) => ({ index: 2 + position, call: "text" }));
  const indices = (frames: Sent[]): string => frames.map(({ queue }) => queue.map(({ index }) => index).join()).join(" ");
  const first = await s.pass("alice", 100, calls);
  s.core["remote.send"]();
  await tick();
  const again = s.out();
  check(
    "frame: a host with 50 replies of 1000 characters packs and sends only what fits, the oldest replies first",
    s.of("alice").queue.length === 50 && indices(first) === "101,102,103" && same(again, first) && longest <= 4096,
  );
  // The visitor acknowledges none, then the first, then all but the last three, which fit in one frame, then one of those.
  const returned: string[] = [];
  for (const sync of [100, 101, 147, 148]) returned.push(indices(await s.pass("alice", sync)) || "none");
  check(
    "frame: the replies that did not fit are sent when a frame acknowledges at least one reply, and once a frame has carried all of them, a frame that only acknowledges gets none in return",
    returned.join("; ") === "none; 102,103,104; 148,149,150; none",
  );

  // Entries that the application stores in a record itself have no length.
  const t = sensor({ frame: 4096 });
  await t.visit("alice");
  t.of("alice").queue = [101, 102].map((index) => ({ index, call: "read" }));
  t.core["remote.send"]();
  await tick();
  check("frame: entries that were not measured are all carried", t.out()[0].queue.map(({ index }) => index).join() === "101,102");
});

await group("a frame that cannot be packed", async () => {
  /** A packager that throws for a frame that this function does not accept. */
  const strict = (accepts: (frame: Frame) => boolean): Packager =>
    watched((frame) => {
      if (!accepts(frame)) throw new RangeError("Invalid string length");
    });
  const actions = { echo: (payload: unknown) => payload };
  const s = sensor({ frame: Infinity }, { actions }, {}, strict((frame) => "error" in frame || frame.queue.length <= 3));
  await s.visit("alice");
  const four = await s.pass("alice", 100, [2, 3, 4, 5].map((index) => ({ index, call: "echo" })));
  check(
    "when a frame with the entries of a connection cannot be packed, the connection ends with failed, and nothing is thrown out of the core",
    kinds(four) === "alice failed" && s.held() === "" && s.closed.join() === "alice failed",
  );
  let broken = false;
  const t = sensor({}, { actions }, {}, strict(() => !broken));
  await t.visit("alice");
  broken = true;
  const none = await t.pass("alice", 100, [{ index: 2, call: "echo" }]);
  check("when its ended frame cannot be packed either, no frame is sent, and the connection still ends on this side", none.length === 0 && t.held() === "" && t.closed.join() === "alice failed");
});

await group("frame, one entry", async () => {
  const limits = { frame: 300 };
  const { ether, home, away, side } = await pair({ size: (text: string) => text.length, text: (length: number) => "x".repeat(length) }, limits, limits);
  const [visit] = away.state().connections.values();
  const [hosted] = home.state().connections.values();
  /** The length of the payload with which a frame that carries this entry alone, with a `sync` of 0, is 16 shorter than
   * the limit. */
  const room = (from: string, to: string, entry: object): number => 300 - 16 - JSON.stringify({ from, to, sync: 0, queue: [{ ...entry, payload: "" }] }).length;

  const most = room(visit.ownId, "sensor", { index: visit.next, call: "size" });
  const fits = await side.call("size", "x".repeat(most));
  const before = visit.next;
  const refused = await side.call("size", "x".repeat(most + 1)).catch(String);
  check(
    "frame: a call whose entry fits in a frame is sent, and a longer one rejects with a TypeError",
    fits === most && refused === "TypeError: the payload cannot be packed, or is longer than the frame limit",
  );
  check("frame: the rejected call has queued nothing, and the next one resolves", visit.next === before && visit.queue.length === 0 && (await side.call("size", "x")) === 1);

  const longest = room("sensor", visit.ownId, { index: hosted.next, reply: visit.next });
  const whole = await side.call("text", longest);
  const failed = await side.call("text", room("sensor", visit.ownId, { index: hosted.next, reply: visit.next }) + 1).catch(String);
  check("frame: a result that fits in a frame arrives, and a call with a longer result gets failed", whole.length === longest && failed === "PortalError: the value cannot be packed");

  // The largest `sync` is set in the record, because counting up to it would be too slow.
  let accepted = 300;
  while ((await codeOf(side.call("size", "x".repeat(accepted), { timeout: 1 }))) === "TypeError") accepted--;
  visit.sync = 4294967295;
  const sent = ether.sent.length;
  void codeOf(side.call("size", "x".repeat(accepted)));
  await tick();
  const [last] = ether.sent.slice(sent).map((data) => JSON.stringify(JSON.parse(String(data))));
  check("frame: the longest entry that a call can have fits in a frame with the largest sync too", last.includes('"sync":4294967295') && last.includes('"call":"size"') && last.length <= 300);
});

// ── connections and quiet ─────────────────────────────────────────────────────
await group("connections, visitors", async () => {
  const asked: string[] = [];
  const allow = (caller: Caller, action: string): boolean => (asked.push(`${caller.connection} ${action}`), true);
  const s = sensor({ connections: 2 }, { allow });
  await s.visit("alice");
  await s.visit("bob");
  const third = await s.enter("carol");
  check(
    "connections: when no slot can be freed, a visitor that allow accepts gets the ended frame with failed, and nothing is stored",
    asked.at(-1) === "carol @enter" && kinds(third) === "carol failed" && s.held() === "alice,bob" && s.closed.length === 0,
  );
  const t = sensor({ connections: 3 });
  await t.visit("alice");
  await t.visit("bob");
  check("connections: one below the limit, the same visitor enters", kinds(await t.enter("carol")) === "carol state" && t.held() === "alice,bob,carol");
});

await group("connections, not opened", async () => {
  const s = sensor({ connections: 3 });
  await s.visit("alice");
  s.of("alice").lastSeen = 0; // quiet for a very long time
  await s.enter("bob");
  await s.enter("carol");
  const fourth = await s.enter("dave");
  check(
    "connections: the oldest visitor whose connection has not opened loses its slot, with gone, and a quiet one keeps its slot",
    kinds(fourth) === "bob gone,dave state" && s.held() === "alice,carol,dave" && s.closed.length === 0,
  );
});

await group("quiet", async () => {
  const HOUR = 3600000;
  const s = sensor({ connections: 2, quiet: HOUR });
  await s.visit("alice");
  await s.visit("bob");
  s.of("alice").lastSeen -= 2 * HOUR;
  s.of("bob").lastSeen -= 5 * HOUR;
  const third = await s.enter("carol");
  check(
    "quiet: the visitor that has been quiet longest loses its slot: it gets the ended frame with gone, and so does its onClose",
    kinds(third) === "bob gone,carol state" && s.held() === "alice,carol" && s.closed.join() === "bob gone",
  );

  const t = sensor({ connections: 1, quiet: HOUR });
  await t.visit("alice");
  t.of("alice").lastSeen -= HOUR / 2;
  const early = kinds(await t.enter("bob"));
  t.of("alice").lastSeen -= HOUR;
  await t.pass("alice", 100);
  check(
    "quiet: a visitor keeps its slot until it has been quiet for that long, and any frame from it starts that time again",
    early === "bob failed" && kinds(await t.enter("bob")) === "bob failed" && t.held() === "alice",
  );
});

await group("Infinity", async () => {
  const s = sensor({ connections: 1, quiet: Infinity });
  await s.visit("alice");
  s.of("alice").lastSeen = 0;
  check("quiet, Infinity: a visitor whose connection has opened never loses its slot", kinds(await s.enter("bob")) === "bob failed" && s.held() === "alice");
  const t = sensor({ connections: Infinity });
  const visitors = Array.from({ length: 100 }, (_, n) => `visitor${n}`);
  for (const id of visitors) await t.visit(id);
  check("connections, Infinity: 100 visitors enter, and all keep their slots", t.held() === visitors.join());
});

await group("connections, onClose", async () => {
  /** A host with a slot for one visitor, which alice has and is quiet. */
  const full = async (onClose: () => void) => {
    const s = sensor({ connections: 1 }, { onClose });
    await s.visit("alice");
    s.of("alice").lastSeen = 0;
    return s;
  };
  const s = await full(() => {
    throw new Error("onClose broke");
  });
  const thrown = await s.enter("bob").catch(String);
  await tick();
  check(
    "connections: when the onClose of the visitor that loses its slot throws, the error propagates to the ether, and the new visitor has entered",
    thrown === "Error: onClose broke" && kinds(s.out()) === "alice gone,bob state" && s.held() === "bob",
  );
  const t = await full(() => t.core.unexpose("sensor"));
  check("connections: when that onClose unexposes the name, the new visitor's connection ends as well", kinds(await t.enter("bob")) === "alice gone,bob gone" && t.held() === "");
});

await group("connections, visits", async () => {
  /** A core that exposes "sensor" and also enters names. Its visits are never replied to, and count as they are. */
  const both = () => {
    const s = sensor({ connections: 2 }, {}, { random: counting() });
    return { ...s, open: () => watch(s.core.open("lamp")) };
  };
  const visits = (core: { state(): State }): number => [...core.state().connections.values()].filter((one) => !one.host).length;
  const s = both();
  const opened = [s.open(), s.open(), s.open()];
  await tick();
  s.out();
  check("connections: at the limit, open rejects with failed, and the other visits stay", opened.map((one) => one.code).join() === ",,failed" && visits(s.core) === 2);
  const entered = [kinds(await s.enter("alice")), kinds(await s.enter("bob"))];
  check("connections: visits are not counted as visitors", entered.join() === "alice state,bob state" && s.held() === "alice,bob" && visits(s.core) === 2);

  const t = both();
  await t.enter("alice");
  await t.enter("bob");
  const later = [t.open(), t.open(), t.open()];
  await tick();
  check("connections: visitors are not counted as visits", later.map((one) => one.code).join() === ",,failed" && visits(t.core) === 2 && t.held() === "alice,bob");
  t.core.close();
  const again = t.open();
  await tick();
  check("connections: a visit that has ended is not counted", !again.done && visits(t.core) === 1);
  t.core.close();
  s.core.close();
});

// ── entries ───────────────────────────────────────────────────────────────────
await group("entries, running calls", async () => {
  const ran: number[] = [];
  const settle: { [n: number]: () => void } = {};
  const wait = (n: number): Promise<number> => {
    ran.push(n);
    return new Promise((done) => (settle[n] = () => done(n)));
  };
  const s = sensor({ entries: 2 }, { actions: { wait }, allow: (_caller, action) => action !== "reset" });
  const calls = (...indexes: number[]): Entry[] => indexes.map((index) => ({ index, call: "wait", payload: index }));
  /** Each reply in these frames: its index, the call that it replies to, and its value or its code. */
  const replies = (frames: Sent[]): string => frames.flatMap(({ queue }) => queue.map(({ index, reply, payload, error }) => `${index}:${reply}:${error?.code ?? payload}`)).join();
  await s.visit("alice");
  const first = await s.pass("alice", 100, calls(2, 3, 4));
  check("entries: a host runs calls up to the limit, and replies to a further one with failed immediately", ran.join() === "2,3" && first[0].sync === 4 && replies(first) === "101:4:failed");
  const others = await s.pass("alice", 101, [{ index: 5, call: "reset" }, { index: 6, call: "nothing" }]);
  check("entries: at the limit, a call that runs no action gets the same reply as below it", replies(others) === "102:5:denied,103:6:unknown");
  settle[3]();
  await tick();
  const ended = s.out();
  const next = await s.pass("alice", 104, calls(7, 8));
  check("entries: when a call has ended, the next one runs", replies(ended) === "102:5:denied,103:6:unknown,104:3:3" && ran.join() === "2,3,7" && replies(next) === "105:8:failed");
});

await group("entries, unacknowledged replies", async () => {
  const s = sensor({ entries: 2 }, { actions: { echo: (payload) => payload } });
  await s.visit("alice");
  let left: Entry[] = [2, 3, 4, 5, 6].map((index) => ({ index, call: "echo", payload: index }));
  let sync = 100;
  const queued: number[] = [];
  const replies: string[] = [];
  // The visitor acknowledges each frame of the host, and resends the calls that the host has not accepted.
  while (left.length > 0 && queued.length < 5) {
    const [frame] = await s.pass("alice", sync, left);
    queued.push(s.of("alice").queue.length);
    for (const { index, reply, payload } of frame.queue) replies.push(`${(sync = index)}:${reply}:${payload}`);
    left = left.filter(({ index }) => index > frame.sync);
  }
  check(
    "entries: the replies of actions that end immediately count until they are acknowledged: five calls get five replies, at most two at a time",
    queued.join() === "2,2,1" && replies.join() === "101:2:2,102:3:3,103:4:4,104:5:5,105:6:6",
  );
});

await group("entries, this side's calls", async () => {
  const { away, side } = await pair({ echo: (payload) => payload }, {}, { entries: 3 });
  const calls = [1, 2, 3, 4].map((n) => watch(side.call("echo", n)));
  await tick();
  check(
    "entries: a call made one below the limit is sent, and one made at the limit rejects with failed",
    calls.map(({ code, value }) => code ?? value).join() === "1,2,3,failed",
  );
  check("entries: once the entries are acknowledged, a call is sent again: the connection has stayed", (await side.call("echo", 5)) === 5 && away.state().connections.size === 1);
  const again = await Promise.all([1, 2, 3, 4].map((n) => side.call("echo", n).catch(String)));
  check('entries: a call at the limit rejects with the message "too many waiting calls or replies"', again.join() === "1,2,3,PortalError: too many waiting calls or replies");
  for (const n of [1, 2, 3]) void codeOf(side.call("echo", n));
  side.close();
  check("entries: a call through a connection that has ended rejects with gone, also at the limit", (await codeOf(side.call("echo", 4))) === "gone");

  const s = sensor({ entries: 2 }, { actions: { echo: (payload) => payload } });
  await s.visit("alice");
  const { caller, pendingCalls } = s.of("alice");
  await s.pass("alice", 100, [{ index: 2, call: "echo" }, { index: 3, call: "echo" }]);
  const early = watch(caller.call("zero"));
  await s.pass("alice", 102);
  const [one, two] = [watch(caller.call("one")), watch(caller.call("two"))];
  await tick();
  check("entries: unacknowledged replies count as well: a host with that many rejects its own call, until they are acknowledged", early.code === "failed" && kinds(s.out()) === "alice state" && !one.done && !two.done);
  await s.pass("alice", 104); // the visitor acknowledges both calls, and replies to none
  const third = watch(caller.call("three"));
  await s.pass("alice", 104, [{ index: 4, reply: 103, payload: 1 }]);
  const fourth = watch(caller.call("four"));
  await tick();
  check(
    "entries: so do calls that were acknowledged and wait for their reply: a call rejects with failed, and after a reply one is sent again",
    third.code === "failed" && one.value === 1 && !two.done && !fourth.done && pendingCalls.size === 2,
  );
});

await group("entries, replies to a call with a long name", async () => {
  const s = sensor({}, { allow: (_caller, action) => !action.startsWith("secret") });
  await s.visit("alice");
  const names = ["secret", `secret${"x".repeat(200000)}`, "nothing", "n".repeat(200000), "@other", `@${"o".repeat(200000)}`];
  const [frame] = await s.pass("alice", 100, names.map((call, place) => ({ index: 2 + place, call })));
  const [denied, longDenied, ...unknown] = frame.queue.map(({ error }) => JSON.stringify(error));
  check(
    "entries: the replies denied and unknown are the same for any action name, so a visitor cannot make a host hold and resend a long one",
    frame.queue.map(({ error }) => error?.code).join() === "denied,denied,unknown,unknown,unknown,unknown" && denied === longDenied && new Set(unknown).size === 1,
  );
});

await group("entries, room for each reply", async () => {
  const settle: (() => void)[] = [];
  const s = sensor({ entries: 2 }, { actions: { wait: () => new Promise<void>((done) => settle.push(done)) } });
  await s.visit("alice");
  await s.pass("alice", 100, [{ index: 2, call: "wait" }, { index: 3, call: "wait" }]);
  const calls = ["one", "two", "three"].map((action) => watch(s.of("alice").caller.call(action)));
  for (const done of settle) done();
  await tick();
  const [last] = s.out().slice(-1);
  check(
    "entries: a host at the limit makes calls up to the same limit, and queues every reply, so it has at most twice that many unacknowledged entries",
    calls.map(({ code }) => code).join() === ",,failed" && last.queue.map(({ call, reply }) => call ?? reply).join() === "one,two,2,3",
  );
});

await group("entries, a visitor", async () => {
  const v = node({ entries: 1 }, { random: () => 99 });
  /** Passes the visitor a frame from the host "sensor", and returns what the visitor sent. */
  const pass = async (sync: number, queue: Entry[]): Promise<Sent[]> => {
    v.core["local.receive"]({ data: JSON.stringify({ from: "sensor", to: "0000006300000063", sync, queue }) });
    await tick();
    return v.out();
  };
  const opening = v.core.open({ id: "sensor", actions: { name: async () => "alice" } });
  await pass(1, [{ index: 100, reply: 1 }]);
  const side = await opening;
  void codeOf(side.call("read"));
  const full = await codeOf(side.call("read"));
  const [last] = (await pass(1, [{ index: 101, call: "name" }, { index: 102, call: "name" }])).slice(-1); // the host has not acknowledged `read`
  check(
    "entries: a visitor at the limit still accepts and runs every call of its host",
    full === "failed" && last.sync === 102 && last.queue.map(({ index, call, reply, payload }) => `${index}:${call ?? `${reply}:${payload}`}`).join() === "2:read,3:101:alice,4:102:alice",
  );
  side.close();

  const echo = { echo: (payload: unknown) => payload };
  const both = await pair(echo, { entries: 4 }, { entries: 4 }, echo);
  const numbers = [1, 2, 3, 4];
  const calls = [both.side, both.caller].flatMap(({ call }) => numbers.map((n) => call("echo", n, { timeout: 500 }).catch((error) => error.code)));
  check("entries: when both sides make as many calls as the limit at the same time, all of them resolve", (await Promise.all(calls)).join() === [...numbers, ...numbers].join());
});

await group("entries, actions that run for a while", async () => {
  let running = 0;
  let most = 0;
  const slow = async (n: number): Promise<number> => {
    most = Math.max(most, ++running);
    await tick(5);
    running--;
    return n;
  };
  const { side } = await pair({ slow }, { entries: 4 });
  const outcomes = await Promise.all(Array.from({ length: 20 }, (_, n) => side.call("slow", n, { timeout: 2000 }).catch((error) => error.code)));
  check(
    "entries: of 20 calls of an action that runs for 5 milliseconds, 4 run at the same time, and the others reject with failed. After that, a call runs again",
    most === 4 && outcomes.join() === [0, 1, 2, 3, ...Array(16).fill("failed")].join() && (await side.call("slow", 5)) === 5,
  );
});

await group("entries, actions that wait for their visitor", async () => {
  /** What becomes of this many calls of an action that calls its visitor back, and of a call that the visitor makes
   * before it replies to those. The replies that the actions wait for are behind that call. */
  const checkouts = async (many: number, homeLimits: Partial<Limits>, awayLimits: Partial<Limits>): Promise<string> => {
    const checkout = async (n: number, caller: Caller): Promise<string> => `${n} ${await caller.call("name")}`;
    const name = async (): Promise<string> => {
      await tick(20);
      return "alice";
    };
    const { side } = await pair({ checkout, price: () => 5 }, homeLimits, awayLimits, { name });
    const call = (action: string, payload?: number): Promise<string> => side.call(action, payload, { timeout: 2000 }).catch((error) => error.code);
    const calls = Array.from({ length: many }, (_, n) => call("checkout", n));
    await tick(5);
    const more = await call("price");
    const resolved = (await Promise.all(calls)).filter((value, n) => value === `${n} alice`).length;
    return `${resolved} resolved, then ${more}, then ${await call("price")}`;
  };
  check(
    "entries: with the default limits on both sides, 256 actions that wait for their visitor all resolve, also when it calls again in the meantime",
    (await checkouts(256, {}, {})) === "256 resolved, then failed, then 5",
  );
  check("entries: the same holds for a host with a smaller limit than its visitor", (await checkouts(4, { entries: 4 }, {})) === "4 resolved, then failed, then 5");
});

for (const ether of ethers) ether.sent.forEach(keep);
finish();
