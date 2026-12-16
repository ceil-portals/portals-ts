// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The portals core over HTTP, both sides in one process: the client side's `fetch` creates a `Request` and passes it
// to the server side's `handle`, and nothing listens on a port. A test that needs particular statuses has its own stub
// `fetch` that returns them.
//
// Each portal draws its random numbers from its own counter, so a frame is the same from run to run. How many frames a
// timer adds may vary.
//
//   FRAMES_OUT=frames.jsonl node tests/http.ts
//
// also appends every frame sent between two connected sides to the file, one per line.

import { createPortal, type Actions, type Caller } from "../../core/src/index.ts";
import { check, codeOf, counting, finish, group, keep, tick, watch } from "../../core/tests/support/harness.ts";
import { createHttpClientEther, createHttpServerEther } from "../src/index.ts";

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

/** One request as it was made, the sender's identity that it was passed to `handle` with, and its response once that
 * is back. */
type Kept = { method: string; url: string; redirect: string; headers: Headers; who: unknown; body?: string; response?: { status: number; type: string | null; body: string } };

/** The portal's address in these tests. */
const ADDRESS = "https://portal.example/sensor";

const read = (text: string | undefined): Frame | undefined => (text ? JSON.parse(text) : undefined);

/** Waits up to a second for `test` to return true, and returns whether it did. */
const until = async (test: () => boolean): Promise<boolean> => {
  for (let waited = 0; waited < 200 && !test(); waited++) await tick(5);
  return test();
};

/** How many timers keep Node running. */
const timers = (): number => process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length;

/** A portal `far` that exposes "sensor" over the server ether, and a portal `near` connected to it over the client
 * ether, whose `fetch` creates a `Request` and passes it to `handle` with `side.who` as the sender's identity. Every
 * request is recorded as it was made, with its response once that is back. The host counts from 40961, and the timer
 * polls once a minute unless `again` sets another interval. `hold` is the server side's, and `askingHold` the client
 * side's. */
const joined = (
  options: {
    hold?: number;
    again?: number;
    askingHold?: number;
    token?: () => string | undefined | Promise<string | undefined>;
    actions?: Actions;
    allow?: (caller: Caller, action: string) => boolean;
  } = {},
) => {
  const answering = createHttpServerEther({ hold: options.hold });
  const far = createPortal({ ether: answering, extend: { random: () => 40960 } });
  far.expose({ id: "sensor", description: "A temperature sensor", actions: { read: () => ({ celsius: 21 }), ...options.actions }, allow: options.allow ?? (() => true) });
  const kept: Kept[] = [];
  const side: { who: unknown } = { who: "alice" };
  const near = createPortal({
    ether: createHttpClientEther({
      url: ADDRESS,
      token: options.token,
      again: options.again ?? 60_000,
      hold: options.askingHold,
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const one: Kept = { method: request.method, url: request.url, redirect: request.redirect, headers: request.headers, who: side.who };
        kept.push(one);
        one.body = keep(await request.clone().text());
        const response = await answering.handle({ request, who: side.who });
        const body = await response.clone().text();
        one.response = { status: response.status, type: response.headers.get("Content-Type"), body: body === "" ? body : keep(body) };
        return response;
      },
    }),
    extend: { random: counting() },
  });
  return { answering, far, near, kept, side };
};

await group("open, @describe and a call, and what the requests and their answers are", async () => {
  const { answering, far, near, kept } = joined();
  const sensor = await near.open("sensor");
  const described = await sensor.call("@describe");
  const reading = await sensor.call("read");
  await tick(5);
  check(
    "open gives the host's side, and @describe and a call give what they came to",
    sensor.id === "sensor" && described.description === "A temperature sensor" && reading.celsius === 21,
  );
  check(
    "every request is a POST to the url, with Content-Type: application/json and a frame as JSON text as its body",
    kept.length >= 4 &&
      kept.every((one) => one.method === "POST" && one.url === ADDRESS && one.headers.get("Content-Type") === "application/json" && read(one.body)?.to === "sensor"),
  );
  check("no request follows a redirect: each is made so that a redirect fails it", kept.every((one) => one.redirect === "error"));
  const answered = kept.filter((one) => one.response !== undefined);
  check(
    "each answer is 200 with Content-Type: application/json, and its body a frame as JSON text or empty: both are among them",
    answered.length >= 3 &&
      answered.every((one) => one.response?.status === 200 && one.response.type === "application/json" && (one.response.body === "" || read(one.response.body)?.from === "sensor")) &&
      answered.some((one) => one.response?.body === "") &&
      answered.some((one) => one.response?.body !== ""),
  );
  const got = await answering.handle({ request: new Request(ADDRESS) });
  check("a GET is answered 405, with Allow: POST", got.status === 405 && got.headers.get("Allow") === "POST");
  near.close();
  far.close();
});

await group("a token", async () => {
  let given = 0;
  const giving = joined({ token: async () => `t${++given}` });
  const sensor = await giving.near.open("sensor");
  await sensor.call("read");
  await tick(5);
  const bearers = giving.kept.map((one) => one.headers.get("Authorization"));
  check(
    "a token that gives text is sent as Authorization: Bearer and the text, and is asked for at every request",
    bearers.length >= 3 && given === bearers.length && new Set(bearers).size === bearers.length && bearers.every((one) => /^Bearer t\d+$/.test(one ?? "")),
  );
  const none = joined({ token: () => undefined });
  const other = await none.near.open("sensor");
  await other.call("read");
  check("a token that gives nothing sends no such header", none.kept.length >= 3 && none.kept.every((one) => !one.headers.has("Authorization")));
  for (const pair of [giving, none]) {
    pair.near.close();
    pair.far.close();
  }
});

await group("a link", async () => {
  const ELSEWHERE = "https://elsewhere.example/portal";
  let given = 0;
  const { far, near, kept } = joined({ token: () => `t${++given}` });
  const sensor = await near.open({ id: "sensor", link: ELSEWHERE });
  await sensor.call("read");
  check("open with a link asks that address in place of the url", kept.length >= 3 && kept.every((one) => one.url === ELSEWHERE));
  const asked = given;
  const direct = await near.open("sensor");
  await direct.call("read");
  const [there, here] = [ELSEWHERE, ADDRESS].map((url) => kept.filter((one) => one.url === url));
  check(
    "the token goes to the url alone: a request to a link carries no Authorization and does not ask for the token, and a request to the url carries it",
    asked === 0 && there.length >= 3 && there.every((one) => !one.headers.has("Authorization")) && here.length >= 3 && here.every((one) => /^Bearer t\d+$/.test(one.headers.get("Authorization") ?? "")),
  );
  near.close();
  far.close();
});

await group("a portal that will not have this client", async () => {
  const seen: string[] = [];
  for (const status of [401, 403, 404]) {
    let asked = 0;
    const near = createPortal({
      ether: createHttpClientEther({
        url: ADDRESS,
        again: 5,
        fetch: async () => {
          asked++;
          return new Response(null, { status });
        },
      }),
      extend: { random: counting() },
    });
    const code = await codeOf(near.open({ id: "sensor", timeout: 1000 }));
    await tick(30);
    seen.push(`${status}: ${code}, asked ${asked}`);
    near.close();
  }
  check(
    "401, 403 and 404 each: open rejects with denied, and that connection does not ask again over several periods of the clock",
    seen.join("; ") === "401: denied, asked 1; 403: denied, asked 1; 404: denied, asked 1",
  );
});

await group("a request that fails", async () => {
  const answering = createHttpServerEther();
  const far = createPortal({ ether: answering, extend: { random: () => 40960 } });
  let ran = 0;
  far.expose({
    id: "sensor",
    actions: {
      double: (n: number) => {
        ran++;
        return n * 2;
      },
    },
    allow: () => true,
  });
  // The first two requests that carry the call fail before they reach the other side: one gets a 500, and one gets no
  // response at all.
  const failures = ["500", "no response"];
  const failed: string[] = [];
  const near = createPortal({
    ether: createHttpClientEther({
      url: ADDRESS,
      again: 20,
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const carries = read(await request.clone().text())?.queue?.some((entry) => entry.call === "double") === true;
        const failure = carries ? failures.shift() : undefined;
        if (failure !== undefined) failed.push(failure);
        if (failure === "500") return new Response(null, { status: 500 });
        if (failure === "no response") throw new TypeError("fetch failed");
        return answering.handle({ request, who: "alice" });
      },
    }),
    extend: { random: counting() },
  });
  const sensor = await near.open("sensor");
  const doubled = watch(sensor.call("double", 21, { timeout: 1000 }));
  await until(() => doubled.done);
  check(
    "a 500 and a fetch that throws each lose the frame, the clock asks again, and the call still comes to its value, its action run once",
    failed.join() === "500,no response" && doubled.value === 42 && ran === 1,
  );
  near.close();
  far.close();
});

await group("who", async () => {
  const whos: unknown[] = [];
  const { far, near, kept, side } = joined({
    again: 20,
    actions: {
      whoami: (_payload, caller) => {
        whos.push(caller.who);
        return caller.who;
      },
    },
  });
  const sensor = await near.open("sensor");
  const first = await sensor.call("whoami");
  side.who = "eve";
  const second = watch(sensor.call("whoami", undefined, { timeout: 1000 }));
  await tick(50);
  const fromEve = kept.filter((one) => one.who === "eve" && one.response !== undefined);
  const dropped = !second.done && fromEve.length > 0 && fromEve.every((one) => one.response?.status === 200 && one.response.body === "");
  side.who = "alice";
  await until(() => second.done);
  check("who given to handle is the caller.who of the action", first === "alice" && second.value === "alice");
  check(
    "a request with another who in the same connection is dropped: it is answered with an empty body, and nothing in it is taken (rule 19)",
    dropped && whos.join() === "alice,alice",
  );
  near.close();
  far.close();
});

await group("an action that ends later", async () => {
  const { far, near, kept } = joined({ actions: { later: () => new Promise((done) => setTimeout(done, 30, "at last")) } });
  const sensor = await near.open("sensor");
  await tick(5);
  const before = kept.length;
  const later = watch(sensor.call("later", undefined, { timeout: 1000 }));
  await until(() => later.done);
  const [called, ...after] = kept.slice(before);
  const index = read(called?.body)?.queue?.[0]?.index;
  check(
    "with the hold left out, an action that ends later is replied to in the answer to its own call: one request carries the call, and its answer the reply",
    later.value === "at last" &&
      read(called?.body)?.queue?.[0]?.call === "later" &&
      read(called?.response?.body)?.queue?.some((entry) => entry.reply === index && entry.payload === "at last") === true &&
      after.every((one) => read(one.body)?.queue?.length === 0),
  );
  near.close();
  far.close();
});

await group("a call back", async () => {
  const { far, near, kept } = joined();
  let ran = 0;
  await near.open({
    id: "sensor",
    actions: {
      name: () => {
        ran = Date.now();
        return "alice";
      },
    },
  });
  await tick(5);
  const [visit] = far.state().connections.values();
  const began = Date.now();
  const named = watch(visit.caller.call("name", undefined, { timeout: 1000 }));
  await until(() => named.done);
  const carried = kept.find((one) => read(one.response?.body)?.queue?.some((entry) => entry.call === "name"));
  check(
    "the host calls the visitor back while a request is held: the call arrives at once, in the answer to that request, and the visitor's action runs well before hold or the clock",
    named.value === "alice" && ran >= began && ran - began < 100 && read(carried?.body)?.queue?.length === 0,
  );
  near.close();
  far.close();
});

await group("an allow that throws", async () => {
  // For a while, uncaught errors are collected here instead of failing a test.
  const harness = process.listeners("uncaughtException");
  const caught: unknown[] = [];
  process.removeAllListeners("uncaughtException");
  process.on("uncaughtException", (error) => void caught.push(error));
  const { far, near, kept } = joined({
    again: 20,
    allow: (_caller, action) => {
      if (action === "boom") throw new Error("allow broke");
      return true;
    },
  });
  const sensor = await near.open("sensor");
  const code = await codeOf(sensor.call("boom", undefined, { timeout: 1000 }));
  await tick(5);
  process.removeAllListeners("uncaughtException");
  for (const listener of harness) process.on("uncaughtException", listener);
  const carrying = kept.filter((one) => read(one.body)?.queue?.some((entry) => entry.call === "boom"));
  check(
    "when the program's allow throws, handle answers 500, the call is replied to as failed with the next request, and nothing is left unhandled",
    carrying[0]?.response?.status === 500 && code === "failed" && caught.length === 0,
  );
  near.close();
  far.close();
});

await group("close on both sides", async () => {
  const idle = timers();
  const { far, near } = joined();
  const sensor = await near.open("sensor");
  await sensor.call("read");
  await tick(5);
  const running = timers();
  near.close();
  far.close();
  await tick(5);
  check("after close on both sides nothing is left running: neither the clock nor a held request", running === idle + 2 && timers() === idle);
});

await group("a quiet connection", async () => {
  // The server side holds a request for 200 milliseconds, and the timer ticks every 10.
  const holding = joined({ hold: 200, again: 10 });
  await holding.near.open("sensor");
  await tick(20);
  let before = holding.kept.length;
  await tick(1000);
  const held = holding.kept.length - before;
  check("with the asking side's hold left out, a quiet connection makes about one request per hold, not one per again: from 2 to 8 in a second", held >= 2 && held <= 8);
  holding.near.close();
  holding.far.close();

  const asking = joined({ hold: 200, again: 10, askingHold: 0 });
  await asking.near.open("sensor");
  await tick(20);
  before = asking.kept.length;
  await tick(200);
  const every = asking.kept.length - before;
  check("hold reaches the ether: with the asking side's hold at 0, the clock asks at every turn, 5 times or more in 200 milliseconds", every >= 5);
  asking.near.close();
  asking.far.close();
});

finish();
