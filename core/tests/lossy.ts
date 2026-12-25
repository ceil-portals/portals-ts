// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// Two cores whose frames are lost, duplicated and reordered on their way to a local ether, and whose connections
// resend their frame while they have unacknowledged entries: every call still resolves to its value, and every action
// runs once.
//
// The chances come from a seed, and each core draws its numbers from its own counter, so every run is the same.
//
//   FRAMES_OUT=frames.jsonl node tests/lossy.ts
//
// also appends every frame that a core sent to the file, one per line.

import { createCore, type Ether, type Core } from "../src/index.ts";
import { createLocalEther } from "../../ether/src/index.ts";
import { check, counting, finish, group, keep, tick, watch } from "./support/harness.ts";

type Chances = { lose?: number; double?: number; reorder?: number };

const chances = { lose: 0.2, double: 0.2, reorder: 0.2 };

/** A random number from 0 up to 1, with the same sequence for the same seed. */
const seeded = (seed: number) => (): number => {
  seed = (seed + 0x6d2b79f5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
};

/** A rough way out: each function passed to it is dropped, runs twice, or waits until a later one has passed it, each
 * by its chance from 0 to 1 and by the seed. */
const rough = ({ lose = 0, double = 0, reorder = 0 }: Chances, seed: number) => {
  const chance = seeded(seed);
  const held: (() => void)[] = []; // what waits for a later one to pass it
  return (hand: () => void): void => {
    if (chance() < lose) return;
    const copies = chance() < double ? 2 : 1;
    for (let copy = 0; copy < copies; copy++) {
      if (chance() < reorder) held.push(hand);
      else for (const one of [hand, ...held.splice(0)]) one();
    }
  };
};

await group("the rough way out", async () => {
  /** What is left of fifty frames, passed to a rough way out one after the other. */
  const arrivals = (seed: number): number[] => {
    const out = rough(chances, seed);
    const arrived: number[] = [];
    for (let frame = 0; frame < 50; frame++) out(() => void arrived.push(frame));
    return arrived;
  };
  const [one, again, other] = [arrivals(7), arrivals(7), arrivals(8)];
  const lost = Array.from({ length: 50 }, (_, frame) => frame).filter((frame) => !one.includes(frame)).length;
  const doubled = one.filter((frame, at) => one.indexOf(frame) !== at).length;
  const passed = one.filter((frame, at) => at > 0 && frame < one[at - 1]).length;
  check("it loses frames, doubles frames, and lets a later frame pass an earlier one", lost > 0 && doubled > 0 && passed > 0);
  check("the same seed gives the same run, and another seed another", one.join() === again.join() && one.join() !== other.join());
});

await group("the local ether", async () => {
  const calm = createLocalEther();
  const arrived: unknown[] = [];
  const end = { "local.receive": () => {} } as unknown as Core;
  calm.peer({ who: "alice" }).attach(undefined, end);
  calm.attach(undefined, { ...end, "local.receive": (arrival) => void arrived.push(arrival.data, arrival.who) });
  calm.peer().send({ data: "to the first end", link: undefined }, end);
  const inside = arrived.length;
  await tick();
  check(
    "a frame arrives after the current turn, never inside ether.send, and with who its sender was said to be",
    inside === 0 && arrived.join() === "to the first end," && calm.sent.join() === "to the first end",
  );
});

await group("sending again", async () => {
  // Two ends of one medium hold a connection with nothing left to acknowledge. A third core is on an end with no
  // peer: its frames reach nobody, so the `@enter` of its visit is never acknowledged. A timer asks all three to
  // resend.
  const medium = createLocalEther();
  const nowhere = createLocalEther();
  const home = createCore({ ether: medium, extend: { random: counting() } });
  const away = createCore({ ether: medium.peer(), extend: { random: counting(1000) } });
  const lone = createCore({ ether: nowhere, extend: { random: counting(2000) } });
  home.expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true });
  const sensor = await away.open("sensor");
  const read = await sensor.call("read");
  const entering = watch(lone.open("nowhere"));
  await tick();
  const before = { lonely: nowhere.sent.length, settled: medium.sent.length };
  const clock = setInterval(() => {
    for (const core of [home, away, lone]) core["remote.send"]();
  }, 5);
  for (let waited = 0; nowhere.sent.length < 5 && waited < 200; waited++) await tick(1);
  clearInterval(clock);
  check(
    "remote.send with no connection: a connection with an entry that is not confirmed sends its frame again, each time it is asked",
    read === 21 && before.lonely === 1 && nowhere.sent.length === 5 && new Set(nowhere.sent).size === 1 && !entering.done,
  );
  check("a connection with nothing left to confirm sends nothing", before.settled > 0 && medium.sent.length === before.settled);

  for (const core of [home, away, lone]) core.close();
  for (const ether of [medium, nowhere]) ether.sent.forEach(keep);
});

const numbers = Array.from({ length: 200 }, (_, n) => n);
/** The limit of each call and each `open` while a timer resends. The timer keeps Node running, so without a limit, a
 * test whose frame does not arrive would wait forever instead of failing. */
const LIMIT = { timeout: 1000 };

/** Two cores that each expose actions under a name and visit the other's: 200 calls each way at the same time, then
 * 30 one after the other, each with a call back in the middle. Every frame of theirs goes a rough way out to the ether,
 * and every 5 milliseconds each core resends what is unacknowledged. Returns the results of the calls, how often each
 * action ran, and how many frames were sent. */
const run = async (how: Chances) => {
  const ether = createLocalEther();
  const out = rough(how, 7);
  const sent: unknown[] = [];
  const coreOn = (end: Ether, from: number): Core =>
    createCore({
      ether: end,
      extend: (base) => ({
        random: counting(from),
        "ether.send": (frame, core) => {
          sent.push(keep(frame.data));
          out(() => base["ether.send"](frame, core));
        },
      }),
    });
  const [left, right] = [coreOn(ether, 0), coreOn(ether.peer(), 1000)];
  // The medium silently loses frames, and the core has no resend timer, so this one makes each core resend.
  const clock = setInterval(() => {
    left["remote.send"]();
    right["remote.send"]();
  }, 5);
  const ran = new Map<string, number>();
  const double = (side: string) => (n: number) => {
    ran.set(`${side} ${n}`, (ran.get(`${side} ${n}`) ?? 0) + 1);
    return n * 2;
  };
  left.expose({ id: "left", actions: { double: double("left"), relay: async (n: number, caller) => (await caller.call("add", n)) + 1 }, allow: () => true });
  right.expose({ id: "right", actions: { double: double("right") }, allow: () => true });
  const [toRight, toLeft] = await Promise.all([left.open({ id: "right", ...LIMIT }), right.open({ id: "left", actions: { add: (n: number) => n + 100 }, ...LIMIT })]);
  const atOnce = await Promise.all([
    Promise.all(numbers.map((n) => toRight.call("double", n, LIMIT))),
    Promise.all(numbers.map((n) => toLeft.call("double", n, LIMIT))),
  ]);
  const inTurn: number[] = [];
  for (let n = 0; n < 30; n++) inTurn.push(await toLeft.call("relay", n, LIMIT));
  clearInterval(clock);
  left.close();
  right.close();
  return { atOnce, inTurn, ran, sent: sent.length };
};

await group("many calls", async () => {
  const clean = await run({});
  const { atOnce, inTurn, ran, sent } = await run(chances);
  const doubles = numbers.map((n) => n * 2).join();
  check("over a rough way out, 200 calls each way at once all come to their value", atOnce[0].join() === doubles && atOnce[1].join() === doubles);
  check("and every action ran exactly once", ran.size === 400 && [...ran.values()].every((times) => times === 1));
  check(
    "30 calls one after the other, each with a call back in the middle, all come to their value",
    inTurn.join() === numbers.slice(0, 30).map((n) => n + 101).join(),
  );
  check(
    "what was lost was sent again: more frames were sent than over a clean way out, where the same calls come to the same values",
    sent > clean.sent && clean.atOnce.join() === atOnce.join() && clean.inTurn.join() === inTurn.join(),
  );
});

finish();
