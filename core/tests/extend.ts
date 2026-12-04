// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// `extend`: a member replaced, a member wrapped, a member added, the state looked into and replaced by one of the
// program's own, and a portal driven by hand.
//
//   FRAMES_OUT=frames.jsonl node tests/extend.ts
//
// also appends every frame that a portal sent to the file, one per line.

import { createPortal, type Ether, type Portal, type Side, type State } from "../src/index.ts";
import { createLocalEther, type LocalEther } from "../../ether/src/index.ts";
import { check, codeOf, counting, finish, group, keep, tick, watch } from "./support/harness.ts";

const ethers: LocalEther[] = [];

/** The first end of a new medium. */
const medium = (): LocalEther => {
  const ether = createLocalEther();
  ethers.push(ether);
  return ether;
};

/** The frames that an end of this medium sent, read back. */
const framesOf = (ether: LocalEther): { from: string; queue?: { index: number }[] }[] => ether.sent.map((data) => JSON.parse(String(data)));

await group("an object", async () => {
  const ether = medium();
  const home = createPortal({ ether, extend: { random: () => 41, allow: ({ action }) => action !== "secret" } });
  const away = createPortal({ ether: ether.peer(), extend: { random: counting() } });
  home.expose({ id: "club", actions: { hello: () => "hi", secret: () => "never" }, allow: () => true });
  const club = await away.open("club");
  check(
    "an object replaces a member: the portal asks the new allow, whatever the name's own says",
    (await codeOf(club.call("secret"))) === "denied" && (await club.call("hello")) === "hi",
  );
  check("an object replaces a member: the host counts from what the new random gave", framesOf(ether).find((frame) => frame.from === "club")?.queue?.[0]?.index === 42);
  check(
    "every function of the ether enters the scope under its own name, and nothing else that the ether holds",
    "etherSend" in home && "peer" in home && !("sent" in home),
  );
});

await group("the state", async () => {
  const ether = medium();
  const home = createPortal({ ether, extend: { random: () => 41 } });
  const away = createPortal({ ether: ether.peer(), extend: { random: counting() } });
  home.expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true });
  const sensor = await away.open("sensor");
  await tick();
  const { exposed, connections } = home.state();
  const [record] = connections.values();
  const next = record.next;
  await sensor.call("read");
  check(
    "state gives what is exposed by id and the connections by key, and a connection is one record that is changed in place",
    exposed.get("sensor")?.id === "sensor" && connections.size === 1 && connections.get(record.key) === record && next === 43 && record.next === 44,
  );
  connections.delete(record.key);
  check(
    "a record that is taken out of the state is a connection the portal does not know: the visitor's next call is answered with gone",
    (await codeOf(sensor.call("read"))) === "gone" && away.state().connections.size === 0,
  );
  const odd = ["__proto__", "constructor", "toString"];
  check("a key that a plain object would inherit finds nothing in the state", odd.every((name) => exposed.get(name) === undefined && connections.get(name) === undefined));
});

await group("a function", async () => {
  const ether = medium();
  const arrived: unknown[] = [];
  const left: unknown[] = [];
  const home = createPortal({
    ether,
    extend: (base) => ({
      receive: (arrival, portal) => {
        arrived.push((portal.unpack(arrival.data) as { to: unknown }).to);
        return base.receive(arrival, portal);
      },
      etherSend: (frame, portal) => {
        left.push((portal.unpack(frame.data) as { from: unknown }).from);
        return base.etherSend(frame, portal);
      },
    }),
  });
  const away = createPortal({ ether: ether.peer(), extend: { random: counting() } });
  home.expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true });
  const sensor = await away.open("sensor");
  const read = await sensor.call("read");
  check(
    "a function of the members so far wraps a member: the replacement reaches the one it replaced through base",
    read === 21 && arrived.length >= 2 && arrived.every((to) => to === "sensor"),
  );
  check("base holds the ether's members too, so etherSend is wrapped the same way", left.length >= 2 && left.every((from) => from === "sensor"));
});

await group("a new member", async () => {
  type Counting = Portal & { count(what: string): number };
  const ether = medium();
  const counts: { [what: string]: number } = {};
  const home = createPortal({
    ether,
    extend: (base) => ({
      count: (what: string) => (counts[what] = (counts[what] ?? 0) + 1),
      etherSend: (frame, portal) => {
        (portal as Counting).count("frames");
        return base.etherSend(frame, portal);
      },
      take: (taken, portal) => {
        if ("call" in taken.entry) (portal as Counting).count(taken.entry.call);
        return base.take(taken, portal);
      },
    }),
  }) as Counting;
  const away = createPortal({ ether: ether.peer(), extend: { random: counting() } });
  home.expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true });
  const sensor = await away.open("sensor");
  await sensor.call("read");
  await sensor.call("read");
  await tick();
  const sent = framesOf(ether).filter((frame) => frame.from === "sensor").length;
  check(
    "a new member is added: other members reach it through the portal, and so does the program",
    counts.read === 2 && counts.frames === sent && sent > 0 && home.count("asked") === 1,
  );
});

/** A state of the program's own: two Maps that count how often a record is looked up, and how often one is put or
 * taken out. */
const ownState = () => {
  const used = { reads: 0, writes: 0 };
  class Counted<Value> extends Map<string, Value> {
    get(key: string): Value | undefined {
      used.reads++;
      return super.get(key);
    }
    set(key: string, value: Value): this {
      used.writes++;
      return super.set(key, value);
    }
    delete(key: string): boolean {
      used.writes++;
      return super.delete(key);
    }
  }
  const state: State = { exposed: new Counted(), connections: new Counted() };
  return { state, used };
};

await group("a state of the program's own", async () => {
  const ether = medium();
  const [here, there] = [ownState(), ownState()];
  const home = createPortal({ ether, extend: { state: () => here.state, random: counting() } });
  const away = createPortal({ ether: ether.peer({ who: "alice" }), extend: { state: () => there.state, random: counting(1000) } });
  const seen: string[] = [];
  home.expose({
    id: "shop",
    actions: { greet: async (_payload, caller) => `hello ${await caller.call("name")}`, hang: () => new Promise(() => {}) },
    allow: () => true,
    onOpen: (caller) => void seen.push(`open ${caller.who}`),
    onClose: (caller, error) => void seen.push(`close ${caller.who} ${error.code}`),
  });
  const shop = await away.open({ id: "shop", actions: { name: () => "alice" } });
  const greeted = [await shop.call("greet"), await shop.call("greet")];
  const kept = here.state.connections.size === 1 && there.state.connections.size === 1 && here.state.exposed.has("shop");
  const hanging = watch(shop.call("hang"));
  await tick();
  home.close();
  await tick();
  check(
    "the member state is replaced: the portals work over a state of the program's own",
    greeted.join() === "hello alice,hello alice" && hanging.code === "gone" && seen.join() === "open alice,close alice gone",
  );
  check(
    "all of the state is in the program's two Maps: the records were there while the connection lasted, and are gone after it",
    kept && here.used.reads > 0 && here.used.writes > 0 && here.state.connections.size + there.state.connections.size + here.state.exposed.size === 0,
  );
});

/** Two ends whose medium has to be asked: a frame waits in the other end's box until that end polls. Each end brings
 * `poll`, a member of its own that the core knows nothing of. */
const boxes = () => {
  const waiting: { [end: string]: string[] } = { home: [], away: [] };
  const end = (mine: string, theirs: string): Ether<string> & { poll(payload: unknown, portal: Portal): void } => ({
    etherAttach: () => {},
    etherSend: ({ data }) => void waiting[theirs].push(keep(data)),
    poll: (_, portal) => {
      for (const data of waiting[mine].splice(0)) portal.receive({ data });
    },
  });
  return { waiting, home: end("home", "away"), away: end("away", "home") };
};

await group("by hand", async () => {
  const ether = boxes();
  /** A portal that sends nothing by itself: what `soon` is given waits until `turn` runs it, after the ether's `poll`. */
  const byHand = (end: Ether<string>, from: number) => {
    const due: (() => void)[] = [];
    const portal = createPortal({ ether: end, extend: { soon: (run) => void due.push(run), random: counting(from) } }) as Portal & { poll(): void };
    const turn = (): void => {
      portal.poll();
      for (const run of due.splice(0)) run();
    };
    return { portal, turn };
  };
  const [home, away] = [byHand(ether.home, 0), byHand(ether.away, 1000)];
  const turn = (): void => {
    away.turn();
    home.turn();
  };
  home.portal.expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true });
  const opening = watch(away.portal.open("sensor"));
  await tick();
  check(
    "with soon replaced by a list that the program runs, a portal sends no frame by itself",
    ether.waiting.home.length + ether.waiting.away.length === 0 && !opening.done,
  );
  turn();
  turn();
  await tick();
  check("a turn by hand: the ether's own poll is asked for what arrived, and what is due is sent", opening.done && opening.code === undefined);
  const reading = watch((opening.value as Side).call("read"));
  await tick();
  const waited = !reading.done;
  turn();
  turn();
  await tick();
  check("a call waits for the next turn, and its reply comes back in the one after", waited && reading.value === 21);
});

for (const ether of ethers) ether.sent.forEach(keep);
finish();
