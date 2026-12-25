// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// When a core sends a frame, and what each frame carries. First, two cores on a medium whose time the test controls
// make 3,300 calls in several ways, and the test counts the frames per call early and late in the run: a number that
// grows means that frames stay in transit. Then the same calls while waiting frames are replaced, single lost frames, a
// host that accepts only some of the calls of a frame, a host that can send only in a response, and a visitor whose id
// is in use. Nothing resends in this file, except where a test does it.
//
//   FRAMES_OUT=frames.jsonl node tests/frames.ts
//
// also appends some of the frames that the cores sent to the file, one per line.

import { createCore, type Actions, type Caller, type Core, type Entry, type Limits, type Side } from "../src/index.ts";
import { check, counting, finish, group, keep, tick, watch } from "./support/harness.ts";
import { createMedium, type MediumOptions, type Read } from "./support/medium.ts";

/** When the action of a call ends: immediately, some steps later, or at the end of the run. */
type Ends = "immediately" | number | "at the end";

/** Two cores on a medium. `home` exposes "sensor", and `away` has entered it. Both have the action `double`, whose calls
 * end as `ends` states. `ran` counts how often the action ran for each number. `limits` are those of `home`. */
const connected = async (options: MediumOptions & { ends?: Ends; limits?: Partial<Limits> } = {}) => {
  const { ends = "immediately", limits } = options;
  const medium = createMedium(options);
  const ran = new Map<number, number>();
  let release = (): void => {}; // the end of the run
  const released = new Promise<void>((done) => (release = done));
  const actions: Actions = {
    double: (n: number) => {
      ran.set(n, (ran.get(n) ?? 0) + 1);
      return ends === "immediately" ? n * 2 : (ends === "at the end" ? released : medium.wait(ends)).then(() => n * 2);
    },
  };
  const home = createCore({ ether: medium.home, extend: { random: counting() }, limits });
  const away = createCore({ ether: medium.away, extend: { random: counting(1000) } });
  const callers: Caller[] = [];
  home.expose({ id: "sensor", actions, allow: () => true, onOpen: (caller) => void callers.push(caller) });
  const opening = watch(away.open({ id: "sensor", actions }));
  for (let step = 0; step < 100 && (callers.length === 0 || medium.busy()); step++) await medium.step();
  return { medium, home, away, visitor: opening.value as Side, host: callers[0], ran, release };
};
type Pair = Awaited<ReturnType<typeof connected>>;

const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);

/** This side's unacknowledged entries, in a core with one connection. */
const queueOf = (core: Core) => [...core.state().connections.values()][0]?.queue ?? [];

// ── many calls ────────────────────────────────────────────────────────────────

/** A way to make many calls: with callers that each call again `gap` steps after their reply, on either side, or with a
 * host that calls at each step, whatever has been replied to. `frames` is the number of frames that a call takes. */
type Load = { name: string; frames: number; latency: number; visitors?: number; hosts?: number; gap?: number; paced?: boolean; ends?: Ends; limits?: Partial<Limits> };
const LOADS: Load[] = [
  { name: "a loop that calls again in the run in which the reply arrives", frames: 2, latency: 3, visitors: 1, gap: 0 },
  { name: "a loop that calls again a step after the reply", frames: 3, latency: 3, visitors: 1, gap: 1 },
  { name: "four callers on one side", frames: 3, latency: 3, visitors: 4, gap: 1 },
  { name: "four callers on each side", frames: 3, latency: 3, visitors: 4, hosts: 4, gap: 1 },
  { name: "four callers on each side, whose calls end 7 steps later", frames: 4.25, latency: 3, visitors: 4, hosts: 4, gap: 1, ends: 7 },
  { name: "a host that calls at each step, 5 steps away from a visitor that replies immediately", frames: 3, latency: 5, paced: true },
  { name: "the same host, with a visitor that replies 20 steps later", frames: 4, latency: 5, paced: true, ends: 20 },
  { name: "the same host, with a visitor that does not reply during the run", frames: 2, latency: 5, paced: true, ends: "at the end", limits: { entries: Infinity } },
];
const CALLS = 3300;
/** The most frames that a run sends. A run in which frames accumulate stops here. */
const MOST = 60000;
/** After this many steps in which no frame is in transit or waits, no further call or reply comes. */
const IDLE = 40;

/** Makes the calls of a load. Returns how many calls were made, replied to with the right value, and refused, and the
 * number of frames that had been sent before each hundredth call. */
const makeCalls = async ({ visitors = 0, hosts = 0, gap = 0, paced = false }: Load, { medium, visitor, host, release }: Pair) => {
  const count = { made: 0, replied: 0, refused: 0 };
  const before = new Map<number, number>();
  const next = (): number => {
    if (count.made % 100 === 0) before.set(count.made, medium.sent.length);
    return count.made++;
  };
  let idle = 0;
  const step = async (): Promise<void> => {
    await medium.step();
    idle = medium.busy() ? 0 : idle + 1;
  };
  const going = (): boolean => count.made <= CALLS && medium.sent.length < MOST && idle < IDLE;
  const ended = (n: number, value: number): void => void (value === n * 2 && count.replied++);
  const loop = async (side: Pick<Side, "call">, first: number): Promise<void> => {
    await medium.wait(first);
    while (going()) {
      const n = next();
      ended(n, await side.call<number>("double", n)); // the next call is made in this run when `gap` is 0
      if (gap > 0) await medium.wait(gap);
    }
  };
  const refuse = (): void => void count.refused++;
  for (let first = 1; first <= visitors; first++) loop(visitor, first).catch(refuse);
  for (let first = 1; first <= hosts; first++) loop(host, first).catch(refuse);
  while (going()) {
    if (paced) {
      const n = next();
      host.call<number>("double", n).then((value) => ended(n, value), refuse);
    }
    await step();
  }
  release();
  for (idle = 0; idle < IDLE && medium.sent.length < MOST; ) await step();
  return { count, before };
};

/** Whether each call has run once and has one reply, and nothing is left to send. */
const settled = ({ made, replied, refused }: { made: number; replied: number; refused: number }, { medium, home, away, ran }: Pair): boolean =>
  made > CALLS && replied === made && refused === 0 && ran.size === made && [...ran.values()].every((times) => times === 1) && queueOf(home).length + queueOf(away).length === 0 && !medium.busy();

await group("many calls", async () => {
  for (const load of LOADS) {
    const pair = await connected(load);
    const { count, before } = await makeCalls(load, pair);
    /** The frames per call for the 300 calls after this one, or nothing if the run stopped before their end. */
    const after = (call: number): number | undefined => {
      const [from, to] = [before.get(call), before.get(call + 300)];
      return from === undefined || to === undefined ? undefined : (to - from) / 300;
    };
    const [early, late] = [after(300), after(3000)];
    const shown = [
      `${early?.toFixed(2) ?? "unknown"} frames per call after 300 calls`,
      late === undefined ? `the run stopped at call ${count.made}, after ${pair.medium.sent.length} frames` : `${late.toFixed(2)} after 3,000`,
      ...(count.refused > 0 ? [`${count.refused} calls refused`] : []),
    ];
    // Where the windows of 300 calls begin and end makes a difference of a few frames.
    check(`${load.name}: ${shown.join(", ")}`, [early, late].every((one) => one !== undefined && Math.abs(one - load.frames) < 0.05) && count.refused === 0);
    check(`${load.name}: each call runs once and gets one reply, and nothing is left to send`, settled(count, pair));
    for (const { data } of pair.medium.sent.slice(0, 500)) keep(data);
  }
});

await group("many calls, while waiting frames are replaced", async () => {
  // An end can send one frame every 4 steps, so many frames wait, and are replaced by the next one before they leave. A
  // loop with one caller never has a second frame to send while one waits.
  for (const load of LOADS.filter(({ visitors }) => visitors !== 1)) {
    const pair = await connected({ ...load, every: 4 });
    const { count } = await makeCalls(load, pair);
    const [replaced, sent] = [pair.medium.count.replaced, pair.medium.sent.length];
    check(`${load.name}, with ${replaced} of ${sent} frames replaced: each call runs once and gets one reply, and nothing is left to send`, settled(count, pair) && replaced > sent / 3);
  }
});

// ── what a frame carries ──────────────────────────────────────────────────────

/** The entries of each frame from one end: the number that each call carries, or the reply's. */
const carried = ({ medium }: Pair, from: "home" | "away", since: number): string =>
  medium.sent
    .slice(since)
    .filter((frame) => frame.from === from)
    .map(({ data }) => `[${(JSON.parse(data) as Read).queue?.map(({ payload }) => payload).join(" ")}]`)
    .join(" ");

await group("a host that accepts only some of the calls of a frame", async () => {
  // The host accepts a call only while it has fewer than 2 unacknowledged replies.
  const pair = await connected({ limits: { entries: 2 } });
  const { medium, visitor } = pair;
  const since = medium.sent.length;
  const calls = [1, 2, 3, 4, 5].map((n) => watch(visitor.call("double", n)));
  for (let step = 0; step < 20; step++) await medium.step();
  check(
    "an entry that the other side has not accepted is in the next frame that this side sends after a frame of the other side, until it is accepted",
    carried(pair, "away", since) === "[1 2 3 4 5] [3 4 5] [5] []" && calls.map(({ value }) => value).join() === "2,4,6,8,10",
  );
});

await group("a frame that is lost", async () => {
  let losing = true;
  const pair = await connected({ loses: ({ queue }) => losing && queue?.some(({ payload }) => payload === 1 || payload === 100) === true });
  const { medium, visitor, away, home } = pair;
  const steps = async (): Promise<void> => {
    for (let step = 0; step < 20; step++) await medium.step();
  };
  const since = medium.sent.length;
  const lost = watch(visitor.call("double", 1));
  await steps();
  const alone = `${lost.done} ${carried(pair, "away", since)}`;
  losing = false;
  const next = watch(visitor.call("double", 2));
  await steps();
  check("the frame that carries the next call carries the entries of a lost frame too", alone === "false [1]" && lost.value === 2 && next.value === 4 && carried(pair, "away", since).startsWith("[1] [1 2] "));

  losing = true;
  const again = medium.sent.length;
  const resent = watch(visitor.call("double", 100));
  await steps();
  const before = resent.done;
  losing = false;
  for (const core of [home, away]) core["remote.send"](); // the resend interval of an ether
  await steps();
  check("after the resend interval, a frame carries the entries of a lost frame again", !before && resent.value === 200 && carried(pair, "away", again).startsWith("[100] [100] ") && pair.ran.get(100) === 1);
  for (const core of [home, away]) core["remote.send"]();
  const left = medium.sent.length;
  await steps();
  check("the resend interval sends no frame for a connection without unacknowledged entries", medium.sent.length === left);
  for (const { data } of medium.sent) keep(data);
});

// ── a host that can send only in a response ───────────────────────────────────

/** A host "sensor", by hand. `ask` passes it a frame of the visitor "alice", and returns the frames that the host has
 * sent in return when everything that the frame triggered has run. Any other frame of the host is lost, as over HTTP
 * while no request is open. The host counts from 101. */
const responding = async (onlyResponds: boolean) => {
  let response: string[] = [];
  const release: (() => void)[] = [];
  const core = createCore({ ether: { attach: () => {}, send: ({ data }) => void response.push(keep(data)) }, extend: { random: () => 100 } });
  core.expose({ id: "sensor", actions: { read: () => 21, later: () => new Promise<number>((done) => release.push(() => done(22))) }, allow: () => true });
  const ask = async (sync: number, ...queue: Entry[]): Promise<string> => {
    response = [];
    core["local.receive"]({ data: JSON.stringify({ from: "alice", to: "sensor", sync, queue }), link: 1, onlyResponds });
    await tick();
    return response.map((data) => (JSON.parse(data) as Required<Read>)).map(({ sync, queue }) => `${sync} [${queue.map(({ reply, payload }) => `${reply}:${payload}`).join(" ")}]`).join(" and ");
  };
  await ask(0, { index: 1, call: "@enter" });
  await ask(101);
  return { ask, release: async (): Promise<void> => (release.splice(0).forEach((done) => done()), tick()) };
};

await group("a host that can send only in a response", async () => {
  const calls: Entry[] = [2, 3, 4].map((index) => ({ index, call: "later" }));
  for (const [name, next, response] of [
    ["a new call", [...calls, { index: 5, call: "read" }], "5 [2:22 3:22 4:22 5:21]"],
    ["the same entries again", calls, "4 [2:22 3:22 4:22]"],
    ["no entry", [], "4 [2:22 3:22 4:22]"],
  ] as [string, Entry[], string][]) {
    const { ask, release } = await responding(true);
    const acknowledged = await ask(101, ...calls);
    await release(); // the replies are queued while no request is open
    check(`three replies that are queued while no request is open are in one frame, the response to the visitor's next frame, when that carries ${name}`, acknowledged === "4 []" && (await ask(101, ...next)) === response);
  }

  const call: Entry = { index: 2, call: "read" };
  const only = await responding(true);
  const lost = await only.ask(101, call);
  check(
    "when a response is lost, the same frame again gets the unacknowledged reply in its response, and so does a frame with no entry",
    lost === "2 [2:21]" && (await only.ask(101, call)) === lost && (await only.ask(101)) === lost,
  );
  check("a frame that acknowledges everything, and has no entries, gets no frame in return", (await only.ask(102)) === "");
  const other = await responding(false);
  const first = await other.ask(101, call);
  check("over any other link, the same two frames get no frame in return", first === "2 [2:21]" && (await other.ask(101, call)) === "" && (await other.ask(101)) === "");
});

// ── a visitor whose id is in use ──────────────────────────────────────────────

await group("a visitor that enters with an id for which the host has a connection", async () => {
  /** Another visitor on the same medium draws the same numbers, so it has the same id, and the first one receives nothing
   * more. The first one has made this many calls. Returns how many frames are sent in 200 steps from the first frame
   * on, and how many more after a resend interval. */
  const entering = async (calls: number) => {
    const { medium, home, visitor } = await connected();
    for (let n = 1; n <= calls; n++) void watch(visitor.call("double", n));
    for (let step = 0; step < 20; step++) await medium.step();
    const second = createCore({ ether: medium.away, extend: { random: counting(1000) } });
    let from = medium.sent.length;
    const opening = watch(second.open("sensor"));
    const frames: number[] = [];
    for (let interval = 0; interval < 2; interval++) {
      if (interval > 0) for (const core of [home, second]) core["remote.send"]();
      for (let step = 0; step < 200; step++) await medium.step();
      frames.push(medium.sent.length - from);
      from = medium.sent.length;
    }
    const held = home.state().connections.size;
    second.close();
    return { frames: frames.join(), code: opening.code, held };
  };
  const [fresh, used] = [await entering(0), await entering(1)];
  check(
    `if the host has accepted only @enter in that connection, the new visitor gets one frame in return: 2 frames in 200 steps, and 2 more after each resend interval${fresh.frames === "2,2" ? "" : `, but it is ${fresh.frames}`}`,
    same(fresh, { frames: "2,2", code: undefined, held: 1 }),
  );
  check(
    `if the host has accepted a call in that connection, open rejects with gone after 3 frames, the host has forgotten the connection, and nothing more is sent${used.frames === "3,0" ? "" : `, but it is ${used.frames}`}`,
    same(used, { frames: "3,0", code: "gone", held: 0 }),
  );
});

finish();
