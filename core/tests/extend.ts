// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// `extend`: a member replaced, a member wrapped, a member added, a member with a dot in its name replaced and wrapped,
// an ether's own function, members under a new prefix, the state inspected and replaced by a custom one, and a core
// driven manually.
//
//   FRAMES_OUT=frames.jsonl node tests/extend.ts
//
// also appends every frame that a core sent to the file, one per line.

import { createCore, type Ether, type Core, type Side, type State } from "../src/index.ts";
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
  const home = createCore({ ether, extend: { random: () => 41, allow: ({ action }) => action !== "secret" } });
  const away = createCore({ ether: ether.peer(), extend: { random: counting() } });
  home.expose({ id: "club", actions: { hello: () => "hi", secret: () => "never" }, allow: () => true });
  const club = await away.open("club");
  check(
    "an object replaces a member: the core asks the new allow, whatever the name's own says",
    (await codeOf(club.call("secret"))) === "denied" && (await club.call("hello")) === "hi",
  );
  check("an object replaces a member: the host counts from what the new random gave", framesOf(ether).find((frame) => frame.from === "club")?.queue?.[0]?.index === 42);
  check(
    "every function of the ether enters the scope as ether.<name>, and nothing else that the ether holds",
    "ether.send" in home && "ether.peer" in home && !("ether.sent" in home),
  );
});

await group("the state", async () => {
  const ether = medium();
  const home = createCore({ ether, extend: { random: () => 41 } });
  const away = createCore({ ether: ether.peer(), extend: { random: counting() } });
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
    "a record that is taken out of the state is a connection the core does not know: the visitor's next call is answered with gone",
    (await codeOf(sensor.call("read"))) === "gone" && away.state().connections.size === 0,
  );
  const odd = ["__proto__", "constructor", "toString"];
  check("a key that a plain object would inherit finds nothing in the state", odd.every((name) => exposed.get(name) === undefined && connections.get(name) === undefined));
});

await group("a function", async () => {
  const ether = medium();
  const arrived: unknown[] = [];
  const left: unknown[] = [];
  const home = createCore({
    ether,
    extend: (base) => ({
      "local.receive": (arrival, core) => {
        arrived.push((core["packager.unpack"](arrival.data) as { to: unknown }).to);
        return base["local.receive"](arrival, core);
      },
      "ether.send": (frame, core) => {
        left.push((core["packager.unpack"](frame.data) as { from: unknown }).from);
        return base["ether.send"](frame, core);
      },
    }),
  });
  const away = createCore({ ether: ether.peer(), extend: { random: counting() } });
  home.expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true });
  const sensor = await away.open("sensor");
  const read = await sensor.call("read");
  check(
    "a function of the members so far wraps a member: the replacement reaches the one it replaced through base",
    read === 21 && arrived.length >= 2 && arrived.every((to) => to === "sensor"),
  );
  check("base holds the ether's members too, so ether.send is wrapped the same way", left.length >= 2 && left.every((from) => from === "sensor"));
});

await group("a new member", async () => {
  type Counting = Core & { count(what: string): number };
  const ether = medium();
  const counts: { [what: string]: number } = {};
  const home = createCore({
    ether,
    extend: (base) => ({
      count: (what: string) => (counts[what] = (counts[what] ?? 0) + 1),
      "ether.send": (frame, core) => {
        (core as Counting).count("frames");
        return base["ether.send"](frame, core);
      },
      "local.dispatch": (taken, core) => {
        if ("call" in taken.entry) (core as Counting).count(taken.entry.call);
        return base["local.dispatch"](taken, core);
      },
    }),
  }) as Counting;
  const away = createCore({ ether: ether.peer(), extend: { random: counting() } });
  home.expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true });
  const sensor = await away.open("sensor");
  await sensor.call("read");
  await sensor.call("read");
  await tick();
  const sent = framesOf(ether).filter((frame) => frame.from === "sensor").length;
  check(
    "a new member is added: other members reach it through the core, and so does the program",
    counts.read === 2 && counts.frames === sent && sent > 0 && home.count("asked") === 1,
  );
});

await group("a member with a dot in its name", async () => {
  /** An ether that counts how often the core calls each of its functions, with `poll`, a function of its own that
   * records its payload and the core it receives. */
  const counts = { attach: 0, send: 0, detach: 0 };
  const polled: unknown[] = [];
  const counted: Ether<string> & { poll(payload: unknown, core: Core): void } = {
    attach: () => void counts.attach++,
    send: () => void counts.send++,
    detach: () => void counts.detach++,
    poll: (payload, core) => void polled.push(payload, core),
  };
  const replaced: unknown[] = [];
  const home = createCore({
    ether: counted,
    extend: { random: () => 41, "ether.send": ({ data }) => void replaced.push(keep(data)) },
  }) as Core & { "ether.poll"(payload: string): void };
  home.expose({ id: "sensor", actions: {}, allow: () => true });
  home["local.receive"]({ data: JSON.stringify({ from: "visitor", to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }] }) });
  await tick();
  home.close();
  check(
    "an object replaces one member of the ether, and its other members stay: the new ether.send sends every frame, and the ether's own attach and detach run",
    replaced.length === 2 && counts.send === 0 && counts.attach === 1 && counts.detach === 1,
  );
  home["ether.poll"]("now");
  check(
    "a function of the ether that the core does not call is a member as ether.<name>, not under its bare name, and it receives its payload and the core",
    polled.length === 2 && polled[0] === "now" && polled[1] === home && !("poll" in home),
  );
});

await group("a member with a dot in its name, wrapped", async () => {
  const ether = medium();
  const wrapped: unknown[] = [];
  const near = createCore({
    ether,
    extend: (base) => ({
      random: counting(),
      "ether.send": (frame, core) => {
        wrapped.push(frame.data);
        return base["ether.send"](frame, core);
      },
    }),
  });
  const far = createCore({ ether: ether.peer(), extend: { random: counting(1000) } });
  far.expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true });
  const reading = watch(near.open("sensor").then((sensor) => sensor.call("read")));
  await tick();
  check(
    "a function of the members so far replaces one member of the ether: the new ether.send reaches the ether's own through base, and the ether's other members stay",
    reading.value === 21 && wrapped.length >= 2 && "ether.peer" in near,
  );
});

await group("members under a new prefix", async () => {
  type Rolling = Core & { "dice.roll"(): number; "dice.owner"(): Core };
  let rolls = 0;
  const home = createCore({
    ether: { attach: () => {}, send: () => {} },
    extend: {
      "dice.roll": () => ++rolls * 7,
      "dice.owner": (_: unknown, core: Core) => core,
      random: (_, core) => (core as Rolling)["dice.roll"](),
    },
  }) as Rolling;
  watch(home.open("sensor"));
  const [connection] = home.state().connections.values();
  check(
    "an extension adds members under a new prefix: the core reaches them through the core, and each receives the core",
    connection?.ownId === "000000070000000e" && rolls === 2 && home["dice.owner"]() === home,
  );
});

/** A custom state: two Maps that count how often a record is looked up, and how often one is added or removed. */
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
  const home = createCore({ ether, extend: { state: () => here.state, random: counting() } });
  const away = createCore({ ether: ether.peer({ who: "alice" }), extend: { state: () => there.state, random: counting(1000) } });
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
    "the member state is replaced: the cores work over a state of the program's own",
    greeted.join() === "hello alice,hello alice" && hanging.code === "gone" && seen.join() === "open alice,close alice gone",
  );
  check(
    "all of the state is in the program's two Maps: the records were there while the connection lasted, and are gone after it",
    kept && here.used.reads > 0 && here.used.writes > 0 && here.state.connections.size + there.state.connections.size + here.state.exposed.size === 0,
  );
});

/** Two ends whose medium must be polled: a frame waits in the other end's box until that end polls. Each end adds
 * `poll`, its own member that the core knows nothing about. */
const boxes = () => {
  const waiting: { [end: string]: string[] } = { home: [], away: [] };
  const end = (mine: string, theirs: string): Ether<string> & { poll(payload: unknown, core: Core): void } => ({
    attach: () => {},
    send: ({ data }) => void waiting[theirs].push(keep(data)),
    poll: (_, core) => {
      for (const data of waiting[mine].splice(0)) core["local.receive"]({ data });
    },
  });
  return { waiting, home: end("home", "away"), away: end("away", "home") };
};

await group("by hand", async () => {
  const ether = boxes();
  /** A core that never sends on its own: what `schedule` receives waits until `turn` runs it, after the ether's
   * `poll`. */
  const byHand = (end: Ether<string>, from: number) => {
    const due: (() => void)[] = [];
    const core = createCore({ ether: end, extend: { schedule: (run) => void due.push(run), random: counting(from) } }) as Core & { "ether.poll"(): void };
    const turn = (): void => {
      core["ether.poll"]();
      for (const run of due.splice(0)) run();
    };
    return { core, turn };
  };
  const [home, away] = [byHand(ether.home, 0), byHand(ether.away, 1000)];
  const turn = (): void => {
    away.turn();
    home.turn();
  };
  home.core.expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true });
  const opening = watch(away.core.open("sensor"));
  await tick();
  check(
    "with schedule replaced by a list that the program runs, a core sends no frame by itself",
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
