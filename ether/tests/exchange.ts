// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The two ethers of a request-response medium, connected in one process: a portal over `createClientEther` sends
// requests, and one over `createServerEther` responds, as a client and a server would over HTTP. Then the server side
// alone, driven by hand; then a server side that holds requests, connected and by hand; and last a client side with
// `hold`, by hand and connected to a server side that holds requests.
//
// Each portal draws its random numbers from its own counter, so a frame is the same from run to run. How many frames a
// timer adds may vary.
//
//   FRAMES_OUT=frames.jsonl node tests/exchange.ts
//
// also appends every frame of an exchange to the file, one per line, as JSON text. The frames of the run over bytes,
// and the frames that a test writes by hand, are not included.

import { cbor, createPortal, PortalError, type Actions } from "../../core/src/index.ts";
import { check, codeOf, counting, drawn, finish, group, keep, tick, watch } from "../../core/tests/support/harness.ts";
import { createClientEther } from "../src/client.ts";
import { createServerEther } from "../src/server.ts";

type Uncaught = (error: unknown) => void;
declare const process: {
  getActiveResourcesInfo(): string[];
  listeners(event: "uncaughtException"): Uncaught[];
  removeAllListeners(event: "uncaughtException"): void;
  on(event: "uncaughtException", listener: Uncaught): void;
};

/** A frame parsed back from its JSON text. */
type Entry = { index: number; call?: string; reply?: number; payload?: unknown };
type Frame = { from: string; to: string; sync?: number; queue?: Entry[]; error?: { code: string; message?: string } };

/** One exchange: the frame sent in the request, and the frame in the response, if there was one. */
type Exchange = { asked: string; answered?: string };

const read = (data: unknown): Frame | undefined => (typeof data === "string" ? JSON.parse(data) : undefined);
const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);

/** Waits up to a second for `test` to return true, and returns whether it did. */
const until = async (test: () => boolean): Promise<boolean> => {
  for (let waited = 0; waited < 200 && !test(); waited++) await tick(5);
  return test();
};

/** How many timers keep Node running. */
const timers = (): number => process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length;

/** A portal `far` that exposes "sensor" over a server ether, which holds a request for `hold` milliseconds when that is
 * set, and a portal `near` connected to it over a client ether, whose `hold` is `askingHold`. Each exchange between the
 * two is recorded when its request is sent, and its response is added once it is back. The host counts from 40961. */
const joined = (options: { again?: number; hold?: number; askingHold?: number; actions?: Actions; random?: () => number } = {}) => {
  const answering = createServerEther<string>({ hold: options.hold });
  const far = createPortal({ ether: answering, extend: { random: () => 40960 } });
  far.expose({ id: "sensor", description: "A temperature sensor", actions: { read: () => ({ celsius: 21 }), ...options.actions }, allow: () => true });
  const exchanges: Exchange[] = [];
  const asking = createClientEther<string>({
    again: options.again ?? 60_000,
    hold: options.askingHold,
    exchange: async ({ data }) => {
      const exchange: Exchange = { asked: keep(data) };
      exchanges.push(exchange);
      const answer = await answering.exchange({ data, who: "somebody" });
      if (answer !== undefined) exchange.answered = keep(answer);
      return answer;
    },
  });
  const near = createPortal({ ether: asking, extend: { random: options.random ?? counting() } });
  return { far, near, exchanges };
};

await group("enter, @describe, a call that ends at once, leave", async () => {
  const { far, near, exchanges } = joined();
  const sensor = await near.open("sensor");
  const described = await sensor.call("@describe");
  await tick(5);
  const before = exchanges.length;
  const reading = await sensor.call("read");
  const [called, ...more] = exchanges.slice(before);
  check(
    "open gives the host's side, and @describe and a call give what they came to",
    sensor.id === "sensor" && described.description === "A temperature sensor" && reading.celsius === 21,
  );
  check(
    "a call whose action ends at once is replied to in the same exchange: one request carries the call, and its answer the reply",
    more.length === 0 && read(called.asked)?.queue?.[0]?.call === "read" && read(called.answered)?.queue?.[0]?.reply === read(called.asked)?.queue?.[0]?.index,
  );
  await tick(5);
  const leaving = exchanges.length;
  sensor.close();
  await tick(5);
  const [left, ...after] = exchanges.slice(leaving);
  check(
    "the request that brings the ended frame is answered with nothing, and the far side has forgotten the connection",
    after.length === 0 && read(left.asked)?.error?.code === "gone" && left.answered === undefined && far.state().connections.size === 0,
  );
  near.close();
});

await group("the paradigm's exchange over HTTP", async () => {
  // The paradigm's visitor, 3a1aa6e23fe54021, and its host, which counts from 40961. The core replies to @describe with
  // one {} for each action, whereas the paradigm's text shows more.
  const { near, exchanges } = joined({ random: drawn([0x3a1aa6e2, 0x3fe54021]) });
  const sensor = await near.open("sensor");
  await sensor.call("@describe");
  await sensor.call("read");
  await tick(5);
  sensor.close();
  await tick(5);
  near.close();
  const visitor = '"from":"3a1aa6e23fe54021","to":"sensor"';
  const host = '"from":"sensor","to":"3a1aa6e23fe54021"';
  const paradigm: Exchange[] = [
    { asked: `{${visitor},"sync":0,"queue":[{"index":1,"call":"@enter"}]}`, answered: `{${host},"sync":1,"queue":[{"index":40961,"reply":1}]}` },
    {
      asked: `{${visitor},"sync":40961,"queue":[{"index":2,"call":"@describe"}]}`,
      answered: `{${host},"sync":2,"queue":[{"index":40962,"reply":2,"payload":{"id":"sensor","description":"A temperature sensor","actions":{"read":{}}}}]}`,
    },
    { asked: `{${visitor},"sync":40962,"queue":[{"index":3,"call":"read"}]}`, answered: `{${host},"sync":3,"queue":[{"index":40963,"reply":3,"payload":{"celsius":21}}]}` },
    { asked: `{${visitor},"sync":40963,"queue":[]}` },
    { asked: `{${visitor},"error":{"code":"gone","message":"left"}}` },
  ];
  // `open` resolves a tick after the frame that acknowledges the reply to @enter has left, so that frame goes alone.
  const expected = [paradigm[0], { asked: `{${visitor},"sync":40961,"queue":[]}` }, ...paradigm.slice(1)];
  check(
    "the paradigm's five requests leave in its order, byte for byte, with one more after the first: the confirmation of the reply to @enter, alone",
    same(
      exchanges.map(({ asked }) => asked),
      expected.map(({ asked }) => asked),
    ),
  );
  check(
    "the answers to @enter, @describe and read carry their frames, and the confirmations and the leaving are answered with nothing",
    same(
      exchanges.map(({ answered }) => answered),
      expected.map(({ answered }) => answered),
    ),
  );
});

await group("an action that ends later", async () => {
  const idle = timers();
  const { near, exchanges } = joined({ again: 20, actions: { later: () => new Promise((done) => setTimeout(done, 50, "at last")) } });
  const sensor = await near.open("sensor");
  await tick(5);
  check("the clock keeps Node running while the ether is attached", timers() === idle + 1);
  const before = exchanges.length;
  const later = watch(sensor.call("later"));
  const came = await until(() => later.done);
  const [called, ...more] = exchanges.slice(before);
  const replied = more.find((one) => read(one.answered)?.queue?.some((entry) => entry.payload === "at last"));
  check(
    "the answer to the call only confirms it: where the far side stands, and no entry",
    read(called.asked)?.queue?.[0]?.call === "later" && read(called.answered)?.sync === read(called.asked)?.queue?.[0]?.index && read(called.answered)?.queue?.length === 0,
  );
  check(
    "the reply arrives with the answer to a later request that the clock made, with nothing new in it",
    came && later.value === "at last" && replied !== undefined && read(replied.asked)?.queue?.length === 0,
  );
  near.close();
  await tick(5); // the request sent on leaving takes its 0 ms on the other side
  check("and not once the portal has closed", timers() === idle);
});

await group("the far side calls what the visitor brought", async () => {
  const { near, exchanges } = joined({ actions: { greet: async (_payload, caller) => `hello ${await caller.call("name")}` } });
  const sensor = await near.open({ id: "sensor", actions: { name: (_payload, caller) => `alice, at ${caller.connection}` } });
  await tick(5);
  const before = exchanges.length;
  const greeting = await sensor.call("greet");
  const [first, second, ...more] = exchanges.slice(before);
  const named = read(first.answered)?.queue?.find((entry) => entry.call === "name");
  const connection = read(first.asked)?.from;
  check("a call of something the visitor brought arrives with the answer to a request", read(first.asked)?.queue?.[0]?.call === "greet" && named !== undefined);
  check(
    "its reply goes back with the next request, whose answer brings what the far side's action came to",
    more.length === 0 &&
      read(second.asked)?.queue?.some((entry) => entry.reply === named?.index && entry.payload === `alice, at ${connection}`) === true &&
      greeting === `hello alice, at ${connection}`,
  );
  near.close();
});

await group("exchanges that fail", async () => {
  const answering = createServerEther<string>();
  const ran = new Map<string, number>();
  /** Counts a run of an action, and returns its result. */
  const ranTo = (name: string, value: unknown): unknown => {
    ran.set(name, (ran.get(name) ?? 0) + 1);
    return value;
  };
  createPortal({ ether: answering, extend: { random: counting() } }).expose({
    id: "sensor",
    actions: {
      double: (n: number) => ranTo(`double ${n}`, n * 2),
      later: (n: number) => ranTo(`later ${n}`, new Promise((done) => setTimeout(done, 3, n * 3))),
    },
    allow: () => true,
  });
  // Every other exchange fails: one before the request reaches the other side, the next after the other side has
  // processed it, so that its response is lost.
  let turns = 0;
  const failed = { asked: 0, answered: 0 };
  const asking = createClientEther<string>({
    again: 5,
    exchange: async ({ data }) => {
      const turn = turns++ % 4;
      if (turn === 1) {
        failed.asked++;
        throw new Error("the request was lost");
      }
      const answer = await answering.exchange({ data: keep(data), who: "somebody" });
      if (turn === 3) {
        failed.answered++;
        throw new Error("the answer was lost");
      }
      return answer === undefined ? undefined : keep(answer);
    },
  });
  const near = createPortal({ ether: asking, extend: { random: counting(1000) } });
  const sensor = await near.open("sensor");
  const numbers = Array.from({ length: 50 }, (_, n) => n);
  const atOnce = await Promise.all(numbers.map((n) => sensor.call("double", n)));
  const inTurn: number[] = [];
  for (let n = 0; n < 10; n++) inTurn.push(await sensor.call("later", n));
  near.close();
  check(
    "when every other exchange fails, before or after the far side takes it, every call still ends in its value",
    atOnce.join() === numbers.map((n) => n * 2).join() && inTurn.join() === numbers.slice(0, 10).map((n) => n * 3).join() && failed.asked > 2 && failed.answered > 2,
  );
  check("and each action ran once", ran.size === 60 && [...ran.values()].every((times) => times === 1));
});

await group("an exchange that throws a PortalError", async () => {
  const answering = createServerEther<string>();
  createPortal({ ether: answering, extend: { random: counting() } }).expose({ id: "sensor", actions: { hang: () => new Promise(() => {}) }, allow: () => true });
  let refusing = true;
  let asked = 0;
  const asking = createClientEther<string>({
    again: 5,
    exchange: ({ data }) => {
      asked++;
      if (refusing) throw new PortalError("denied", "the far side answered 401");
      return answering.exchange({ data, who: "somebody" });
    },
  });
  const near = createPortal({ ether: asking, extend: { random: counting(1000) } });
  const turned = await codeOf(near.open("sensor"));
  await tick(30);
  check("open rejects with the code of the PortalError, and nothing is asked again over several periods of the clock", turned === "denied" && asked === 1);

  refusing = false;
  const closed: string[] = [];
  const sensor = await near.open({ id: "sensor", onClose: (error) => void closed.push(`${error.code}:${error.message}`) });
  const hanging = watch(sensor.call("hang"));
  await tick(2);
  refusing = true;
  const ended = await until(() => hanging.done);
  const then = asked;
  await tick(30);
  check(
    "a call that waits rejects with gone, the connection is over with the PortalError, and nothing is asked again",
    ended && hanging.code === "gone" && closed.join() === "denied:the far side answered 401" && near.state().connections.size === 0 && asked === then,
  );
  near.close();
});

await group("what the program's own code throws as an answer arrives", async () => {
  // The name is unexposed, and the host responds to the next call with the ended frame (rule 11). The visitor's onClose
  // then throws. It throws a PortalError, which, from a failed exchange, would mean that the other side rejects this
  // side.
  const { far, near } = joined();
  const sensor = await near.open({
    id: "sensor",
    onClose: () => {
      throw new PortalError("denied", "onClose broke");
    },
  });
  await tick(5);
  // For a while, uncaught errors are collected here instead of failing a test.
  const harness = process.listeners("uncaughtException");
  const caught: unknown[] = [];
  process.removeAllListeners("uncaughtException");
  process.on("uncaughtException", (error) => void caught.push(error));
  far.unexpose("sensor");
  const ended = await codeOf(sensor.call("read"));
  await tick(5);
  process.removeAllListeners("uncaughtException");
  for (const listener of harness) process.on("uncaughtException", listener);
  check(
    "it goes up as an error that nobody caught: the ether neither swallows it nor takes it for an exchange that failed",
    ended === "gone" && caught.length === 1 && caught[0] instanceof PortalError && caught[0].message === "onClose broke",
  );
  near.close();
});

await group("two far sides behind one asking ether", async () => {
  const sides = new Map(["attic", "cellar"].map((name) => [name, createServerEther<string>()]));
  for (const [name, ether] of sides)
    createPortal({ ether, extend: { random: counting() } }).expose({ id: "sensor", actions: { where: () => name, hang: () => new Promise(() => {}) }, allow: () => true });
  let refused: unknown;
  const asking = createClientEther<string>({
    again: 5,
    exchange: ({ data, link }) => {
      if (link === refused) throw new PortalError("gone", "no such portal");
      return sides.get(link as string)?.exchange({ data, who: "somebody" });
    },
  });
  const near = createPortal({ ether: asking, extend: { random: counting(1000) } });
  const [attic, cellar] = await Promise.all([near.open({ id: "sensor", link: "attic" }), near.open({ id: "sensor", link: "cellar" })]);
  check("one asking ether reaches two far sides, told apart by the link given to open", (await attic.call("where")) === "attic" && (await cellar.call("where")) === "cellar");
  const hanging = watch(cellar.call("hang"));
  await tick(2);
  refused = "cellar";
  await until(() => hanging.done);
  check("a PortalError from one far side ends the connections over its link alone", hanging.code === "gone" && (await attic.call("where")) === "attic");
  near.close();
});

await group("the answering side alone, driven by hand", async () => {
  const answering = createServerEther<string>();
  let handed = 0;
  const far = createPortal({
    ether: answering,
    extend: (base) => ({
      random: () => 40960,
      receive: (arrival, portal) => {
        handed++;
        return base.receive(arrival, portal);
      },
    }),
  });
  /** A frame from the visitor `from` to the sensor, as JSON text. */
  const frame = (from: string, sync: number, queue: object[] = []): string => JSON.stringify({ from, to: "sensor", sync, queue });
  const enter = (from: string): string => frame(from, 0, [{ index: 1, call: "@enter" }]);
  /** Passes a frame to the server side, and parses its response. */
  const ask = async (data: string, who?: unknown): Promise<Frame | undefined> => {
    const answer = await answering.exchange({ data, who });
    return read(answer === undefined ? undefined : keep(answer));
  };

  const early = await ask(enter("a1"));
  check("before the first expose, exchange gives undefined and hands nothing in", early === undefined && handed === 0);
  far.expose({
    id: "sensor",
    actions: { read: () => 21 },
    allow: (caller, action) => {
      if (action === "boom") throw new Error("allow broke");
      return caller.who !== "eve";
    },
  });
  const letIn = await ask(enter("a1"), "alice");
  const call = frame("a1", 40961, [{ index: 2, call: "read" }]);
  const stranger = await ask(call, "bob");
  const reading = await ask(call, "alice");
  check(
    "a frame of a connection from anybody but who began it gets nothing (rule 19), and from who began it, its answer",
    letIn?.queue?.[0]?.reply === 1 && stranger === undefined && reading?.queue?.[0]?.payload === 21,
  );
  const unknown = await ask(frame("b2", 40961));
  check("a frame of a connection that it does not know, and that is no beginning, gets the ended frame with gone (rule 11)", unknown?.to === "b2" && unknown.error?.code === "gone");
  const turned = await ask(enter("c3"), "eve");
  check("a beginning that allow turns away gets the ended frame with denied", turned?.to === "c3" && turned.error?.code === "denied");
  const thrown = await codeOf(answering.exchange({ data: frame("a1", 40962, [{ index: 3, call: "boom" }]), who: "alice" }));
  check("an allow that throws rejects the exchange", thrown === "Error");
  far.close();
  const closing = handed;
  const late = await ask(enter("d4"));
  check("after portal.close(), exchange gives undefined and hands nothing in", late === undefined && handed === closing);
});

await group("after portal.close() on the asking side", async () => {
  const answering = createServerEther<string>();
  createPortal({ ether: answering, extend: { random: () => 40960 } }).expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true });
  let asked = 0;
  let slow = 0; // milliseconds that a response takes to come back
  const asking = createClientEther<string>({
    again: 5,
    exchange: async ({ data }) => {
      asked++;
      const answer = await answering.exchange({ data: keep(data), who: "somebody" });
      await tick(slow);
      return answer === undefined ? undefined : keep(answer);
    },
  });
  const arrived: unknown[] = [];
  const near = createPortal({
    ether: asking,
    extend: (base) => ({
      random: counting(),
      receive: (arrival, portal) => {
        arrived.push(arrival.data);
        return base.receive(arrival, portal);
      },
    }),
  });
  const sensor = await near.open("sensor");
  await sensor.call("read");
  const first = [...near.state().connections.values()][0].mine;
  slow = 20;
  const reading = watch(sensor.call("read"));
  await tick(5);
  near.close();
  const closing = arrived.length;
  const again = await near.open("sensor");
  await tick(30); // every response to a request made before close() is back by now
  const stale = arrived.slice(closing).filter((data) => read(data)?.to === first);
  check(
    "an answer to a request made before close() is dropped, also when the portal is used again meanwhile",
    reading.code === "gone" && stale.length === 0 && again.id === "sensor" && (await again.call("read")) === 21,
  );
  near.close();
  const after = asked;
  await tick(30);
  near.etherSend({ data: JSON.stringify({ from: first, to: "sensor", sync: 40961, queue: [] }), link: undefined });
  check("after portal.close(), nothing is asked any more: not on the clock, and not when a frame is handed to etherSend", asked === after);
});

await group("over bytes", async () => {
  const answering = createServerEther<Uint8Array>();
  createPortal({ ether: answering, packager: cbor, extend: { random: counting() } }).expose({ id: "sensor", actions: { read: () => ({ celsius: 21 }), echo: (payload) => payload }, allow: () => true });
  const kinds = new Set<string>();
  const asking = createClientEther<Uint8Array>({
    exchange: async ({ data }) => {
      const answer = await answering.exchange({ data, who: "somebody" });
      for (const one of [data, answer]) if (one !== undefined) kinds.add(one.constructor.name);
      return answer;
    },
  });
  const near = createPortal({ ether: asking, packager: cbor, extend: { random: counting(1000) } });
  const sensor = await near.open("sensor");
  const echoed = await sensor.call("echo", new Uint8Array([0, 1, 254, 255]));
  check(
    "with cbor, frames go as bytes both ways, and the calls come to their values",
    (await sensor.call("read")).celsius === 21 && echoed instanceof Uint8Array && echoed.join() === "0,1,254,255" && [...kinds].join() === "Uint8Array",
  );
  near.close();
});

await group("an answering side that holds a request", async () => {
  // Connected, with a hold of 300 milliseconds. The polling timer fires once a minute, so that every request here is
  // sent for a call's frame. A call with no reply within a second gives up, so that a test fails and the run goes on.
  const later = { later: () => new Promise((done) => setTimeout(done, 30, "at last")) };
  const holding = joined({ hold: 300, actions: later });
  const sensor = await holding.near.open("sensor");
  await tick(5);
  let before = holding.exchanges.length;
  const replied = watch(sensor.call("later", undefined, { timeout: 1000 }));
  await until(() => replied.done);
  const [called, ...after] = holding.exchanges.slice(before);
  check(
    "with hold, an action that ends later is replied to in the answer to its own call: one request carries the call, and its answer the reply",
    replied.value === "at last" &&
      read(called?.asked)?.queue?.[0]?.call === "later" &&
      read(called?.answered)?.queue?.some((entry) => entry.reply === read(called?.asked)?.queue?.[0]?.index && entry.payload === "at last") === true &&
      after.every((one) => read(one.asked)?.queue?.length === 0),
  );
  holding.near.close();

  const calling = joined({ hold: 300 });
  let ran = 0;
  await calling.near.open({
    id: "sensor",
    actions: {
      name: () => {
        ran = Date.now();
        return "alice";
      },
    },
  });
  await tick(5);
  const [visit] = calling.far.state().connections.values();
  const began = Date.now();
  const named = watch(visit.caller.call("name", undefined, { timeout: 1000 }));
  await until(() => named.done);
  const carried = calling.exchanges.find((one) => read(one.answered)?.queue?.some((entry) => entry.call === "name"));
  check(
    "while a request is held, the host calls the visitor back in its answer: the visitor's action runs at once, well before hold or the clock",
    named.value === "alice" && ran >= began && ran - began < 100 && read(carried?.asked)?.queue?.length === 0,
  );
  calling.near.close();

  const today = joined({ actions: later });
  const unheld = await today.near.open("sensor");
  await tick(5);
  before = today.exchanges.length;
  const waiting = watch(unheld.call("later"));
  await tick(60);
  const [confirmed, ...others] = today.exchanges.slice(before);
  check(
    "with no hold, the answer to a call whose action ends later only confirms it, and its reply waits for a later request",
    others.length === 0 &&
      read(confirmed?.answered)?.sync === read(confirmed?.asked)?.queue?.[0]?.index &&
      read(confirmed?.answered)?.queue?.length === 0 &&
      !waiting.done,
  );
  today.near.close();
  await tick(5);
  for (const pair of [holding, calling, today]) pair.far.close();

  // By hand: the server side alone, given a visitor's frames as requests.
  const answering = createServerEther<string>({ hold: 300 });
  const far = createPortal({ ether: answering, extend: { random: () => 40960 } });
  /** Exposes the sensor, whose allow throws on a call to "boom". */
  const expose = (): void =>
    far.expose({
      id: "sensor",
      actions: { read: () => 21 },
      allow: (_caller, action) => {
        if (action === "boom") throw new Error("allow broke");
        return true;
      },
    });
  expose();
  /** A frame from the visitor `from` to the sensor, as JSON text. */
  const frame = (from: string, sync: number, queue: object[] = []): string => JSON.stringify({ from, to: "sensor", sync, queue });
  /** Passes a frame to the server side as one request, and watches its response. */
  const ask = (data: string) => watch(answering.exchange({ data, who: "somebody" }));
  /** Enters as `from`. The response carries the reply to @enter, so it is not held. */
  const enter = (from: string) => answering.exchange({ data: frame(from, 0, [{ index: 1, call: "@enter" }]), who: "somebody" });

  await enter("a1");
  const quietSince = Date.now();
  const quiet = ask(frame("a1", 40961));
  await tick(50);
  const early = quiet.done;
  await until(() => quiet.done);
  check(
    "a request that brings nothing new is held: no answer after 50 ms, and an answer with nothing once hold has run out",
    !early && quiet.done && quiet.value === undefined && Date.now() - quietSince >= 290,
  );

  const older = ask(frame("a1", 40961));
  await tick(50);
  const newer = ask(frame("a1", 40961));
  await tick(5);
  const letGo = older.done && older.value === undefined;
  await tick(50);
  check("a newer request of the same connection lets the held one go at once, and is held itself", letGo && !newer.done);

  const leaving = ask(JSON.stringify({ from: "a1", to: "sensor", error: { code: "gone", message: "left" } }));
  await tick(5);
  check(
    "a request that brings the ended frame is answered at once with nothing, and so is the request held for that connection",
    leaving.done && leaving.value === undefined && newer.done && newer.value === undefined && far.state().connections.size === 0,
  );

  await enter("b2");
  const ending = ask(frame("b2", 40961));
  await tick(20);
  const heldThen = !ending.done;
  far.unexpose("sensor");
  await tick(5);
  check(
    "when the host ends a connection while a request of it is held, as when what is exposed is taken back, the request is answered at once with the ended frame",
    heldThen && ending.done && read(ending.value)?.error?.code === "gone",
  );

  expose();
  await enter("c3");
  const outlived = ask(frame("c3", 40961));
  await tick(20);
  const heldBefore = !outlived.done;
  const thrown = await codeOf(answering.exchange({ data: frame("c3", 40961, [{ index: 2, call: "boom" }]), who: "somebody" }));
  await tick(5);
  check(
    "a newer request lets the held one go at once also when the program's own code throws while its frame is taken",
    heldBefore && thrown === "Error" && outlived.done,
  );

  await enter("d4");
  await enter("e5");
  const idle = timers();
  const both = [ask(frame("d4", 40961)), ask(frame("e5", 40961))];
  await tick(20);
  const running = timers();
  far.close();
  await tick(5);
  check(
    "portal.close() on the answering side answers every held request at once, with the ended frame, and then nothing is left running",
    running === idle + 2 && both.every((one) => one.done && read(one.value)?.error?.code === "gone") && timers() === idle,
  );
});

await group("an asking side with hold, driven by hand", async () => {
  // The timer ticks every 20 milliseconds, and skips a connection for at most 300. Each request waits until the test
  // responds to it, with a hand-written frame from the sensor or with nothing, or fails it. Every visitor enters over
  // the same link: the one that open uses when it is given none.
  /** A request, pending until the test responds to it or fails it: the frame it carried, and when it was sent. */
  type Open = { asked?: Frame; at: number; answer(data?: string): void; fail(): void };
  const requests: Open[] = [];
  const idle = timers();
  const asking = createClientEther<string>({
    again: 20,
    hold: 300,
    exchange: ({ data }) =>
      new Promise<string | undefined>((answer, reject) => {
        requests.push({ asked: read(data), at: Date.now(), answer, fail: () => reject(new Error("the request was lost")) });
      }),
  });
  const near = createPortal({ ether: asking, extend: { random: counting() } });
  /** The requests of the visitor `mine`, from index `from` on. */
  const of = (mine: string, from: number): Open[] => requests.slice(from).filter((one) => one.asked?.from === mine);
  /** A frame from the sensor to the visitor `mine`, as JSON text. */
  const frame = (mine: string, sync: number, queue: Entry[] = []): string => JSON.stringify({ from: "sensor", to: mine, sync, queue });
  /** Enters as a new visitor, and responds to its @enter request with the reply to it. Returns the visitor's id and the
   * host's side, once the visitor's acknowledgement of that reply, its newest request, has been sent. */
  const enter = async () => {
    const from = requests.length;
    const opening = near.open("sensor");
    await until(() => requests.length > from);
    const mine = requests[from].asked?.from ?? "";
    requests[from].answer(frame(mine, 1, [{ index: 40961, reply: 1 }]));
    const host = await opening;
    await tick(5);
    return { mine, host };
  };

  const a = await enter();
  const entered = requests[requests.length - 1];
  let from = requests.length;
  await until(() => of(a.mine, from).length > 0);
  const [held] = of(a.mine, from);
  check(
    "with hold, a quiet connection whose request is not answered is not asked on the clock while hold lasts",
    entered.asked?.sync === 40961 && (held === undefined || held.at - entered.at >= 290),
  );
  check("it is asked again once hold is over and no answer came, with nothing new", held !== undefined && held.asked?.queue?.length === 0);

  from = requests.length;
  held.answer();
  await until(() => of(a.mine, from).length > 0);
  const [answered] = of(a.mine, from);
  check("it is asked at the next turn of the clock once its answer has come, well before hold is over", answered !== undefined && answered.at - held.at < 290);

  from = requests.length;
  answered.fail();
  await until(() => of(a.mine, from).length > 0);
  const [failed] = of(a.mine, from);
  check("a request that fails counts as answered: the clock asks at its next turn", failed !== undefined && failed.at - answered.at < 290);

  from = requests.length;
  const reading = watch(a.host.call("read"));
  await tick(0);
  const [calling] = of(a.mine, from);
  check("a call made while a request is open leaves at once", calling?.asked?.queue?.[0]?.call === "read");

  calling.answer(frame(a.mine, 2, [{ index: 40962, reply: 2, payload: 21 }]));
  await until(() => reading.done);
  await tick(5);
  const confirmed = requests[requests.length - 1];
  from = requests.length;
  failed.answer();
  await tick(100);
  check(
    "an older request answered while a newer one waits does not make the clock ask",
    reading.value === 21 && confirmed.asked?.sync === 40962 && !of(a.mine, from).some((one) => one.at - confirmed.at < 290),
  );

  from = requests.length;
  const waited = watch(a.host.call("read"));
  await tick(200);
  const carrying = of(a.mine, from);
  check(
    "a connection with an entry that is not confirmed is asked at every turn of the clock, while its newest request waits: 3 or more in 200 milliseconds",
    carrying.length >= 3 && carrying.every((one) => one.asked?.queue?.[0]?.call === "read"),
  );
  carrying[carrying.length - 1].answer(frame(a.mine, 3, [{ index: 40963, reply: 3, payload: 21 }]));
  await until(() => waited.done);
  await tick(5);
  const quiet = requests[requests.length - 1];

  const b = await enter();
  const open = requests[requests.length - 1];
  from = requests.length;
  quiet.answer();
  await until(() => of(a.mine, from).length > 0);
  await tick(50);
  const asked = of(a.mine, from);
  check(
    "of two connections over one link, only the one with a request open is left out: the other is asked at the next turn, once",
    quiet.asked?.sync === 40963 && asked.length === 1 && asked[0].at - quiet.at < 290 && !of(b.mine, from).some((one) => one.at - open.at < 290),
  );

  near.close();
  const closing = requests.length;
  await tick(60);
  check("after portal.close() nothing is left running, and the clock asks nothing more", timers() === idle && requests.length === closing);
});

await group("an asking side with hold, joined to an answering side that holds", async () => {
  // The server side holds a request for 200 milliseconds. The client side's timer ticks every 10, and skips a
  // connection for at most 300.
  let ended = 0;
  const later = (): Promise<unknown> =>
    new Promise((done) =>
      setTimeout(() => {
        ended = Date.now();
        done("at last");
      }, 50),
    );
  const { far, near, exchanges } = joined({ hold: 200, again: 10, askingHold: 300, actions: { later } });
  let ran = 0;
  const sensor = await near.open({
    id: "sensor",
    actions: {
      name: () => {
        ran = Date.now();
        return "alice";
      },
    },
  });
  await tick(20);
  const before = exchanges.length;
  await tick(1000);
  const quiet = exchanges.slice(before);
  check(
    "over a second, a quiet connection makes about one request per hold of the answering side, each with nothing new, where the clock turns every 10 milliseconds: from 2 to 8",
    quiet.length >= 2 && quiet.length <= 8 && quiet.every((one) => read(one.asked)?.queue?.length === 0),
  );

  let came = 0;
  const replied = watch(
    sensor.call("later", undefined, { timeout: 1000 }).then((value) => {
      came = Date.now();
      return value;
    }),
  );
  await until(() => replied.done);
  check("a reply that is said later still arrives at once, well before either hold", replied.value === "at last" && came >= ended && came - ended < 100);

  await tick(20);
  const [visit] = far.state().connections.values();
  const began = Date.now();
  const named = watch(visit.caller.call("name", undefined, { timeout: 1000 }));
  await until(() => named.done);
  check("a call from the far side still arrives at once: the visitor's action runs well before either hold", named.value === "alice" && ran >= began && ran - began < 100);
  near.close();
  far.close();
});

finish();
