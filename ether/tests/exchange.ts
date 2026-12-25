// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The two ethers of a request-response medium, connected in one process: a core over `createClientEther` sends
// requests, and one over `createServerEther` responds, as a client and a server would over HTTP. Among them, replies that
// are queued while no request is open, and responses with nothing new in them. Then the server side alone, driven by
// hand; an exchange that takes longer than the polling interval, and an ended frame whose request fails; then a server
// side that holds requests, connected and by hand; and last a client side with `responseTimeout`, by hand and connected
// to a server side that holds requests.
//
// Each core draws its random numbers from its own counter, so a frame is the same from run to run. How many frames a
// timer adds may vary.
//
//   FRAMES_OUT=frames.jsonl node tests/exchange.ts
//
// also appends every frame of an exchange to the file, one per line, as JSON text. The frames of the run over bytes,
// and the frames that a test writes by hand, are not included.

import { cbor, createCore, PortalError, type Actions } from "../../core/src/index.ts";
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

/** One exchange: the frame sent in the request, the frame in the response, if there was one, and whether the exchange
 * has ended, with a response or without one. */
type Exchange = { asked: string; answered?: string; ended?: boolean };

const read = (data: unknown): Frame | undefined => (typeof data === "string" ? JSON.parse(data) : undefined);
const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);

/** The limit of each call that a test waits for, and of each `open`. The polling timer keeps Node running, so without a
 * limit, a test whose frame does not arrive would wait forever instead of failing. */
const LIMIT = { timeout: 1000 };
const SENSOR = { id: "sensor", ...LIMIT };

/** Waits up to a second for `test` to return true, and returns whether it did. A test waits for what it reads with this,
 * because on a busy computer any fixed time can be too short. It waits a fixed time only to see that nothing happens. */
const until = async (test: () => boolean): Promise<boolean> => {
  for (let waited = 0; waited < 200 && !test(); waited++) await tick(5);
  return test();
};

/** How many timers keep Node running. */
const timers = (): number => process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length;

/** How many timers keep Node running once the last requests of the tests before have ended: each of them has a timer
 * while it is in progress. */
const timersAtRest = async (): Promise<number> => {
  let least = timers();
  for (let turn = 0; turn < 10; turn++) {
    await tick();
    least = Math.min(least, timers());
  }
  return least;
};

/** A core `far` that exposes "sensor" over a server ether with this `longPollTimeout`, and a core `near` connected to
 * it over a client ether with this `responseTimeout`. Each exchange between the two is recorded when its request is
 * sent, and its response is added once it is back. The response to exchange number `lost`, counted from 0, does not
 * come back. The host counts from 40961. `quiet` waits until the visitor has nothing more to send: its newest request
 * carries no entry, and every request has ended, except for the newest one on a server side that holds requests. */
const joined = (options: { pollInterval?: number; longPollTimeout?: number; responseTimeout?: number; lost?: number; actions?: Actions; random?: () => number } = {}) => {
  const answering = createServerEther<string>({ longPollTimeout: options.longPollTimeout });
  const far = createCore({ ether: answering, extend: { random: () => 40960 } });
  far.expose({ id: "sensor", description: "A temperature sensor", actions: { read: () => ({ celsius: 21 }), ...options.actions }, allow: () => true });
  const exchanges: Exchange[] = [];
  const asking = createClientEther<string>({
    pollInterval: options.pollInterval ?? 60_000,
    responseTimeout: options.responseTimeout,
    exchange: async ({ data }) => {
      const exchange: Exchange = { asked: keep(data) };
      exchanges.push(exchange);
      try {
        const answer = await answering.exchange({ data, who: "somebody" });
        if (exchanges.indexOf(exchange) === options.lost) throw new Error("the response was lost");
        if (answer !== undefined) exchange.answered = keep(answer);
        return answer;
      } finally {
        exchange.ended = true;
      }
    },
  });
  const near = createCore({ ether: asking, extend: { random: options.random ?? counting() } });
  const quiet = (): Promise<boolean> =>
    until(() => {
      const newest = exchanges.length - 1;
      return newest > 0 && read(exchanges[newest].asked)?.queue?.length === 0 && exchanges.every(({ ended }, place) => ended || (Boolean(options.longPollTimeout) && place === newest));
    });
  return { far, near, exchanges, quiet };
};

await group("enter, @describe, a call that ends at once, leave", async () => {
  const { far, near, exchanges, quiet } = joined();
  const sensor = await near.open(SENSOR);
  const described = await sensor.call("@describe", undefined, LIMIT);
  await quiet();
  const before = exchanges.length;
  const reading = await sensor.call("read", undefined, LIMIT);
  const [called, ...more] = exchanges.slice(before);
  check(
    "open gives the host's side, and @describe and a call give what they came to",
    sensor.id === "sensor" && described.description === "A temperature sensor" && reading.celsius === 21,
  );
  check(
    "a call whose action ends at once is replied to in the same exchange: one request carries the call, and its answer the reply",
    more.length === 0 && read(called.asked)?.queue?.[0]?.call === "read" && read(called.answered)?.queue?.[0]?.reply === read(called.asked)?.queue?.[0]?.index,
  );
  await quiet();
  const leaving = exchanges.length;
  sensor.close();
  await until(() => exchanges[leaving]?.ended === true);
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
  const { near, exchanges, quiet } = joined({ random: drawn([0x3a1aa6e2, 0x3fe54021]) });
  const sensor = await near.open(SENSOR);
  await sensor.call("@describe", undefined, LIMIT);
  await sensor.call("read", undefined, LIMIT);
  await quiet();
  const leaving = exchanges.length;
  sensor.close();
  await until(() => exchanges[leaving]?.ended === true);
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
  const idle = await timersAtRest();
  let end = (_: string): void => {};
  const { near, exchanges, quiet } = joined({ pollInterval: 20, actions: { later: () => new Promise<string>((done) => (end = done)) } });
  const sensor = await near.open(SENSOR);
  // A request in progress has a timer of its own on the server side, so the timers are counted while there is none.
  check("the clock keeps Node running while the ether is attached", (await quiet()) && timers() === idle + 1);
  const before = exchanges.length;
  const later = watch(sensor.call("later"));
  await until(() => exchanges[before]?.ended === true);
  end("at last");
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
  check("and not once the core has closed", await until(() => timers() === idle));
});

await group("the far side calls what the visitor brought", async () => {
  const { near, exchanges, quiet } = joined({ actions: { greet: async (_payload, caller) => `hello ${await caller.call("name")}` } });
  const sensor = await near.open({ ...SENSOR, actions: { name: (_payload, caller) => `alice, at ${caller.connection}` } });
  await quiet();
  const before = exchanges.length;
  const greeting = await sensor.call("greet", undefined, LIMIT);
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

await group("replies that no response has carried, or only a lost one", async () => {
  // The visitor makes three calls in one request, exchange number 2, after `@enter` and the acknowledgement of its reply.
  // Then these steps follow: the actions of the three calls end; the visitor polls, as it does when its timer runs, which
  // is not during this test; or it makes one more call. Each line: what the request of the last step carries, and how
  // many entries; for how long the server side holds a request; the exchange whose response is lost; the steps; and the
  // calls that the response to the last step has replies to.
  type Step = "end" | "poll" | "call";
  const lines: [what: string, entries: number, longPollTimeout: number, lost: number | undefined, steps: Step[], replies: string][] = [
    ["a new call, after the actions ended while no request was open", 1, 0, undefined, ["end", "call"], "2,3,4,5"],
    ["no entry, after the actions ended while no request was open", 0, 0, undefined, ["end", "poll"], "2,3,4"],
    ["no entry, after the response with the replies was lost", 0, 0, 3, ["end", "poll", "poll"], "2,3,4"],
    ["no entry, after the response with the replies was lost, on a server side that holds requests", 0, 60_000, 3, ["poll", "end", "poll"], "2,3,4"],
    ["the same calls again, after the response that acknowledged them was lost", 3, 0, 2, ["end", "poll"], "2,3,4"],
    ["the same calls again, after the response with the replies was lost, on a server side that holds requests", 3, 60_000, 2, ["end", "poll"], "2,3,4"],
  ];
  for (const [what, entries, longPollTimeout, lost, steps, replies] of lines) {
    const ran: number[] = [];
    let end = (): void => {};
    const ended = new Promise<void>((done) => (end = done));
    const later = async (n: number): Promise<number> => {
      ran.push(n);
      await ended;
      return n * 2;
    };
    const { far, near, exchanges, quiet } = joined({ longPollTimeout, lost, actions: { later } });
    /** Waits until this many requests have been sent, and all of them have ended, except for the newest one on a server
     * side that holds requests. */
    const sent = (count: number) => until(() => exchanges.length >= count && exchanges.slice(0, longPollTimeout > 0 ? count - 1 : count).every(({ ended }) => ended));
    const sensor = await near.open(SENSOR);
    await quiet();
    const calls = [1, 2, 3].map((n) => watch(sensor.call("later", n)));
    await sent(3);
    const [connection] = near.state().connections.values();
    const [hosted] = far.state().connections.values();
    const acts = { end, poll: () => near["remote.send"](connection), call: () => void watch(sensor.call("read")) };
    let last = 0;
    for (const step of steps) {
      last = exchanges.length;
      acts[step]();
      // When the actions have ended, the host has three replies, and a request that it held has left with them.
      if (step === "end") await until(() => hosted.queue.length === 3 && exchanges.every(({ ended }) => ended));
      else await sent(last + 1);
    }
    const arrived = (): boolean =>
      read(exchanges[last]?.asked)?.queue?.length === entries && read(exchanges[last]?.answered)?.queue?.map(({ reply }) => reply).join() === replies && calls.map(({ value }) => value).join() === "2,4,6";
    check(`the response to a request with ${what}, has all three replies`, (await until(arrived)) && ran.join() === "1,2,3");
    near.close();
    far.close();
  }
});

await group("a response with nothing new in it, on the client side", async () => {
  // Each request waits until the test responds to it. The polling timer does not run during the test. The client side
  // passes a response on in microtasks, so whatever a response causes has happened one turn of the event loop later.
  const requests: { asked?: Frame; respond(sync: number, ...queue: Entry[]): Promise<void> }[] = [];
  const asking = createClientEther<string>({
    pollInterval: 60_000,
    exchange: ({ data }) =>
      new Promise((done) => {
        const asked = read(keep(data));
        const respond = async (sync: number, ...queue: Entry[]): Promise<void> => {
          done(JSON.stringify({ from: "sensor", to: asked?.from, sync, queue }));
          await tick();
        };
        requests.push({ asked, respond });
      }),
  });
  const near = createCore({ ether: asking, extend: { random: counting() } });
  const opening = near.open(SENSOR);
  await tick();
  await requests[0].respond(1, { index: 40961, reply: 1 });
  const sensor = await opening;
  const reading = watch(sensor.call("read"));
  await tick();
  const carrying = requests.length;
  await requests[1].respond(1, { index: 40961, reply: 1 }); // the host had not received the call when it responded
  await requests[2].respond(1);
  const idle = requests.length;
  near["remote.send"](); // as the polling timer does
  await tick();
  await requests[3].respond(2, { index: 40962, reply: 2, payload: 21 });
  check(
    "while the visitor's call waits, neither a response that repeats an entry nor one with no entry causes a request, and the response with the reply causes one, the acknowledgement",
    carrying === 3 && idle === 3 && requests[3].asked?.queue?.[0]?.call === "read" && reading.value === 21 && requests.length === 5 && requests[4].asked?.sync === 40962 && requests[4].asked.queue?.length === 0,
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
  createCore({ ether: answering, extend: { random: counting() } }).expose({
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
    pollInterval: 5,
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
  const near = createCore({ ether: asking, extend: { random: counting(1000) } });
  const sensor = await near.open(SENSOR);
  const numbers = Array.from({ length: 50 }, (_, n) => n);
  // A call that rejects gives the text of its error, and the calls one after the other end there.
  const atOnce = await Promise.all(numbers.map((n) => sensor.call("double", n, LIMIT).catch(String)));
  const inTurn: unknown[] = [];
  for (let n = 0; n < 10 && typeof inTurn.at(-1) !== "string"; n++) inTurn.push(await sensor.call("later", n, LIMIT).catch(String));
  near.close();
  const rejected = [...atOnce, ...inTurn].filter((value) => typeof value === "string");
  check(
    `when every other exchange fails, before or after the far side takes it, every call still ends in its value${rejected.length === 0 ? "" : `, but ${rejected.length} of ${atOnce.length + inTurn.length} calls had none: ${rejected[0]}`}`,
    atOnce.join() === numbers.map((n) => n * 2).join() && inTurn.join() === numbers.slice(0, 10).map((n) => n * 3).join() && failed.asked > 2 && failed.answered > 2,
  );
  check("and each action ran once", ran.size === 60 && [...ran.values()].every((times) => times === 1));
});

await group("an exchange that throws a PortalError", async () => {
  const answering = createServerEther<string>();
  createCore({ ether: answering, extend: { random: counting() } }).expose({ id: "sensor", actions: { hang: () => new Promise(() => {}) }, allow: () => true });
  let refusing = true;
  let asked = 0;
  const asking = createClientEther<string>({
    pollInterval: 5,
    exchange: ({ data }) => {
      asked++;
      if (refusing) throw new PortalError("denied", "the far side answered 401");
      return answering.exchange({ data, who: "somebody" });
    },
  });
  const near = createCore({ ether: asking, extend: { random: counting(1000) } });
  const turned = await codeOf(near.open(SENSOR));
  await tick(30);
  check("open rejects with the code of the PortalError, and nothing is asked again over several periods of the clock", turned === "denied" && asked === 1);

  refusing = false;
  const closed: string[] = [];
  const sensor = await near.open({ ...SENSOR, onClose: (error) => void closed.push(`${error.code}:${error.message}`) });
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
  const { far, near, quiet } = joined();
  const sensor = await near.open({
    ...SENSOR,
    onClose: () => {
      throw new PortalError("denied", "onClose broke");
    },
  });
  await quiet();
  // For a while, uncaught errors are collected here instead of failing a test.
  const harness = process.listeners("uncaughtException");
  const caught: unknown[] = [];
  process.removeAllListeners("uncaughtException");
  process.on("uncaughtException", (error) => void caught.push(error));
  far.unexpose("sensor");
  const ended = await codeOf(sensor.call("read", undefined, LIMIT));
  await until(() => caught.length > 0);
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
    createCore({ ether, extend: { random: counting() } }).expose({ id: "sensor", actions: { where: () => name, hang: () => new Promise(() => {}) }, allow: () => true });
  let refused: unknown;
  const asking = createClientEther<string>({
    pollInterval: 5,
    exchange: ({ data, link }) => {
      if (link === refused) throw new PortalError("gone", "no such core");
      return sides.get(link as string)?.exchange({ data, who: "somebody" });
    },
  });
  const near = createCore({ ether: asking, extend: { random: counting(1000) } });
  const [attic, cellar] = await Promise.all([near.open({ ...SENSOR, link: "attic" }), near.open({ ...SENSOR, link: "cellar" })]);
  check("one asking ether reaches two far sides, told apart by the link given to open", (await attic.call("where", undefined, LIMIT)) === "attic" && (await cellar.call("where", undefined, LIMIT)) === "cellar");
  const hanging = watch(cellar.call("hang"));
  await tick(2);
  refused = "cellar";
  await until(() => hanging.done);
  check("a PortalError from one far side ends the connections over its link alone", hanging.code === "gone" && (await attic.call("where", undefined, LIMIT)) === "attic");
  near.close();
});

await group("the answering side alone, driven by hand", async () => {
  const answering = createServerEther<string>();
  let handed = 0;
  const far = createCore({
    ether: answering,
    extend: (base) => ({
      random: () => 40960,
      "local.receive": (arrival, core) => {
        handed++;
        return base["local.receive"](arrival, core);
      },
    }),
    limits: { frame: 2097152 },
  });
  /** A frame from the visitor `from` to the sensor, as JSON text. */
  const frame = (from: string, sync: number, queue: object[] = []): string => JSON.stringify({ from, to: "sensor", sync, queue });
  const enter = (from: string): string => frame(from, 0, [{ index: 1, call: "@enter" }]);
  /** Passes a frame to the server side, and parses its response. */
  const ask = async (data: string, who?: unknown): Promise<Frame | undefined> => {
    const answer = await answering.exchange({ data, who });
    return read(answer === undefined ? undefined : keep(answer));
  };

  const leave = JSON.stringify({ from: "a1", to: "sensor", error: { code: "gone", message: "left" } });
  const early = [await ask(frame("a1", 40961)), await ask(enter("a1"))];
  check(
    "before the first expose, a connection frame gets the ended frame with gone, and the core receives nothing",
    early.every((one) => one?.from === "sensor" && one.to === "a1" && one.error?.code === "gone") && handed === 0,
  );
  check("before the first expose, the ended frame gets no frame in response, and neither does data that is not a frame", (await ask(leave)) === undefined && (await ask("not a frame")) === undefined);
  const expose = (): void =>
    far.expose({
      id: "sensor",
      actions: { read: () => 21 },
      allow: (caller, action) => {
        if (action === "boom") throw new Error("allow broke");
        return caller.who !== "eve";
      },
    });
  expose();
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
  const long = frame("a1", 40962, [{ index: 3, call: "read", payload: "x".repeat(1200000) }]);
  const late = [await ask(frame("a1", 40962), "alice"), await ask(enter("d4")), await ask(long, "alice")];
  check(
    "after core.close(), a connection frame of any length that the core's limits.frame allows gets the ended frame with gone, and the core receives nothing",
    late.every((one) => one?.from === "sensor" && one.error?.code === "gone") && (await ask(leave)) === undefined && handed === closing,
  );
  expose();
  const back = await ask(enter("e5"), "alice");
  check("once the core exposes something again, it receives the frames again", back?.queue?.[0]?.reply === 1 && handed === closing + 1);
});

await group("a server side whose core closes while no request is in flight", async () => {
  const { far, near, exchanges, quiet } = joined({ pollInterval: 20 });
  const closed: string[] = [];
  const sensor = await near.open({ ...SENSOR, onClose: (error) => void closed.push(error.code) });
  await quiet();
  far.close();
  const reading = watch(sensor.call("read", undefined, { timeout: 1000 }));
  await until(() => reading.done);
  const then = exchanges.length;
  await tick(60);
  check(
    "after the server side's core has closed, the visitor's next frame gets the ended frame: its call rejects with gone, its onClose is called, and it sends nothing more",
    reading.code === "gone" && closed.join() === "gone" && near.state().connections.size === 0 && exchanges.length === then,
  );
  near.close();
});

await group("an exchange that takes longer than the polling interval", async () => {
  // Each exchange takes 5 intervals of the timer. A connection is idle for 15 of them, calls, and leaves.
  for (const [name, responseTimeout] of [
    ["with the default responseTimeout", undefined],
    ["with a responseTimeout of 0", 0],
  ] as const) {
    const answering = createServerEther<string>();
    createCore({ ether: answering, extend: { random: counting() } }).expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true });
    let flying = 0;
    let most = 0;
    const asked: (Frame | undefined)[] = [];
    const asking = createClientEther<string>({
      pollInterval: 20,
      responseTimeout,
      exchange: async ({ data }) => {
        asked.push(read(data));
        most = Math.max(most, ++flying);
        await tick(100);
        const answer = await answering.exchange({ data: keep(data), who: "somebody" });
        flying--;
        return answer === undefined ? undefined : keep(answer);
      },
    });
    const near = createCore({ ether: asking, extend: { random: counting(1000) } });
    const sensor = await near.open(SENSOR);
    await tick(300);
    const idle = most;
    const reading = await sensor.call("read", undefined, { timeout: 2000 });
    const inFlight = most;
    sensor.close();
    await tick(300);
    const carrying = asked.filter((one) => one?.queue?.some((entry) => entry.call === "read"));
    const leaving = asked.filter((one) => one?.error !== undefined);
    check(`${name}, the call returns its value, and one request carries it: the timer does not repeat a request that is still in flight`, reading === 21 && carrying.length === 1);
    check(`${name}, one request carries the ended frame`, leaving.length === 1);
    if (responseTimeout === undefined) check("an idle connection has at most 1 request in flight, and at most 2 while it calls", idle === 1 && inFlight <= 2);
    near.close();
  }
});

await group("an ended frame whose request fails", async () => {
  // The server side holds a visitor's last request for 60 milliseconds, so its response comes while the ended frame
  // fails.
  const idle = await timersAtRest();
  const answering = createServerEther<string>({ longPollTimeout: 60 });
  const left: string[] = [];
  const far = createCore({ ether: answering, extend: { random: counting() } });
  far.expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true, onClose: (_caller, error) => void left.push(error.code) });
  let failure: Error | undefined; // what every exchange throws, if anything
  let rejecting: unknown; // the link over which every exchange of a connection frame throws a PortalError, if any
  const ended: { at: number; from?: string; link: unknown }[] = []; // each request with an ended frame
  const asking = createClientEther<string>({
    pollInterval: 20,
    exchange: ({ data, link }) => {
      const frame = read(data);
      if (frame?.error !== undefined) ended.push({ at: Date.now(), from: frame.from, link });
      else if (rejecting === link) throw new PortalError("denied", "status 401");
      if (failure) throw failure;
      return answering.exchange({ data: keep(data), who: "somebody" });
    },
  });
  const near = createCore({ ether: asking, extend: { random: counting(1000) } });
  /** Enters over each of these links, and then every request fails. */
  const enter = async (...links: string[]) => {
    failure = undefined;
    const visits = [];
    for (const link of links) visits.push(await near.open({ ...SENSOR, link }));
    await tick(5);
    failure = new Error("the request was lost");
    ended.length = 0;
    return visits;
  };

  const [first] = await enter("attic");
  first.close();
  await until(() => ended.length >= 5);
  check(
    "the timer sends the ended frame again while its request fails, once per interval",
    ended.length >= 5 && ended[ended.length - 1].at - ended[0].at >= (ended.length - 2) * 15 && left.length === 0 && near.state().connections.size === 0,
  );
  failure = undefined;
  await until(() => left.length > 0);
  const then = ended.length;
  await tick(100);
  check("once the ended frame has a response, it is not sent again: the host has ended the connection, and its onClose was called once", left.join() === "gone" && far.state().connections.size === 0 && ended.length === then);

  const [second] = await enter("attic");
  second.close();
  await until(() => ended.length >= 2);
  failure = new PortalError("denied", "status 401");
  const before = ended.length;
  await until(() => ended.length > before);
  await tick(100);
  check("an ended frame that the other side rejects is not sent again", ended.length === before + 1);

  const [third, , fourth] = await enter("attic", "attic", "cellar");
  third.close();
  fourth.close();
  await until(() => ended.length >= 4);
  rejecting = "attic";
  await until(() => near.state().connections.size === 0);
  const rejected = ended.length;
  await until(() => ended.length > rejected);
  await tick(100);
  const later = ended.slice(rejected);
  check("once the other side has rejected a connection over a link, no ended frame is sent again over that link, and one over another link still is", later.length > 0 && later.every((one) => one.link === "cellar"));

  ended.length = 0;
  const givenUp = await codeOf(near.open({ id: "sensor", timeout: 30, link: "yard" }));
  await tick(100);
  check("a visitor that gives up before it is accepted sends its ended frame once", givenUp === "timeout" && ended.filter((one) => one.link === "yard").length === 1);

  near.close();
  const closing = ended.length;
  await tick(50);
  const stopped = (await until(() => timers() === idle)) && ended.length === closing;
  await codeOf(near.open({ id: "sensor", timeout: 100, link: "yard" }));
  near.close();
  check("after core.close(), the ended frame is not sent again, also when the core is used again, and nothing is left running", stopped && ended.slice(closing).every((one) => one.link === "yard"));
});

await group("after core.close() on the asking side", async () => {
  const answering = createServerEther<string>();
  createCore({ ether: answering, extend: { random: () => 40960 } }).expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true });
  let asked = 0;
  let slow = 0; // milliseconds that a response takes to come back
  const open: (string | undefined)[] = []; // the visitor of each request in progress
  const asking = createClientEther<string>({
    pollInterval: 5,
    exchange: async ({ data }) => {
      asked++;
      const visitor = read(data)?.from;
      open.push(visitor);
      const answer = await answering.exchange({ data: keep(data), who: "somebody" });
      await tick(slow);
      open.splice(open.indexOf(visitor), 1);
      return answer === undefined ? undefined : keep(answer);
    },
  });
  const arrived: unknown[] = [];
  const near = createCore({
    ether: asking,
    extend: (base) => ({
      random: counting(),
      "local.receive": (arrival, core) => {
        arrived.push(arrival.data);
        return base["local.receive"](arrival, core);
      },
    }),
  });
  const sensor = await near.open(SENSOR);
  await sensor.call("read", undefined, LIMIT);
  const first = [...near.state().connections.values()][0].ownId;
  slow = 20;
  const reading = watch(sensor.call("read"));
  await until(() => open.includes(first));
  near.close();
  const closing = arrived.length;
  const again = await near.open(SENSOR);
  await until(() => !open.includes(first)); // every request made before close() has its response
  const stale = arrived.slice(closing).filter((data) => read(data)?.to === first);
  check(
    "an answer to a request made before close() is dropped, also when the core is used again meanwhile",
    reading.code === "gone" && stale.length === 0 && again.id === "sensor" && (await again.call("read", undefined, LIMIT)) === 21,
  );
  near.close();
  const after = asked;
  await tick(30);
  near["ether.send"]({ data: JSON.stringify({ from: first, to: "sensor", sync: 40961, queue: [] }), link: undefined });
  check("after core.close(), nothing is asked any more: not on the clock, and not when a frame is handed to ether.send", asked === after);
});

await group("over bytes", async () => {
  const answering = createServerEther<Uint8Array>();
  const far = createCore({ ether: answering, packager: cbor, extend: { random: counting() } });
  far.expose({ id: "sensor", actions: { read: () => ({ celsius: 21 }), echo: (payload) => payload }, allow: () => true });
  const kinds = new Set<string>();
  const asking = createClientEther<Uint8Array>({
    exchange: async ({ data }) => {
      const answer = await answering.exchange({ data, who: "somebody" });
      for (const one of [data, answer]) if (one !== undefined) kinds.add(one.constructor.name);
      return answer;
    },
  });
  const near = createCore({ ether: asking, packager: cbor, extend: { random: counting(1000) } });
  const sensor = await near.open(SENSOR);
  const echoed = await sensor.call("echo", new Uint8Array([0, 1, 254, 255]), LIMIT);
  check(
    "with cbor, frames go as bytes both ways, and the calls come to their values",
    (await sensor.call("read", undefined, LIMIT)).celsius === 21 && echoed instanceof Uint8Array && echoed.join() === "0,1,254,255" && [...kinds].join() === "Uint8Array",
  );
  near.close();
  far.close();
  const late = await answering.exchange({ data: cbor.pack({ from: "a1", to: "sensor", sync: 5, queue: [] }, far) });
  check("after core.close(), the ended frame is packed as that core packs", late !== undefined && (cbor.unpack(late, far) as Frame).error?.code === "gone");
});

/** A timeout that no test waits for. What arrives within the second that `until` waits has not waited for this
 * timeout. */
const MINUTE = 60_000;

await group("an answering side that holds a request", async () => {
  // Connected, with a `longPollTimeout` of a minute. The polling timer fires once a minute too, so that every request
  // here is sent for a call's frame.
  const holding = joined({ longPollTimeout: MINUTE, actions: { later: () => new Promise((done) => setTimeout(done, 30, "at last")) } });
  const sensor = await holding.near.open(SENSOR);
  await holding.quiet();
  let before = holding.exchanges.length;
  const replied = watch(sensor.call("later", undefined, LIMIT));
  await until(() => replied.done);
  const [called, ...after] = holding.exchanges.slice(before);
  check(
    "with longPollTimeout, an action that ends later is replied to in the answer to its own call: one request carries the call, and its answer the reply",
    replied.value === "at last" &&
      read(called?.asked)?.queue?.[0]?.call === "later" &&
      read(called?.answered)?.queue?.some((entry) => entry.reply === read(called?.asked)?.queue?.[0]?.index && entry.payload === "at last") === true &&
      after.every((one) => read(one.asked)?.queue?.length === 0),
  );
  holding.near.close();

  const calling = joined({ longPollTimeout: MINUTE });
  let ran = 0;
  const name = (): string => {
    ran++;
    return "alice";
  };
  await calling.near.open({ ...SENSOR, actions: { name } });
  await calling.quiet();
  const [visit] = calling.far.state().connections.values();
  const named = watch(visit.caller.call("name", undefined, LIMIT));
  await until(() => named.done);
  const carried = calling.exchanges.find((one) => read(one.answered)?.queue?.some((entry) => entry.call === "name"));
  check(
    "while a request is held, the host calls the visitor back in its answer: the visitor's action runs at once, well before longPollTimeout or the clock",
    named.value === "alice" && ran === 1 && read(carried?.asked)?.queue?.length === 0,
  );
  calling.near.close();

  let end = (_: string): void => {};
  const today = joined({ actions: { later: () => new Promise<string>((done) => (end = done)) } });
  const unheld = await today.near.open(SENSOR);
  await today.quiet();
  before = today.exchanges.length;
  const waiting = watch(unheld.call("later"));
  await until(() => today.exchanges[before]?.ended === true);
  end("at last");
  await tick(20);
  const [confirmed, ...others] = today.exchanges.slice(before);
  check(
    "with no longPollTimeout, the answer to a call whose action ends later only confirms it, and its reply waits for a later request",
    others.length === 0 &&
      read(confirmed?.answered)?.sync === read(confirmed?.asked)?.queue?.[0]?.index &&
      read(confirmed?.answered)?.queue?.length === 0 &&
      !waiting.done,
  );
  today.near.close();
  await until(() => today.exchanges.every(({ ended }) => ended));
  for (const pair of [holding, calling, today]) pair.far.close();
});

await group("an answering side that holds a request, by hand", async () => {
  /** A frame from the visitor `from` to the sensor, as JSON text. */
  const frame = (from: string, sync: number, queue: object[] = []): string => JSON.stringify({ from, to: "sensor", sync, queue });
  /** The server side alone, which holds a request for so many milliseconds, given a visitor's frames as requests. */
  const byHand = (longPollTimeout: number) => {
    const answering = createServerEther<string>({ longPollTimeout });
    const far = createCore({ ether: answering, extend: { random: () => 40960 } });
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
    const request = (data: string) => answering.exchange({ data, who: "somebody" });
    return {
      far,
      expose,
      request,
      /** Passes a frame to the server side as one request, and watches its response. */
      ask: (data: string) => watch(request(data)),
      /** Enters as `from`. The response carries the reply to @enter, so it is not held. */
      enter: (from: string) => request(frame(from, 0, [{ index: 1, call: "@enter" }])),
    };
  };

  const short = byHand(300);
  await short.enter("a1");
  const quietSince = Date.now();
  const quiet = short.ask(frame("a1", 40961));
  await tick(50);
  const early = quiet.done;
  await until(() => quiet.done);
  check(
    "a request that brings nothing new is held: no answer after 50 ms, and an answer with nothing once longPollTimeout has run out",
    !early && quiet.done && quiet.value === undefined && Date.now() - quietSince >= 290,
  );
  short.far.close();

  const { far, expose, request, ask, enter } = byHand(MINUTE);
  await enter("a1");
  const older = ask(frame("a1", 40961));
  await tick(50);
  const olderHeld = !older.done;
  const newer = ask(frame("a1", 40961));
  const letGo = (await until(() => older.done)) && older.value === undefined;
  await tick(50);
  check("a newer request of the same connection lets the held one go at once, and is held itself", olderHeld && letGo && !newer.done);

  const leaving = ask(JSON.stringify({ from: "a1", to: "sensor", error: { code: "gone", message: "left" } }));
  await until(() => leaving.done && newer.done);
  check(
    "a request that brings the ended frame is answered at once with nothing, and so is the request held for that connection",
    leaving.done && leaving.value === undefined && newer.done && newer.value === undefined && far.state().connections.size === 0,
  );

  await enter("b2");
  const ending = ask(frame("b2", 40961));
  await tick(20);
  const heldThen = !ending.done;
  far.unexpose("sensor");
  await until(() => ending.done);
  check(
    "when the host ends a connection while a request of it is held, as when what is exposed is taken back, the request is answered at once with the ended frame",
    heldThen && ending.done && read(ending.value)?.error?.code === "gone",
  );

  expose();
  await enter("c3");
  const outlived = ask(frame("c3", 40961));
  await tick(20);
  const heldBefore = !outlived.done;
  const thrown = await codeOf(request(frame("c3", 40961, [{ index: 2, call: "boom" }])));
  await until(() => outlived.done);
  check(
    "a newer request lets the held one go at once also when the program's own code throws while its frame is taken",
    heldBefore && thrown === "Error" && outlived.done,
  );

  await enter("d4");
  await enter("e5");
  const idle = await timersAtRest();
  const both = [ask(frame("d4", 40961)), ask(frame("e5", 40961))];
  await tick(20);
  const held = both.every((one) => !one.done) && timers() === idle + 2;
  far.close();
  await until(() => both.every((one) => one.done) && timers() === idle);
  check(
    "core.close() on the answering side answers every held request at once, with the ended frame, and then nothing is left running",
    held && both.every((one) => one.done && read(one.value)?.error?.code === "gone") && timers() === idle,
  );
});

await group("an asking side with responseTimeout, driven by hand", async () => {
  /** A request, pending until the test responds to it or fails it: the frame it carried, and when it was sent. */
  type Open = { asked?: Frame; at: number; answer(data?: string): void; fail(): void };
  /** A frame from the sensor to the visitor `ownId`, as JSON text. */
  const frame = (ownId: string, sync: number, queue: Entry[] = []): string => JSON.stringify({ from: "sensor", to: ownId, sync, queue });
  const idle = await timersAtRest();
  /** A core over a client ether whose timer ticks every 20 milliseconds, and skips a connection for at most
   * `responseTimeout`. Each request waits until the test responds to it, with a hand-written frame from the sensor or
   * with nothing, or fails it. Every visitor enters over the same link: the one that open uses when it is given
   * none. */
  const driven = (responseTimeout: number) => {
    const requests: Open[] = [];
    const asking = createClientEther<string>({
      pollInterval: 20,
      responseTimeout,
      exchange: ({ data }) =>
        new Promise<string | undefined>((answer, reject) => {
          requests.push({ asked: read(data), at: Date.now(), answer, fail: () => reject(new Error("the request was lost")) });
        }),
    });
    const near = createCore({ ether: asking, extend: { random: counting() } });
    /** The requests of the visitor `ownId`, from index `from` on. */
    const of = (ownId: string, from: number): (Open | undefined)[] => requests.slice(from).filter((one) => one.asked?.from === ownId);
    /** The newest request of the visitor `ownId`, once it carries nothing: the acknowledgement of what the visitor
     * got. */
    const quiet = async (ownId: string): Promise<Open | undefined> => {
      await until(() => of(ownId, 0).at(-1)?.asked?.queue?.length === 0);
      return of(ownId, 0).at(-1);
    };
    /** Enters as a new visitor, and responds to its @enter request with the reply to it. Returns the visitor's id, the
     * host's side, and the visitor's acknowledgement of that reply, its newest request. */
    const enter = async () => {
      const from = requests.length;
      const opening = near.open(SENSOR);
      await until(() => requests.length > from);
      const ownId = requests[from].asked?.from ?? "";
      requests[from].answer(frame(ownId, 1, [{ index: 40961, reply: 1 }]));
      const host = await opening;
      return { ownId, host, entered: await quiet(ownId) };
    };
    return { near, requests, of, quiet, enter };
  };

  // With a `responseTimeout` of 300 milliseconds, which runs out.
  const short = driven(300);
  const first = await short.enter();
  let from = short.requests.length;
  await until(() => short.of(first.ownId, from).length > 0);
  const [next] = short.of(first.ownId, from);
  check(
    "with responseTimeout, a quiet connection whose request is not answered is not asked on the clock until responseTimeout is over",
    first.entered?.asked?.sync === 40961 && (next === undefined || next.at - first.entered.at >= 290),
  );
  check("it is asked again once responseTimeout is over and no answer came, with nothing new", next !== undefined && next.asked?.queue?.length === 0);

  from = short.requests.length;
  void watch(first.host.call("read"));
  await until(() => short.of(first.ownId, from).length > 1);
  const [sent, second] = short.of(first.ownId, from);
  check(
    "the timer does not send an unacknowledged entry again while the request that carries it waits, until responseTimeout is over",
    sent?.asked?.queue?.[0]?.call === "read" && second?.asked?.queue?.[0]?.call === "read" && second.at - sent.at >= 290,
  );
  short.near.close();

  // With a `responseTimeout` of a minute, so that a request within the second that `until` waits is not one after it.
  const { near, requests, of, quiet, enter } = driven(MINUTE);
  const a = await enter();
  from = requests.length;
  a.entered?.answer();
  await until(() => of(a.ownId, from).length > 0);
  const [answered] = of(a.ownId, from);
  check("it is asked at the next turn of the clock once its answer has come, well before responseTimeout is over", answered !== undefined);

  from = requests.length;
  answered?.fail();
  await until(() => of(a.ownId, from).length > 0);
  const [failed] = of(a.ownId, from);
  check("a request that fails counts as answered: the clock asks at its next turn", failed !== undefined);

  from = requests.length;
  const reading = watch(a.host.call("read"));
  await until(() => of(a.ownId, from).length > 0);
  const [calling] = of(a.ownId, from);
  check("a call made while a request is open leaves at once", calling?.asked?.queue?.[0]?.call === "read");

  calling?.answer(frame(a.ownId, 2, [{ index: 40962, reply: 2, payload: 21 }]));
  await until(() => reading.done);
  const confirmed = await quiet(a.ownId);
  from = requests.length;
  failed?.answer();
  await tick(100);
  check(
    "an older request answered while a newer one waits does not make the clock ask",
    reading.value === 21 && confirmed?.asked?.sync === 40962 && of(a.ownId, from).length === 0,
  );

  from = requests.length;
  const waited = watch(a.host.call("read"));
  await until(() => of(a.ownId, from).length > 0);
  const [carrying] = of(a.ownId, from);
  carrying?.fail();
  await until(() => of(a.ownId, from).length > 1);
  const [, again] = of(a.ownId, from);
  check("when that request fails, the timer sends the entry again at its next run", carrying?.asked?.queue?.[0]?.call === "read" && again?.asked?.queue?.[0]?.call === "read");
  again?.answer(frame(a.ownId, 3, [{ index: 40963, reply: 3, payload: 21 }]));
  await until(() => waited.done);
  const last = await quiet(a.ownId);

  const b = await enter();
  from = requests.length;
  last?.answer();
  await until(() => of(a.ownId, from).length > 0);
  await tick(50);
  check(
    "of two connections over one link, only the one with a request open is left out: the other is asked at the next turn, once",
    last?.asked?.sync === 40963 && of(a.ownId, from).length === 1 && of(b.ownId, from).length === 0,
  );

  near.close();
  const closing = requests.length;
  await tick(60);
  check("after core.close() nothing is left running, and the clock asks nothing more", (await until(() => timers() === idle)) && requests.length === closing);
});

await group("an asking side with responseTimeout, joined to an answering side that holds requests", async () => {
  // The server side holds a request for 200 milliseconds. The client side's timer ticks every 10, and skips a
  // connection for at most 300.
  const short = joined({ longPollTimeout: 200, pollInterval: 10, responseTimeout: 300 });
  await short.near.open(SENSOR);
  await short.quiet();
  const before = short.exchanges.length;
  await tick(1000);
  const made = short.exchanges.slice(before);
  check(
    "over a second, a quiet connection makes about one request per longPollTimeout, each with nothing new, where the clock turns every 10 milliseconds: from 2 to 8",
    made.length >= 2 && made.length <= 8 && made.every((one) => read(one.asked)?.queue?.length === 0),
  );
  short.near.close();
  short.far.close();

  // With a `longPollTimeout` and a `responseTimeout` of a minute.
  const { far, near, quiet } = joined({ longPollTimeout: MINUTE, pollInterval: 10, responseTimeout: MINUTE, actions: { later: () => new Promise((done) => setTimeout(done, 50, "at last")) } });
  let ran = 0;
  const name = (): string => {
    ran++;
    return "alice";
  };
  const sensor = await near.open({ ...SENSOR, actions: { name } });
  const replied = watch(sensor.call("later", undefined, LIMIT));
  await until(() => replied.done);
  check("a reply that is said later still arrives at once, well before either timeout", replied.value === "at last");

  await quiet();
  const [visit] = far.state().connections.values();
  const named = watch(visit.caller.call("name", undefined, LIMIT));
  await until(() => named.done);
  check("a call from the far side still arrives at once: the visitor's action runs well before either timeout", named.value === "alice" && ran === 1);
  near.close();
  far.close();
});

finish();
