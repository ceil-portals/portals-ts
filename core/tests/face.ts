// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The code that an application writes, end to end: cores connected by a local ether.
//
// Each core draws its numbers from its own counter, so every run sends the same frames.
//
//   FRAMES_OUT=frames.jsonl node tests/face.ts
//
// also appends every frame that a core sent to the file, one per line.

import { createCore, PortalError, type Caller, type Ether, type Core } from "../src/index.ts";
import { createLocalEther, type LocalEther } from "../../ether/src/index.ts";
import { check, codeOf, counting, finish, group, keep, tick, watch } from "./support/harness.ts";

const ethers: LocalEther[] = [];
let cores = 0;

/** The first end of a new medium. */
const medium = (): LocalEther => {
  const ether = createLocalEther();
  ethers.push(ether);
  return ether;
};

const coreOn = (ether: LocalEther): Core => createCore({ ether, extend: { random: counting(1000 * cores++) } });

/** Two cores connected by one link: `home` exposes, and `away` visits as "alice". */
const pair = () => {
  const ether = medium();
  return { ether, home: coreOn(ether), away: coreOn(ether.peer({ who: "alice" })) };
};

/** How a promise ended: "kept" if it resolved, or the code and the message it was rejected with. */
const ending = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => "kept",
    (thrown) => (thrown instanceof PortalError ? `${thrown.code}:${thrown.message}` : String(thrown)),
  );

/** What a piece of work throws: the name of the error, or "nothing". */
const thrownBy = (work: () => unknown): string => {
  try {
    work();
    return "nothing";
  } catch (thrown) {
    return thrown instanceof Error ? thrown.name : String(thrown);
  }
};

await group("expose, open, call, close", async () => {
  const { home, away } = pair();
  const saved: unknown[][] = [];
  home.expose({
    id: "sensor",
    actions: {
      read: () => ({ celsius: 21 }),
      rename: (name, caller) => void saved.push([name, caller.who, caller.connection]),
    },
    allow: () => true,
  });
  const sensor = await away.open("sensor");
  const { celsius } = await sensor.call("read");
  const renamed = await sensor.call("rename", "attic");
  check("open gives the host's side, and call gives what the action came to", sensor.id === "sensor" && celsius === 21);
  check(
    "what open gives has exactly three names of its own: call, close and id, and id is the id entered",
    Object.keys(sensor).sort().join() === "call,close,id" && sensor.id === "sensor",
  );
  check(
    "an action gets the payload and the caller: the connection's id, and who the ether vouches for",
    renamed === undefined && saved.length === 1 && saved[0][0] === "attic" && saved[0][1] === "alice" && /^[0-9a-f]{16}$/.test(String(saved[0][2])),
  );
  sensor.close();
  check("after close, a call rejects with gone", (await codeOf(sensor.call("read"))) === "gone");
});

await group("onOpen and onClose", async () => {
  const { home, away } = pair();
  const seen: string[] = [];
  home.expose({
    id: "shop",
    actions: { price: () => 5 },
    allow: () => true,
    onOpen: (caller) => void seen.push(`open ${caller.who}`),
    onClose: (caller, error) => void seen.push(`close ${caller.who} ${error.code}:${error.message}`),
  });
  const closed: string[] = [];
  const onClose = (error: PortalError) => void closed.push(`${error.code}:${error.message}`);

  const shop = await away.open({ id: "shop", onClose });
  await shop.call("price");
  check("onOpen runs on the exposed side when the visitor's connection has opened", seen.join() === "open alice");
  shop.close();
  await tick();
  check("when the visitor leaves, onClose runs on both sides, with the error of the ended frame", seen[1] === "close alice gone:left" && closed.join() === "gone:left");

  const again = await away.open({ id: "shop", onClose });
  await again.call("price");
  home.unexpose("shop");
  await tick();
  check(
    "unexpose: the visitors get the ended frame with gone, and onClose runs on both sides",
    seen.at(-1) === "close alice gone:closed" && closed.at(-1) === "gone:closed" && (await codeOf(again.call("price"))) === "gone",
  );
  check("a name that was taken back is entered no more", (await codeOf(away.open("shop"))) === "gone");

  home.expose({ id: "shop", actions: {}, allow: () => false, onClose: () => void seen.push("never") });
  const refused: string[] = [];
  const turned = await codeOf(away.open({ id: "shop", onClose: (error) => void refused.push(error.code) }));
  check(
    "a connection that never opened runs no onClose: a visitor that is turned away gets the rejection alone",
    turned === "denied" && refused.length === 0 && !seen.includes("never"),
  );
});

await group("allow", async () => {
  const { ether, home, away } = pair();
  const asked: string[] = [];
  const allowed = ["@enter", "@describe", "hello", "ghost"];
  let early: string | undefined;
  home.expose({
    id: "club",
    actions: { hello: () => "hi", secret: () => "never" },
    allow: (caller, action) => {
      asked.push(`${caller.who} ${action}`);
      if (action === "@enter") void codeOf(caller.call("hello")).then((code) => (early = code));
      return caller.who === "alice" && allowed.includes(action);
    },
  });
  const club = await away.open("club");
  check(
    "allow is asked about entering before there is a connection: the caller is there, and a call through it rejects with gone",
    asked.join() === "alice @enter" && early === "gone",
  );
  check("an action that is allowed runs", (await club.call("hello")) === "hi");
  check(
    "a call that is not allowed is replied with denied, whatever its name",
    (await codeOf(club.call("secret"))) === "denied" && (await codeOf(club.call("nothing"))) === "denied" && (await codeOf(club.call("@ping"))) === "denied",
  );
  check("a name that is allowed and is no action is unknown", (await codeOf(club.call("ghost"))) === "unknown");
  const described = await away.describe("club");
  check(
    "allow is asked for every call, @describe too",
    described.id === "club" && asked.includes("alice @describe") && asked.filter((one) => one === "alice hello").length === 1,
  );
  const bob = coreOn(ether.peer({ who: "bob" }));
  check("a visitor that is not let in: open rejects with denied", (await ending(bob.open("club"))) === "denied:not accepted" && asked.at(-1) === "bob @enter");
});

await group("what allow returns", async () => {
  /** How `open` ends when this function decides about a visitor, how a call of an accepted visitor ends when it decides
   * about the call, and how often the action ran. The function is the `allow` given to `expose`, or, if `replaces` is
   * true, it replaces the member `allow`, and `expose` gets none. */
  const ends = async (allow: () => unknown, replaces: boolean): Promise<string> => {
    const ether = medium();
    const decide = (id: string, action: string) => (id === "desk" && action === "@enter") || (allow() as boolean);
    const random = counting(1000 * cores++);
    const home = createCore({ ether, extend: replaces ? { random, allow: ({ id, action }) => decide(id, action) } : { random } });
    const away = coreOn(ether.peer());
    let ran = 0;
    for (const id of ["club", "desk"]) home.expose({ id, actions: { hello: () => ++ran }, allow: replaces ? undefined : (_caller, action) => decide(id, action) });
    const entering = await ending(away.open("club"));
    const call = await ending((await away.open("desk")).call("hello"));
    return `${entering}, ${call}, ${ran}`;
  };
  /** The functions with another result than one that returns false. */
  const others = async (replaces: boolean, ...functions: (() => unknown)[]): Promise<number> => {
    const results = await Promise.all([() => false, ...functions].map((one) => ends(one, replaces)));
    return results.filter((result) => result !== "denied:not accepted, denied:not allowed, 0").length;
  };
  check("only true allows: a promise, whatever it resolves to, denies a visitor that enters and a call, as false does", (await others(false, async () => true, async () => false)) === 0);
  check('only true allows: 1, "yes" and undefined deny a visitor that enters and a call, as false does', (await others(false, () => 1, () => "yes", () => undefined)) === 0);
  check("when allow returns true, a visitor enters and its call runs", (await ends(() => true, false)) === "kept, kept, 1");
  check(
    'only true allows, also from a member that replaces allow: a promise, 1, "yes" and {} deny a visitor that enters and a call, as false does',
    (await others(true, async () => true, async () => false, () => 1, () => "yes", () => ({}))) === 0,
  );
  check("when a member that replaces allow returns true, a visitor enters and its call runs", (await ends(() => true, true)) === "kept, kept, 1");

  const { home } = pair();
  const results = [() => true, () => false, () => undefined, () => 1, () => "yes", async () => true].map((allow, place) => {
    home.expose({ id: `name${place}`, actions: {}, allow: allow as () => boolean });
    return home.allow({ id: `name${place}`, caller: {} as Caller, action: "hello" });
  });
  check(
    "the member allow returns true only if the allow given to expose returned true, and false for any other value, so a member that wraps it reads the decision",
    results.join() === "true,false,false,false,false,false",
  );
});

await group("exposed with no allow", async () => {
  const { home, away } = pair();
  home.expose({ id: "vault", actions: { look: () => "gold" } });
  check("exposed with no allow: open rejects with denied, and the message is not accepted", (await ending(away.open("vault"))) === "denied:not accepted");
  check("exposed with no allow: describe rejects with denied", (await codeOf(away.describe("vault"))) === "denied");
  check("and after both, the host holds no connection", home.state().connections.size === 0);
});

await group("the caller", async () => {
  const { ether, home, away } = pair();
  const handed: [string, Caller][] = [];
  home.expose({
    id: "desk",
    actions: { write: (_payload, caller) => void handed.push(["write", caller]) },
    allow: (caller, action) => {
      handed.push([`allow ${action}`, caller]);
      return true;
    },
    onOpen: (caller) => void handed.push(["onOpen", caller]),
    onClose: (caller) => void handed.push(["onClose", caller]),
  });
  const desk = await away.open("desk");
  await desk.call("write");
  desk.close();
  await tick();
  const caller = handed.find(([where]) => where === "write")?.[1];
  const visitors = ether.sent.map((data) => JSON.parse(String(data))).filter((frame) => frame.to === "desk");
  check("an action's caller has exactly four names of its own: call, close, connection and who", Object.keys(caller ?? {}).sort().join() === "call,close,connection,who");
  check(
    "the caller's connection is 16 hex characters, and it is the from of the visitor's frames",
    /^[0-9a-f]{16}$/.test(String(caller?.connection)) && visitors.length > 0 && visitors.every((frame) => frame.from === caller?.connection),
  );
  check(
    "allow, onOpen, an action and onClose of one connection are handed the very same caller",
    handed.map(([where]) => where).join() === "allow @enter,onOpen,allow write,write,onClose" && handed.every(([, one]) => one === caller),
  );
});

await group("actions that throw", async () => {
  const { home, away } = pair();
  home.expose({
    id: "lab",
    actions: {
      boom: () => {
        throw new Error("it broke");
      },
      refuse: () => {
        throw new PortalError("denied", "not you");
      },
      later: async () => {
        throw new PortalError("timeout", "too slow");
      },
      odd: () => {
        throw "a string";
      },
      busy: () => {
        throw new PortalError("busy" as never, "later");
      },
      back: (payload) => {
        throw payload;
      },
      backLater: async (payload) => {
        throw payload;
      },
      object: () => {
        throw Object.assign(new Error(), { message: { text: "it broke" } });
      },
    },
    allow: () => true,
  });
  const lab = await away.open("lab");
  check("an action that throws replies failed, with the thrown message", (await ending(lab.call("boom"))) === "failed:it broke");
  check(
    "an action that throws a PortalError replies with its code and message, at once or later",
    (await ending(lab.call("refuse"))) === "denied:not you" && (await ending(lab.call("later"))) === "timeout:too slow",
  );
  check("anything else that is thrown replies failed, with it as text", (await ending(lab.call("odd"))) === "failed:a string");
  check("a PortalError with a code that is not one of the five replies failed, with its message", (await ending(lab.call("busy"))) === "failed:later");
  // `String` throws for this object, and JSON text can carry it.
  const unreadable = { toString: 1, valueOf: 1 };
  const without = [lab.call("back", unreadable, { timeout: 200 }), lab.call("backLater", unreadable, { timeout: 200 }), lab.call("object")];
  check(
    "something thrown that has no text replies failed without a message, immediately or later: an object that cannot be converted to a string, and an Error whose message is not one",
    (await Promise.all(without.map(ending))).join() === "failed:failed,failed:failed,failed:failed",
  );
  check("an action that is not exposed is unknown", (await ending(lab.call("nothing"))) === "unknown:no such action");
  const error: unknown = await lab.call("boom").catch((thrown: unknown) => thrown);
  check("call rejects with a PortalError: an Error with a code", error instanceof PortalError && error instanceof Error && error.name === "PortalError" && error.code === "failed");
});

await group("calling back", async () => {
  const { home, away } = pair();
  const steps: unknown[] = [];
  let connection: string | undefined;
  home.expose({
    id: "shop",
    actions: {
      checkout: async (cart: { items: number }, caller) => {
        connection = caller.connection;
        await caller.call("progress", "charging");
        return { order: 7001, items: cart.items };
      },
      ask: (name: string, caller) => caller.call(name),
      kick: (_payload, caller) => caller.close(),
    },
    allow: () => true,
  });
  const closed: string[] = [];
  const shop = await away.open({
    id: "shop",
    actions: { progress: (step, caller) => void steps.push([step, caller.connection]) },
    onClose: (error) => void closed.push(error.code),
  });
  const paid = await shop.call("checkout", { items: 2 });
  check(
    "an action calls the visitor back through caller.call, and the visitor's action sees the same caller.connection",
    paid.order === 7001 && paid.items === 2 && JSON.stringify(steps) === JSON.stringify([["charging", connection]]) && connection !== undefined,
  );
  const inherited = [await codeOf(shop.call("ask", "nothing")), await codeOf(shop.call("ask", "constructor")), await codeOf(shop.call("ask", "toString"))];
  check(
    "a call back to a name the visitor did not bring is unknown, also a name that a plain object would inherit, and the action passes the error on",
    inherited.join() === "unknown,unknown,unknown",
  );
  check(
    "a visitor replies to @describe with one {} for each action that it provided and no id, and to @enter with failed",
    JSON.stringify(await shop.call("ask", "@describe")) === '{"actions":{"progress":{}}}' && (await codeOf(shop.call("ask", "@enter"))) === "failed",
  );
  const typed = await away.open({ id: "shop", actions: { progress: () => {} }, description: "a cart", type: "cart" });
  check(
    "a visitor that provided a description and a type replies to @describe with them, and lists no actions",
    JSON.stringify(await typed.call("ask", "@describe")) === '{"description":"a cart","type":"cart","actions":{}}',
  );
  typed.close();
  const refused = await Promise.all([{ description: 7 }, { type: 7 }].map((extra) => away.open({ id: "shop", ...(extra as object) }).then(() => "opened", (error) => error.constructor.name)));
  check("open rejects with a TypeError when description or type is not a string", refused.join() === "TypeError,TypeError");
  const kicked = watch(shop.call("kick"));
  const behind = watch(shop.call("checkout", { items: 1 }));
  await tick();
  check(
    "caller.close() ends the connection from the host's side, and the visitor's calls that wait reject with gone",
    kicked.code === "gone" && behind.code === "gone" && closed.join() === "gone" && steps.length === 1,
  );
});

await group("actions that end out of order", async () => {
  const { home, away } = pair();
  home.expose({ id: "line", actions: { wait: (ms: number) => new Promise((done) => setTimeout(done, ms, ms)) }, allow: () => true });
  const line = await away.open("line");
  const order: number[] = [];
  const waited = [30, 5, 15].map(async (ms) => {
    const value: number = await line.call("wait", ms);
    order.push(value);
    return value;
  });
  const values = await Promise.all(waited);
  check("actions that end out of order: each call comes to its own value, in the order the actions ended", values.join() === "30,5,15" && order.join() === "5,15,30");
});

await group("timeouts, and calls that wait when the connection ends", async () => {
  const { home, away } = pair();
  home.expose({ id: "slow", actions: { hang: () => new Promise(() => {}), quick: () => 1 }, allow: () => true });
  const slow = await away.open("slow");
  check("a call that waits longer than its timeout rejects with timeout", (await ending(slow.call("hang", undefined, { timeout: 20 }))) === "timeout:no reply in time");
  check("and the connection goes on", (await slow.call("quick")) === 1);
  const hanging = [watch(slow.call("hang")), watch(slow.call("hang", undefined, { timeout: 60000 }))];
  await tick();
  home.unexpose("slow");
  await tick();
  check("calls that still wait when their connection ends reject with gone", hanging.every((call) => call.code === "gone"));

  const lone = medium(); // an end with no peer: nothing responds
  const turned = await ending(coreOn(lone).open({ id: "nowhere", timeout: 20 }));
  const last = JSON.parse(String(lone.sent.at(-1)));
  check(
    "an open that waits longer than its timeout rejects with timeout, and leaves with the ended frame",
    turned === "timeout:not accepted in time" && lone.sent.length === 2 && last.error.code === "gone",
  );
});

await group("more than one of everything", async () => {
  const ether = medium();
  const [aliceEnd, bobEnd] = [ether.peer({ who: "alice" }), ether.peer({ who: "bob" })];
  const [host, alice, bob] = [coreOn(ether), coreOn(aliceEnd), coreOn(bobEnd)];
  host.expose({
    id: "shop",
    description: "a small shop",
    actions: { what: () => "shop", greet: async (_payload, caller) => `hello ${await caller.call("name")}, known as ${caller.who}` },
    allow: () => true,
  });
  host.expose({ id: "chat", actions: { what: () => "chat" }, allow: () => true });
  const [shop, chat] = await Promise.all([alice.open("shop"), alice.open("chat")]);
  check("two names on one core answer for themselves", (await shop.call("what")) === "shop" && (await chat.call("what")) === "chat");
  check(
    "describe gives the id, the description, and one {} for each action name",
    JSON.stringify(await alice.describe("shop")) === '{"id":"shop","description":"a small shop","actions":{"what":{},"greet":{}}}' &&
      JSON.stringify(await alice.describe("chat")) === '{"id":"chat","actions":{"what":{}}}',
  );
  host.expose({ id: "lamp", description: "a lamp", type: "space", actions: { get: () => true }, allow: () => true });
  check(
    "what is exposed with a type: describe gives its type, and names no actions",
    JSON.stringify(await alice.describe("lamp")) === '{"id":"lamp","description":"a lamp","type":"space","actions":{}}',
  );

  const fromAlice = await alice.open({ id: "shop", actions: { name: () => "alice" } });
  const fromBob = await bob.open({ id: "shop", actions: { name: () => "bob" } });
  const answers = await Promise.all([fromAlice.call("greet"), fromBob.call("greet"), fromAlice.call("greet")]);
  check(
    "two visitors of one name, each on a link of its own, get their own answers",
    answers.join("; ") === "hello alice, known as alice; hello bob, known as bob; hello alice, known as alice",
  );
  fromAlice.close();
  check("when one leaves, the other goes on", (await fromBob.call("greet")) === "hello bob, known as bob");

  alice.expose({ id: "desk", actions: { whose: () => "alice's" }, allow: () => true });
  bob.expose({ id: "desk", actions: { whose: () => "bob's" }, allow: () => true });
  const first = await host.open("desk");
  const second = await host.open({ id: "desk", link: bobEnd });
  check(
    "a core exposes and visits at once, and link says which link of the ether to enter over",
    (await first.call("whose")) === "alice's" && (await second.call("whose")) === "bob's" && (await shop.call("what")) === "shop",
  );

  const odd = ["__proto__", "constructor", "toString"];
  for (const id of odd) host.expose({ id, actions: { who: () => id }, allow: () => true });
  const named = await Promise.all(odd.map(async (id) => (await alice.open(id)).call("who")));
  check("an id may be one that a plain object would inherit: it is exposed and entered like any other", named.join() === odd.join());
});

await group("payloads", async () => {
  const { home, away } = pair();
  home.expose({
    id: "echo",
    actions: {
      echo: (payload) => payload,
      kind: (payload) => (payload === null ? "null" : payload === undefined ? "none" : typeof payload),
      big: () => 10n,
    },
    allow: () => true,
  });
  const echo = await away.open("echo");
  const cart = { items: [1] };
  const sent = echo.call("echo", cart);
  cart.items.push(2);
  check("a payload that is changed after call arrives as it was", JSON.stringify(await sent) === '{"items":[1]}');
  check(
    "null and no payload are told apart, in a call and in a reply",
    (await echo.call("kind", null)) === "null" && (await echo.call("kind")) === "none" && (await echo.call("echo", null)) === null && (await echo.call("echo")) === undefined,
  );
  const loop: { self?: unknown } = {};
  loop.self = loop;
  const refused = [await codeOf(echo.call("echo", 10n)), await codeOf(echo.call("echo", () => 1)), await codeOf(echo.call("echo", loop))];
  check(
    "a payload that cannot be packed: call rejects with a TypeError, and the connection is as it was",
    refused.join() === "TypeError,TypeError,TypeError" && (await echo.call("echo", "still here")) === "still here",
  );
  check("a value that cannot be packed is replied as failed", (await ending(echo.call("big"))) === "failed:the value cannot be packed");
});

await group("wrong arguments", async () => {
  const { ether, home, away } = pair();
  const actions = { hello: () => "hi" };
  check(
    "expose throws at once for an id that is not 1 to 36 visible ASCII characters",
    ["", "x".repeat(37), "a b", "sensör", 7, undefined].every((id) => thrownBy(() => home.expose({ id: id as string, actions })) === "TypeError"),
  );
  check(
    "expose throws for actions that are not functions by name, for a name that starts with @, and for a description that is not text",
    [undefined, 5, [() => 1], { hello: "hi" }, { "@hello": () => "hi" }].every((wrong) => thrownBy(() => home.expose({ id: "wrong", actions: wrong as never })) === "TypeError") &&
      thrownBy(() => home.expose({ id: "wrong", actions, description: 5 as never })) === "TypeError",
  );
  const unnamed = { "": () => "hi" };
  check(
    "expose throws a TypeError for an action with an empty name, as for a name that starts with @, and exposes nothing",
    [unnamed, { "@hello": () => "hi" }].every((wrong) => thrownBy(() => home.expose({ id: "wrong", actions: wrong })) === "TypeError") && home.state().exposed.size === 0,
  );
  for (const name of ["allow", "onOpen", "onClose"]) {
    let thrown: unknown;
    try {
      home.expose({ id: "wrong", actions, [name]: "yes" } as never);
    } catch (error) {
      thrown = error;
    }
    check(
      `expose throws for an ${name} that is no function: a TypeError, "${name} must be a function", and nothing is exposed under its id`,
      thrown instanceof TypeError && thrown.message === `${name} must be a function` && !home.state().exposed.has("wrong"),
    );
  }
  home.expose({ id: "right", actions, allow: () => true });
  check(
    "exposing an id that is exposed already throws",
    thrownBy(() => home.expose({ id: "right", actions })) === "Error" && thrownBy(() => home.expose({ id: "x".repeat(36), actions })) === "nothing",
  );
  const wrong = ["", "a b", "sensör", 7, undefined].map((id) => away.open(id as string));
  wrong.push(away.open({ id: "x".repeat(37) }), away.open({ id: "right", actions: { hello: "hi" } as never }));
  check(
    "open rejects for an id that is not 1 to 36 visible ASCII characters, and for actions that are not functions",
    (await Promise.all(wrong.map(codeOf))).every((code) => code === "TypeError"),
  );
  const provided = [unnamed, { "@hello": () => "hi" }].map((actions) => away.open({ id: "right", actions }));
  check(
    "open rejects with a TypeError for an action with an empty name, as for a name that starts with @, and begins no connection",
    (await Promise.all(provided.map(codeOf))).join() === "TypeError,TypeError" && away.state().connections.size === 0,
  );
  check(
    'open rejects for an onClose that is no function: a TypeError, "onClose must be a function", and no connection is begun',
    (await ending(away.open({ id: "right", onClose: "yes" as never }))) === "TypeError: onClose must be a function" && away.state().connections.size === 0,
  );
  const timeouts: unknown[] = ["50", -1, NaN, Infinity, 2147483648];
  const opens = await Promise.all(timeouts.map((timeout) => ending(away.open({ id: "right", timeout: timeout as number }))));
  check(
    'open rejects for a timeout of "50", -1, NaN, Infinity or 2147483648: a TypeError, "timeout must be a number of milliseconds from 0 to 2147483647"',
    opens.every((text) => text === "TypeError: timeout must be a number of milliseconds from 0 to 2147483647"),
  );
  const taken = [0, 2147483647].map((timeout) => away.open({ id: "right", timeout }));
  check("open takes the timeouts 0 and 2147483647", (await Promise.all(taken.map(codeOf))).every((code) => code === undefined));
  for (const side of await Promise.all(taken)) side.close();
  const right = await away.open("right");
  check(
    "call rejects for an action name that is not text",
    (await codeOf(right.call(7 as never))) === "TypeError" && (await codeOf(right.call(""))) === "TypeError" && (await right.call("hello")) === "hi",
  );
  await tick();
  const record = [...away.state().connections.values()].find((one) => one.caller.call === right.call);
  const [sent, next] = [ether.sent.length, record?.next];
  const calls = await Promise.all(timeouts.map((timeout) => ending(right.call("hello", undefined, { timeout: timeout as number }))));
  await tick();
  check(
    'call rejects for a timeout of "50", -1, NaN, Infinity or 2147483648 with the same TypeError, and says no entry: nothing is sent, and the record keeps its next index',
    calls.every((text) => text === "TypeError: timeout must be a number of milliseconds from 0 to 2147483647") && ether.sent.length === sent && record !== undefined && record.next === next,
  );
  const answers = await Promise.all([0, 2147483647].map((timeout) => codeOf(right.call("hello", undefined, { timeout }))));
  check("call takes the timeouts 0 and 2147483647", answers.every((code) => code === undefined));
});

await group("core.close()", async () => {
  const { home, away } = pair();
  const seen: string[] = [];
  home.expose({ id: "here", actions: { hang: () => new Promise(() => {}) }, onClose: (_caller, error) => void seen.push(`here ${error.code}`), allow: () => true });
  away.expose({ id: "there", actions: { hello: () => "hi" }, onClose: (_caller, error) => void seen.push(`there ${error.code}`), allow: () => true });
  const here = await away.open({ id: "here", onClose: (error) => void seen.push(`visit to here ${error.code}`) });
  const there = await home.open({ id: "there", onClose: (error) => void seen.push(`visit to there ${error.code}`) });
  await there.call("hello");
  const hanging = watch(here.call("hang"));
  await tick();
  home.close();
  await tick();
  check(
    "core.close() takes back everything that is exposed and leaves every visit: onClose runs on both sides of each, and what waited rejects with gone",
    seen.sort().join() === "here gone,there gone,visit to here gone,visit to there gone" && hanging.code === "gone",
  );
  check("and it detaches the ether: nothing reaches the core any more", (await codeOf(away.open({ id: "here", timeout: 20 }))) === "timeout");

  const { home: host, away: visitor } = pair();
  host.expose({ id: "here", actions: {}, allow: () => true });
  await visitor.open({ id: "here", onClose: () => visitor.expose({ id: "late", actions: {} }) });
  visitor.close();
  const { exposed, connections, attached } = visitor.state();
  check("core.close() also removes a name that the onClose of a visit exposes while it runs", exposed.size === 0 && connections.size === 0 && attached === false);
});

await group("the program's own code throws", async () => {
  const sent: string[] = [];
  const core = createCore({ ether: { attach: () => {}, send: ({ data }) => void sent.push(keep(data)) }, extend: { random: () => 49999 } });
  let bumps = 0;
  core.expose({
    id: "sensor",
    actions: { bump: () => ++bumps },
    allow: () => true,
    onOpen: () => {
      throw new Error("onOpen broke");
    },
  });
  core["local.receive"]({ data: JSON.stringify({ from: "visitor", to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }] }) });
  await tick();
  const call = JSON.stringify({ from: "visitor", to: "sensor", sync: 50000, queue: [{ index: 2, call: "bump" }] });
  const thrown = thrownBy(() => core["local.receive"]({ data: call }));
  await tick();
  check("when onOpen throws, the error goes up to whoever handed the frame to the core", thrown === "Error" && bumps === 0);
  core["local.receive"]({ data: call });
  await tick();
  check(
    "and the state was written before it ran: the connection has opened, and the same frame once more is taken",
    bumps === 1 && JSON.parse(String(sent.at(-1))).queue[0].reply === 2,
  );
});

await group("an onClose that throws, in unexpose and close", async () => {
  const ether = medium();
  const end = ether.peer();
  let detached = 0;
  const home = createCore({
    ether,
    extend: (base) => ({
      random: counting(1000 * cores++),
      "ether.detach": (payload, core) => {
        detached++;
        base["ether.detach"](payload, core);
      },
    }),
  });
  const actions = { read: () => 21 };
  const thrown: unknown[] = []; // what each `onClose` of `home` threw, in order
  const failing = (): void => {
    thrown.push(thrown.length === 0 ? undefined : new Error(`onClose broke ${thrown.length}`));
    throw thrown.at(-1);
  };
  const told: string[] = []; // the name and the code, for each connection that ended on the other side
  const enter = async (id: string): Promise<void> => {
    const side = await coreOn(ether.peer()).open({ id, onClose: ({ code }) => void told.push(`${id} ${code}`) });
    await side.call("read");
  };
  /** What this throws, as the only item, or an empty list if it throws nothing. */
  const caught = async (run: () => void): Promise<unknown[]> => {
    try {
      run();
      return [];
    } catch (error) {
      return [error];
    } finally {
      await tick();
    }
  };

  for (const id of ["sensor", "lamp"]) home.expose({ id, actions, allow: () => true, onClose: failing });
  for (const id of ["sensor", "sensor", "lamp", "lamp"]) await enter(id);
  const { exposed, connections } = home.state();
  const first = await caught(() => home.unexpose("sensor"));
  check(
    "unexpose, when each onClose throws: every visitor's connection has ended, and every visitor is notified. Then the first error is thrown, also when it is undefined",
    told.join() === "sensor gone,sensor gone" && [...exposed.keys()].join() === "lamp" && connections.size === 2 && thrown.length === 2 && first.length === 1 && first[0] === undefined,
  );

  coreOn(end).expose({ id: "desk", actions, allow: () => true, onClose: (_caller, { code }) => void told.push(`desk ${code}`) });
  for (const late of ["late", "later"]) {
    const onClose = (): void => {
      home.expose({ id: late, actions, onClose: failing });
      failing();
    };
    await (await home.open({ id: "desk", link: end, onClose })).call("read");
  }
  const next = await caught(() => home.close());
  check(
    "close, when each onClose throws: nothing is exposed, every connection has ended, everybody is notified, and the ether is detached. Then the first error is thrown",
    told.slice(2).sort().join() === "desk gone,desk gone,lamp gone,lamp gone" && exposed.size + connections.size === 0 && home.state().attached === false && detached === 1 && thrown.length === 6 && next.length === 1 && next[0] === thrown[2],
  );
  check("a close that ends no connection throws nothing", (await caught(() => home.close())).length === 0);
});

await group("an ether that delivers at once", async () => {
  // Two ends that deliver a frame inside `send`, so a frame arrives while the sender's member is still running.
  const ends: { [name: string]: Core["local.receive"] | undefined } = {};
  const direct = (mine: string, theirs: string): Ether<string> => ({
    attach: (_, core) => void (ends[mine] = core["local.receive"]),
    send: ({ data }) => ends[theirs]?.({ data: keep(data) }),
  });
  const home = createCore({ ether: direct("home", "away"), extend: { random: counting() } });
  const away = createCore({ ether: direct("away", "home"), extend: { random: counting(1000) } });
  const seen: string[] = [];
  home.expose({
    id: "shop",
    actions: {
      greet: async (_payload, caller) => `hello ${await caller.call("name")}`,
      kick: (_payload, caller) => caller.close(),
      hang: () => new Promise(() => {}),
    },
    allow: () => true,
    onOpen: () => void seen.push("open"),
    onClose: (_caller, error) => void seen.push(`close ${error.code}:${error.message}`),
  });
  const closed: string[] = [];
  const visit = { id: "shop", actions: { name: () => "alice" }, onClose: (error: PortalError) => void closed.push(`${error.code}:${error.message}`) };

  const shop = await away.open(visit);
  const greeted = await Promise.all([shop.call("greet"), shop.call("greet")]);
  const kicked = watch(shop.call("kick"));
  await tick();
  check(
    "over an ether that delivers inside ether.send: entering, calls with a call back, and a host that ends the connection",
    greeted.join() === "hello alice,hello alice" && kicked.code === "gone" && seen.join() === "open,close gone:left" && closed.join() === "gone:left",
  );

  const again = await away.open(visit);
  await again.call("greet");
  const hanging = watch(again.call("hang"));
  await tick();
  home.unexpose("shop");
  await tick();
  const left = await away.open(visit).catch((error: PortalError) => error.code);
  check(
    "over the same ether: a name that is taken back, and a visitor that leaves",
    hanging.code === "gone" && seen.at(-1) === "close gone:closed" && closed.at(-1) === "gone:closed" && left === "gone",
  );

  // The next frames of two visitors, which would open their connections, arrive while `unexpose` sends the first ended
  // frame.
  const called: string[] = [];
  const during: (() => void)[] = []; // what the ether does in its next `send`
  const send = ({ data }: { data: string }): void => {
    keep(data);
    during.shift()?.();
  };
  const core = createCore({ ether: { attach: () => {}, send }, extend: { random: () => 49999 } });
  core.expose({ id: "sensor", actions: {}, allow: () => true, onOpen: () => void called.push("onOpen"), onClose: () => void called.push("onClose") });
  const arrive = (sync: number, ...queue: object[]): void => ["alice", "bob"].forEach((from) => core["local.receive"]({ data: JSON.stringify({ from, to: "sensor", sync, queue }) }));
  arrive(0, { index: 1, call: "@enter" });
  await tick();
  during.push(() => arrive(50000));
  core.unexpose("sensor");
  check(
    "a frame that arrives while unexpose ends its connection, or another visitor's, does not open the connection: neither onOpen nor onClose is called",
    during.length === 0 && called.length === 0 && core.state().connections.size === 0,
  );

  // The onClose of alice exposes the name again, and carol enters it while `unexpose` sends the ended frame to bob.
  const host = createCore({ ether: { attach: () => {}, send }, extend: { random: () => 49999 } });
  const pass = (from: string, sync: number, ...queue: object[]): void => host["local.receive"]({ data: JSON.stringify({ from, to: "sensor", sync, queue }) });
  const sensor = { id: "sensor", actions: {}, allow: () => true };
  host.expose({ ...sensor, onClose: ({ connection }) => void (connection === "alice" && host.expose(sensor)) });
  for (const from of ["alice", "bob"]) {
    pass(from, 0, { index: 1, call: "@enter" });
    pass(from, 50000);
  }
  await tick();
  during.push(() => {}, () => pass("carol", 0, { index: 1, call: "@enter" }));
  host.unexpose("sensor");
  check(
    "unexpose ends the connections of the visitors that the name had: a visitor that enters it after an onClose has exposed it again keeps its connection",
    during.length === 0 && [...host.state().connections.values()].map(({ otherId }) => otherId).join() === "carol",
  );
});

await group("frames", async () => {
  const { ether, home, away } = pair();
  home.expose({ id: "sensor", actions: { read: () => 21 }, allow: () => true });
  const sensor = await away.open("sensor");
  await tick();
  const before = ether.sent.length;
  await sensor.call("read");
  await sensor.call("read");
  await Promise.all([sensor.call("read"), sensor.call("read"), sensor.call("read")]);
  await tick();
  const entries = ether.sent.slice(before).map((data) => JSON.parse(String(data)).queue.length);
  check(
    "a call and its reply are one frame each way, calls made in one turn share a frame, and the next call confirms the last reply",
    entries.join() === "1,1,1,1,3,3,0",
  );
});

await group("the ether is attached when the core is first used", async () => {
  /** A core over a hand-made ether that counts how often it is attached and detached. Its frames reach nobody. */
  const counted = () => {
    const counts = { attached: 0, detached: 0 };
    const ether: Ether<string> = {
      attach: () => void counts.attached++,
      send: ({ data }) => void keep(data),
      detach: () => void counts.detached++,
    };
    return { counts, core: createCore({ ether, extend: { random: counting() } }) };
  };

  const home = counted();
  check("a core that was only made has not attached its ether", home.counts.attached === 0);
  home.core.expose({ id: "sensor", actions: {} });
  const exposed = home.counts.attached;
  home.core.expose({ id: "lamp", actions: {} });
  check("the first expose attaches the ether once, and a second expose does not attach it again", exposed === 1 && home.counts.attached === 1);

  const away = counted();
  void away.core.open("sensor");
  const opened = away.counts.attached;
  void away.core.open("sensor");
  check("on another core, the first open attaches the ether once, and a second open does not attach it again", opened === 1 && away.counts.attached === 1);

  const wrong = counted();
  const wrongs = [{ id: "", actions: {} }, { id: "lamp", actions: {}, description: 5 }, { id: "lamp", actions: { hello: "hi" } }];
  check(
    "an expose whose arguments are wrong throws, and attaches nothing",
    wrongs.every((one) => thrownBy(() => wrong.core.expose(one as never)) === "TypeError") && wrong.counts.attached === 0,
  );

  home.core.close();
  const detached = home.counts.detached;
  home.core.expose({ id: "sensor", actions: {} });
  check("close() detaches the ether once, and an expose after it attaches the ether again", detached === 1 && home.counts.detached === 1 && home.counts.attached === 2);
});

for (const ether of ethers) ether.sent.forEach(keep);
finish();
