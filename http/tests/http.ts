// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The portals core over HTTP, both sides in one process: the client side's `fetch` creates a `Request` and passes it
// to the server side's `handle`, and nothing listens on a port. A test that needs particular statuses has its own stub
// `fetch` that returns them.
//
// Each core draws its random numbers from its own counter, so a frame is the same from run to run. How many frames a
// timer adds may vary.
//
//   FRAMES_OUT=frames.jsonl node tests/http.ts
//
// also appends every frame sent between two connected sides to the file, one per line.

import { cbor, createCore, json, type Actions, type Caller, type Extension, type Packager } from "../../core/src/index.ts";
import { check, codeOf, counting, finish, group, keep, tick, watch } from "../../core/tests/support/harness.ts";
import { createHttpClientEther, createHttpServerEther, type HttpData } from "../src/index.ts";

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

/** The core's address in these tests. */
const ADDRESS = "https://portal.example/sensor";

const read = (text: string | undefined): Frame | undefined => (text ? JSON.parse(text) : undefined);

/** A body of `count` pieces of `size` spaces each. A piece counts as read once the body has returned it. */
const spaces = (size: number, count: number) => {
  const counted = { read: 0, canceled: false };
  const body = new ReadableStream<Uint8Array>(
    {
      pull: (controller) => {
        if (counted.read === size * count) return controller.close();
        counted.read += size;
        controller.enqueue(new Uint8Array(size).fill(0x20));
      },
      cancel: () => {
        counted.canceled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { body, counted };
};

/** These bytes as a body that arrives in pieces of 1 to 5 bytes. */
const inPieces = (bytes: Uint8Array): ReadableStream<Uint8Array> => {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull: (controller) => {
      if (at === bytes.length) return controller.close();
      const piece = bytes.slice(at, at + 1 + (at % 5));
      at += piece.length;
      controller.enqueue(piece);
    },
  });
};

/** The limit of each call that a test waits for, and of each `open`. The polling timer keeps Node running, so without a
 * limit, a test whose frame does not arrive would wait forever instead of failing. */
const LIMIT = { timeout: 1000 };
const SENSOR = { id: "sensor", ...LIMIT };

/** Waits up to a second for `test` to return true, and returns whether it did. */
const until = async (test: () => boolean): Promise<boolean> => {
  for (let waited = 0; waited < 200 && !test(); waited++) await tick(5);
  return test();
};

/** How many timers keep Node running. */
const timers = (): number => process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length;

/** A core `far` that exposes "sensor" over the server ether, and a core `near` connected to it over the client
 * ether, whose `fetch` creates a `Request` and passes it to `handle` with `side.who` as the sender's identity. Every
 * request is recorded as it was made, with its response once that is back. The host counts from 40961, and the timer
 * polls once a minute unless `pollInterval` sets another interval. `frame` is the `limits.frame` of both cores. */
const joined = (
  options: {
    longPollTimeout?: number;
    pollInterval?: number;
    responseTimeout?: number;
    token?: () => string | undefined | Promise<string | undefined>;
    actions?: Actions;
    allow?: (caller: Caller, action: string) => boolean;
    frame?: number;
  } = {},
) => {
  const answering = createHttpServerEther({ longPollTimeout: options.longPollTimeout });
  const limits = { frame: options.frame ?? 1048576 };
  const far = createCore({ ether: answering, extend: { random: () => 40960 }, limits });
  far.expose({ id: "sensor", description: "A temperature sensor", actions: { read: () => ({ celsius: 21 }), ...options.actions }, allow: options.allow ?? (() => true) });
  const kept: Kept[] = [];
  const side: { who: unknown } = { who: "alice" };
  const near = createCore({
    ether: createHttpClientEther({
      url: ADDRESS,
      token: options.token,
      pollInterval: options.pollInterval ?? 60_000,
      responseTimeout: options.responseTimeout,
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
    limits,
  });
  return { answering, far, near, kept, side };
};

await group("open, @describe and a call, and what the requests and their answers are", async () => {
  const { answering, far, near, kept } = joined();
  const sensor = await near.open(SENSOR);
  const described = await sensor.call("@describe", undefined, LIMIT);
  const reading = await sensor.call("read", undefined, LIMIT);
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
  const sensor = await giving.near.open(SENSOR);
  await sensor.call("read", undefined, LIMIT);
  await tick(5);
  const bearers = giving.kept.map((one) => one.headers.get("Authorization"));
  check(
    "a token that gives text is sent as Authorization: Bearer and the text, and is asked for at every request",
    bearers.length >= 3 && given === bearers.length && new Set(bearers).size === bearers.length && bearers.every((one) => /^Bearer t\d+$/.test(one ?? "")),
  );
  const none = joined({ token: () => undefined });
  const other = await none.near.open(SENSOR);
  await other.call("read", undefined, LIMIT);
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
  const sensor = await near.open({ ...SENSOR, link: ELSEWHERE });
  await sensor.call("read", undefined, LIMIT);
  check("open with a link asks that address in place of the url", kept.length >= 3 && kept.every((one) => one.url === ELSEWHERE));
  const asked = given;
  const direct = await near.open(SENSOR);
  await direct.call("read", undefined, LIMIT);
  const [there, here] = [ELSEWHERE, ADDRESS].map((url) => kept.filter((one) => one.url === url));
  check(
    "the token goes to the url alone: a request to a link carries no Authorization and does not ask for the token, and a request to the url carries it",
    asked === 0 && there.length >= 3 && there.every((one) => !one.headers.has("Authorization")) && here.length >= 3 && here.every((one) => /^Bearer t\d+$/.test(one.headers.get("Authorization") ?? "")),
  );
  near.close();
  far.close();
});

await group("a core that will not have this client", async () => {
  const seen: string[] = [];
  for (const status of [401, 403, 404, 415]) {
    let asked = 0;
    const near = createCore({
      ether: createHttpClientEther({
        url: ADDRESS,
        pollInterval: 5,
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
    "401, 403, 404 and 415 each: open rejects with denied, and that connection does not ask again over several periods of the clock",
    seen.join("; ") === "401: denied, asked 1; 403: denied, asked 1; 404: denied, asked 1; 415: denied, asked 1",
  );
});

/** A core that exposes "sensor" and a core connected to it, both with `packager` and `contentType`. Every request is
 * recorded with its `Content-Type` and its body as bytes, and with its response. */
const paired = <Type extends string>(contentType: Type, packager: Packager<HttpData<Type>>) => {
  const answering = createHttpServerEther({ contentType });
  const far = createCore({ ether: answering, packager, extend: { random: () => 40960 } });
  far.expose({ id: "sensor", description: "A temperature sensor", actions: { read: () => ({ celsius: 21 }) }, allow: () => true });
  const kept: { type: string | null; body: Uint8Array; status: number; responseType: string | null; responseBody: Uint8Array }[] = [];
  const ether = createHttpClientEther({
    url: ADDRESS,
    contentType,
    pollInterval: 60_000,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const body = new Uint8Array(await request.clone().arrayBuffer());
      const response = await answering.handle({ request, who: "alice" });
      kept.push({ type: request.headers.get("Content-Type"), body, status: response.status, responseType: response.headers.get("Content-Type"), responseBody: new Uint8Array(await response.clone().arrayBuffer()) });
      return response;
    },
  });
  const near = createCore({ ether, packager, extend: { random: counting() } });
  return { far, near, kept };
};

/** A packager of the application's own, whose frames are text: JSON text after a version. */
const versioned: Packager<string> = {
  pack: (frame, core) => `v1 ${json.pack(frame, core)}`,
  unpack: (data, core) => (typeof data === "string" && data.startsWith("v1 ") ? json.unpack(data.slice(3), core) : undefined),
};

await group("frames as bytes, with application/cbor", async () => {
  const bytes = paired("application/cbor", cbor);
  const sensor = await bytes.near.open({ id: "sensor", timeout: 1000 });
  const described = await sensor.call("@describe", undefined, LIMIT);
  const reading = await sensor.call("read", undefined, LIMIT);
  await tick(5);
  check(
    "with application/cbor and the cbor packager on both sides, open, @describe and a call return their values",
    sensor.id === "sensor" && described.description === "A temperature sensor" && reading.celsius === 21,
  );
  check(
    "every such request has Content-Type: application/cbor, and its body is a frame as CBOR bytes, not JSON text",
    bytes.kept.length >= 4 &&
      bytes.kept.every((one) => one.type === "application/cbor" && (cbor.unpack(one.body, bytes.near) as Frame | undefined)?.to === "sensor" && one.body[0] !== 0x7b),
  );
  check(
    "each response to it is 200 with Content-Type: application/cbor, and its body is a frame as CBOR bytes or empty: both occur",
    bytes.kept.every((one) => one.status === 200 && one.responseType === "application/cbor" && (one.responseBody.length === 0 || (cbor.unpack(one.responseBody, bytes.near) as Frame | undefined)?.from === "sensor")) &&
      bytes.kept.some((one) => one.responseBody.length === 0) &&
      bytes.kept.some((one) => one.responseBody.length > 0),
  );
  bytes.near.close();
  bytes.far.close();
});

await group("frames as text of another type", async () => {
  const text = new TextDecoder();
  const texts = paired("text/x-frames", versioned);
  const other = await texts.near.open({ id: "sensor", timeout: 1000 });
  const second = await other.call("read", undefined, LIMIT);
  await tick(5);
  check(
    "with a text/ type and a packager that returns strings, the ether carries strings: the call returns its value, and every body is that packager's text",
    second.celsius === 21 &&
      texts.kept.length >= 3 &&
      texts.kept.every((one) => one.type === "text/x-frames" && text.decode(one.body).startsWith("v1 {") && one.status === 200 && one.responseType === "text/x-frames") &&
      texts.kept.some((one) => text.decode(one.responseBody).startsWith("v1 {")),
  );
  texts.near.close();
  texts.far.close();
});

await group("a content type with a parameter, or in upper case", async () => {
  /** Returns whether each side passes its core a value of this kind, for a body of this content type. The type of
   * `kind` follows from `HttpData`, so a content type for which the type and the code differ does not compile, or gives
   * false. */
  const carries = async <Type extends string>(contentType: Type, kind: HttpData<Type> extends string ? "string" : "Uint8Array"): Promise<boolean> => {
    const kinds: string[] = [];
    const packager: Packager<HttpData<Type>> = { pack: () => "x" as HttpData<Type>, unpack: () => undefined };
    const extend: Extension = { "local.receive": ({ data }) => void kinds.push((data as string | Uint8Array).constructor.name.toLowerCase()) };
    const answering = createHttpServerEther({ contentType });
    const far = createCore({ ether: answering, packager, extend });
    far.expose({ id: "sensor", actions: {} });
    const near = createCore({ ether: createHttpClientEther({ url: ADDRESS, contentType, fetch: async () => new Response("x") }), packager, extend });
    near["ether.attach"]();
    await answering.handle({ request: new Request(ADDRESS, { method: "POST", headers: { "Content-Type": contentType }, body: "x" }) });
    near["ether.send"]({ data: "x", link: undefined });
    await until(() => kinds.length > 1);
    near.close();
    far.close();
    return kinds.join() === [kind, kind].join().toLowerCase();
  };
  check(
    "both sides carry strings for application/json and the text/ types, also in upper case, with a parameter or with a space, as the type HttpData states",
    (await carries("application/json", "string")) &&
      (await carries("application/json; charset=utf-8", "string")) &&
      (await carries("Application/JSON", "string")) &&
      (await carries(" application/json ;charset=utf-8", "string")) &&
      (await carries("Text/X-Frames; version=1", "string")),
  );
  check(
    "both sides carry bytes for any other content type, as the type HttpData states",
    (await carries("application/cbor", "Uint8Array")) && (await carries("Application/CBOR; of=text/plain", "Uint8Array")) && (await carries("application/json-seq", "Uint8Array")),
  );

  const { far, near, kept } = paired("application/json; charset=utf-8", json);
  const sensor = await near.open({ id: "sensor", timeout: 1000 });
  const reading = await sensor.call("read", undefined, { timeout: 1000 });
  check(
    "with application/json; charset=utf-8 and the json packager on both sides, a call returns its value, and requests and responses have that Content-Type",
    reading.celsius === 21 && kept.length >= 3 && kept.every((one) => one.type === "application/json; charset=utf-8" && one.status === 200 && one.responseType === one.type),
  );
  near.close();
  far.close();
});

await group("bodies that arrive in pieces", async () => {
  /** Calls `echo` with this payload while every request body and every response body arrives in pieces, and returns the
   * result. */
  const echo = async <Type extends string>(contentType: Type, packager: Packager<HttpData<Type>>, payload: unknown): Promise<unknown> => {
    const answering = createHttpServerEther({ contentType });
    const far = createCore({ ether: answering, packager });
    far.expose({ id: "sensor", actions: { echo: (value) => value }, allow: () => true });
    const headers = { "Content-Type": contentType };
    const ether = createHttpClientEther({
      url: ADDRESS,
      contentType,
      fetch: async (input, init) => {
        const body = inPieces(new Uint8Array(await new Request(input, init).arrayBuffer()));
        const response = await answering.handle({ request: new Request(ADDRESS, { method: "POST", headers, body, duplex: "half" } as RequestInit) });
        return new Response(inPieces(new Uint8Array(await response.arrayBuffer())), { headers });
      },
    });
    const near = createCore({ ether, packager });
    const sensor = await near.open({ id: "sensor", timeout: 1000 });
    const echoed = await sensor.call("echo", payload, { timeout: 1000 });
    near.close();
    far.close();
    return echoed;
  };
  const text = "21 \u00b0C, \u4e2d, \u{1f600}; ".repeat(20);
  check("text arrives whole on both sides, also when a piece ends inside a character", (await echo("application/json", json, text)) === text);
  // `cbor` ignores what follows a frame. This packager does not read such data.
  const exact: Packager<Uint8Array> = {
    pack: cbor.pack,
    unpack: (data, core) => {
      const frame = cbor.unpack(data, core);
      return frame !== undefined && cbor.pack(frame as never, core).length === data.length ? frame : undefined;
    },
  };
  const bytes = Uint8Array.from({ length: 300 }, (_, n) => n % 256);
  const echoed = await echo("application/cbor", exact, bytes);
  check("bytes arrive whole on both sides, and nothing after them", echoed instanceof Uint8Array && echoed.join() === bytes.join());
});

await group("a request body that is longer than a frame can be", async () => {
  /** A server side with this content type, whose core has a `limits.frame` of 4096, and a function that passes it a
   * request. */
  const limited = <Type extends string>(contentType: Type, packager: Packager<HttpData<Type>>) => {
    const answering = createHttpServerEther({ contentType });
    const far = createCore({ ether: answering, packager, extend: { random: () => 40960 }, limits: { frame: 4096 } });
    far.expose({ id: "sensor", actions: {}, allow: () => true });
    const post = (body: BodyInit, length?: number): Promise<Response> => {
      const headers = { "Content-Type": contentType, ...(length !== undefined && { "Content-Length": String(length) }) };
      return answering.handle({ request: new Request(ADDRESS, { method: "POST", headers, body, duplex: "half" } as RequestInit) });
    };
    return { far, post };
  };
  const text = limited("application/json", json);
  const bytes = limited("application/cbor", cbor);

  const [streamed, streamedBytes] = [spaces(1000, 1000), spaces(1000, 1000)];
  const statuses = [(await text.post(streamed.body)).status, (await bytes.post(streamedBytes.body)).status];
  check(
    "a request body with no Content-Length is read until it is longer than limits.frame, and gets 413: 5000 of its 1000000 bytes are read, and the rest is canceled",
    statuses.join() === "413,413" && [streamed, streamedBytes].every(({ counted }) => counted.read === 5000 && counted.canceled),
  );

  const [stated, statedBytes] = [spaces(1000, 1000), spaces(4097, 1)];
  const refused = [(await text.post(stated.body, 1000000)).status, (await bytes.post(statedBytes.body, 4097)).status];
  check("a request body whose Content-Length is too long for a frame gets 413, and none of it is read", refused.join() === "413,413" && stated.counted.read === 0 && statedBytes.counted.read === 0);

  const entering = (from: string, note = ""): string => JSON.stringify({ from, to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }], note });
  const longest = entering("a1").padEnd(4096);
  const [accepted, longer] = [await text.post(longest, 4096), await text.post(`${longest} `, 4097)];
  check(
    "a frame of exactly limits.frame characters gets 200 and its response, and one of one character more gets 413",
    accepted.status === 200 && read(await accepted.text())?.to === "a1" && longer.status === 413,
  );
  const wide = new TextEncoder().encode(entering("b2", "\u4e2d".repeat(4000)));
  const [whole, cut] = [await text.post(wide, wide.length), await text.post(inPieces(wide))];
  check(
    "text is measured in characters, as limits.frame measures it: 4000 characters of 3 bytes each get 200 and their response, also when they arrive in pieces",
    whole.status === 200 && read(await whole.text())?.to === "b2" && cut.status === 200 && read(await cut.text())?.to === "b2",
  );
  text.far.close();
  bytes.far.close();
});

await group("a response that is longer than a frame can be", async () => {
  const answering = createHttpServerEther();
  const far = createCore({ ether: answering, extend: { random: () => 40960 } });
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
  // The first response to the call is replaced by one that is too long, and so is the first one to the ended frame.
  // The others state a `Content-Length` that is too long, as a compressed response can: it is not the length of the
  // body that is read.
  const [long, last] = [spaces(1000, 1000), spaces(1000, 1000)];
  let calls = 0;
  let endings = 0;
  const near = createCore({
    ether: createHttpClientEther({
      url: ADDRESS,
      pollInterval: 20,
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const frame = read(await request.clone().text());
        const response = await answering.handle({ request, who: "alice" });
        if (frame?.queue?.some((entry) => entry.call === "double") && ++calls === 1) return new Response(long.body);
        if (frame?.error && ++endings === 1) return new Response(last.body);
        return new Response(await response.text(), { headers: { "Content-Encoding": "gzip", "Content-Length": "1000000" } });
      },
    }),
    extend: { random: counting() },
    limits: { frame: 4096 },
  });
  const sensor = await near.open({ id: "sensor", timeout: 1000 });
  const doubled = await sensor.call("double", 21, { timeout: 1000 });
  check(
    "a response that is too long is read until it is longer than limits.frame, and counts as a failed request: 5000 of its 1000000 bytes are read, the timer sends the call again, and its action runs once",
    long.counted.read === 5000 && long.counted.canceled && calls === 2 && doubled === 42 && ran === 1,
  );
  sensor.close();
  await until(() => endings > 1);
  await tick(60);
  check("a response to the ended frame that is too long counts as a failed request too: the timer sends the ended frame again", endings === 2);
  near.close();
  far.close();
});

await group("text with more bytes than limits.frame", async () => {
  const { far, near, kept } = joined({ frame: 4096, actions: { echo: (payload) => payload } });
  const sensor = await near.open(SENSOR);
  const text = "\u4e2d".repeat(3000);
  const echoed = await sensor.call("echo", text, { timeout: 1000 });
  check(
    "a frame that limits.frame allows arrives on both sides, whatever the number of its bytes: 3000 characters of 3 bytes each, with a limit of 4096",
    echoed === text && kept.every((one) => one.response === undefined || one.response.status === 200),
  );
  near.close();
  far.close();
});

await group("a server side that exposes nothing", async () => {
  /** How a visitor's `open` ends before the core exposes the name, and how its call ends after the core has closed. */
  const ends = async <Type extends string>(contentType: Type, packager: Packager<HttpData<Type>>): Promise<string> => {
    const answering = createHttpServerEther({ contentType });
    const far = createCore({ ether: answering, packager });
    const ether = createHttpClientEther({ url: ADDRESS, contentType, pollInterval: 20, fetch: async (input, init) => answering.handle({ request: new Request(input, init) }) });
    const near = createCore({ ether, packager });
    const early = await codeOf(near.open({ id: "sensor", timeout: 100 }));
    far.expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true });
    const sensor = await near.open({ id: "sensor", timeout: 1000 });
    far.close();
    const late = await codeOf(sensor.call("read", undefined, { timeout: 1000 }));
    near.close();
    return `${early}, ${late}`;
  };
  check("over JSON text, a visitor gets gone before the core's first expose, and after it has closed", (await ends("application/json", json)) === "gone, gone");
  check("over CBOR bytes, a visitor gets gone before the core's first expose, and after it has closed", (await ends("application/cbor", cbor)) === "gone, gone");
  check(
    "with a content type that does not name a packager, a visitor gets gone after the core has closed, and nothing before its first expose",
    (await ends("text/x-frames", versioned)) === "timeout, gone",
  );
});

await group("a content type that the server side does not read", async () => {
  const answering = createHttpServerEther();
  const far = createCore({ ether: answering, extend: { random: () => 40960 } });
  far.expose({ id: "sensor", actions: { read: () => ({ celsius: 21 }) }, allow: () => true });
  const responses: Response[] = [];
  const near = createCore({
    ether: createHttpClientEther({
      url: ADDRESS,
      contentType: "application/cbor",
      pollInterval: 5,
      fetch: async (input, init) => {
        const response = await answering.handle({ request: new Request(input, init) });
        responses.push(response);
        return response;
      },
    }),
    packager: cbor,
    extend: { random: counting() },
  });
  const code = await codeOf(near.open({ id: "sensor", timeout: 1000 }));
  await tick(30);
  check(
    "a client side that sends application/cbor to a server side that reads application/json: handle responds 415 with Accept: application/json, open rejects with denied, and no request follows",
    code === "denied" && responses.length === 1 && responses[0].status === 415 && responses[0].headers.get("Accept") === "application/json",
  );
  near.close();

  const entering = '{"from":"a1","to":"sensor","sync":0,"queue":[{"index":1,"call":"@enter"}]}';
  const post = (headers: Record<string, string>) => answering.handle({ request: new Request(ADDRESS, { method: "POST", headers, body: entering }) });
  const [unnamed, form, withParameters] = [await post({}), await post({ "Content-Type": "application/x-www-form-urlencoded" }), await post({ "Content-Type": "Application/JSON; charset=utf-8" })];
  check(
    "handle compares the media type alone: a POST with no Content-Type of its own, or with another one, gets 415, and application/json in any case and with parameters gets 200 and its frame",
    unnamed.status === 415 && form.status === 415 && withParameters.status === 200 && read(await withParameters.text())?.from === "sensor",
  );
  far.close();
});

await group("a request that fails", async () => {
  const answering = createHttpServerEther();
  const far = createCore({ ether: answering, extend: { random: () => 40960 } });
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
  const near = createCore({
    ether: createHttpClientEther({
      url: ADDRESS,
      pollInterval: 20,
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
  const sensor = await near.open(SENSOR);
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
    pollInterval: 20,
    actions: {
      whoami: (_payload, caller) => {
        whos.push(caller.who);
        return caller.who;
      },
    },
  });
  const sensor = await near.open(SENSOR);
  const first = await sensor.call("whoami", undefined, LIMIT);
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
  const sensor = await near.open(SENSOR);
  await tick(5);
  const before = kept.length;
  const later = watch(sensor.call("later", undefined, { timeout: 1000 }));
  await until(() => later.done);
  const [called, ...after] = kept.slice(before);
  const index = read(called?.body)?.queue?.[0]?.index;
  check(
    "with longPollTimeout left out, an action that ends later is replied to in the answer to its own call: one request carries the call, and its answer the reply",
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
    ...SENSOR,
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
    "the host calls the visitor back while a request is held: the call arrives at once, in the answer to that request, and the visitor's action runs well before longPollTimeout or the clock",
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
    pollInterval: 20,
    allow: (_caller, action) => {
      if (action === "boom") throw new Error("allow broke");
      return true;
    },
  });
  const sensor = await near.open(SENSOR);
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
  const sensor = await near.open(SENSOR);
  await sensor.call("read", undefined, LIMIT);
  await tick(5);
  const running = timers();
  near.close();
  far.close();
  await tick(5);
  check("after close on both sides nothing is left running: neither the clock nor a held request", running === idle + 2 && timers() === idle);
});

await group("a quiet connection", async () => {
  // The server side holds a request for 200 milliseconds, and the timer ticks every 10.
  const holding = joined({ longPollTimeout: 200, pollInterval: 10 });
  await holding.near.open(SENSOR);
  await tick(20);
  let before = holding.kept.length;
  await tick(1000);
  const held = holding.kept.length - before;
  check("with responseTimeout left out, a quiet connection makes about one request per longPollTimeout, not one per pollInterval: from 2 to 8 in a second", held >= 2 && held <= 8);
  holding.near.close();
  holding.far.close();

  const asking = joined({ longPollTimeout: 200, pollInterval: 10, responseTimeout: 0 });
  await asking.near.open(SENSOR);
  await tick(20);
  before = asking.kept.length;
  await tick(200);
  const every = asking.kept.length - before;
  check("responseTimeout reaches the ether: with responseTimeout at 0, the clock asks at every turn, 5 times or more in 200 milliseconds", every >= 5);
  asking.near.close();
  asking.far.close();
});

finish();
