// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The code that an application writes, end to end: portals connected by a local ether.
//
// Each portal draws its numbers from its own counter, so every run sends the same frames.
//
//   FRAMES_OUT=frames.jsonl node tests/face.ts
//
// also appends every frame that a portal sent to the file, one per line.

import { createPortal, PortalError, type Caller, type Ether, type Portal } from "../src/index.ts";
import { createLocalEther, type LocalEther } from "../../ether/src/index.ts";
import { check, codeOf, counting, finish, group, keep, tick, watch } from "./support/harness.ts";

const ethers: LocalEther[] = [];
let portals = 0;

/** The first end of a new medium. */
const medium = (): LocalEther => {
  const ether = createLocalEther();
  ethers.push(ether);
  return ether;
};

const portalOn = (ether: LocalEther): Portal => createPortal({ ether, extend: { random: counting(1000 * portals++) } });

/** Two portals connected by one link: `home` exposes, and `away` visits as "alice". */
const pair = () => {
  const ether = medium();
  return { ether, home: portalOn(ether), away: portalOn(ether.peer({ who: "alice" })) };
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
  const bob = portalOn(ether.peer({ who: "bob" }));
  check("a visitor that is not let in: open rejects with denied", (await ending(bob.open("club"))) === "denied:not accepted" && asked.at(-1) === "bob @enter");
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
  check("an action that is not exposed is unknown", (await ending(lab.call("nothing"))) === 'unknown:no action "nothing"');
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
    "a visitor replies to @describe with unknown, and to @enter with failed",
    (await codeOf(shop.call("ask", "@describe"))) === "unknown" && (await codeOf(shop.call("ask", "@enter"))) === "failed",
  );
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
  const turned = await ending(portalOn(lone).open({ id: "nowhere", timeout: 20 }));
  const last = JSON.parse(String(lone.sent.at(-1)));
  check(
    "an open that waits longer than its timeout rejects with timeout, and leaves with the ended frame",
    turned === "timeout:not accepted in time" && lone.sent.length === 2 && last.error.code === "gone",
  );
});

await group("more than one of everything", async () => {
  const ether = medium();
  const [aliceEnd, bobEnd] = [ether.peer({ who: "alice" }), ether.peer({ who: "bob" })];
  const [host, alice, bob] = [portalOn(ether), portalOn(aliceEnd), portalOn(bobEnd)];
  host.expose({
    id: "shop",
    description: "a small shop",
    actions: { what: () => "shop", greet: async (_payload, caller) => `hello ${await caller.call("name")}, known as ${caller.who}` },
    allow: () => true,
  });
  host.expose({ id: "chat", actions: { what: () => "chat" }, allow: () => true });
  const [shop, chat] = await Promise.all([alice.open("shop"), alice.open("chat")]);
  check("two names on one portal answer for themselves", (await shop.call("what")) === "shop" && (await chat.call("what")) === "chat");
  check(
    "describe gives the id, the description, and one {} for each action name",
    JSON.stringify(await alice.describe("shop")) === '{"id":"shop","description":"a small shop","actions":{"what":{},"greet":{}}}' &&
      JSON.stringify(await alice.describe("chat")) === '{"id":"chat","actions":{"what":{}}}',
  );
  host.expose({ id: "lamp", description: "a lamp", type: "env", actions: { get: () => true }, allow: () => true });
  check(
    "what is exposed with a type: describe gives its type, and names no actions",
    JSON.stringify(await alice.describe("lamp")) === '{"id":"lamp","description":"a lamp","type":"env","actions":{}}',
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
    "a portal exposes and visits at once, and link says which link of the ether to enter over",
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

await group("portal.close()", async () => {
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
    "portal.close() takes back everything that is exposed and leaves every visit: onClose runs on both sides of each, and what waited rejects with gone",
    seen.sort().join() === "here gone,there gone,visit to here gone,visit to there gone" && hanging.code === "gone",
  );
  check("and it detaches the ether: nothing reaches the portal any more", (await codeOf(away.open({ id: "here", timeout: 20 }))) === "timeout");
});

await group("the program's own code throws", async () => {
  const sent: string[] = [];
  const portal = createPortal({ ether: { etherAttach: () => {}, etherSend: ({ data }) => void sent.push(keep(data)) }, extend: { random: () => 49999 } });
  let bumps = 0;
  portal.expose({
    id: "sensor",
    actions: { bump: () => ++bumps },
    allow: () => true,
    onOpen: () => {
      throw new Error("onOpen broke");
    },
  });
  portal.receive({ data: JSON.stringify({ from: "visitor", to: "sensor", sync: 0, queue: [{ index: 1, call: "@enter" }] }) });
  await tick();
  const call = JSON.stringify({ from: "visitor", to: "sensor", sync: 50000, queue: [{ index: 2, call: "bump" }] });
  const thrown = thrownBy(() => portal.receive({ data: call }));
  await tick();
  check("when onOpen throws, the error goes up to whoever handed the frame to the portal", thrown === "Error" && bumps === 0);
  portal.receive({ data: call });
  await tick();
  check(
    "and the state was written before it ran: the connection has opened, and the same frame once more is taken",
    bumps === 1 && JSON.parse(String(sent.at(-1))).queue[0].reply === 2,
  );
});

await group("an ether that delivers at once", async () => {
  // Two ends that deliver a frame inside `etherSend`, so a frame arrives while the sender's member is still running.
  const ends: { [name: string]: Portal["receive"] | undefined } = {};
  const direct = (mine: string, theirs: string): Ether<string> => ({
    etherAttach: (_, portal) => void (ends[mine] = portal.receive),
    etherSend: ({ data }) => ends[theirs]?.({ data: keep(data) }),
  });
  const home = createPortal({ ether: direct("home", "away"), extend: { random: counting() } });
  const away = createPortal({ ether: direct("away", "home"), extend: { random: counting(1000) } });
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
    "over an ether that delivers inside etherSend: entering, calls with a call back, and a host that ends the connection",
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

await group("the ether is attached when the portal is first used", async () => {
  /** A portal over a hand-made ether that counts how often it is attached and detached. Its frames reach nobody. */
  const counted = () => {
    const counts = { attached: 0, detached: 0 };
    const ether: Ether<string> = {
      etherAttach: () => void counts.attached++,
      etherSend: ({ data }) => void keep(data),
      etherDetach: () => void counts.detached++,
    };
    return { counts, portal: createPortal({ ether, extend: { random: counting() } }) };
  };

  const home = counted();
  check("a portal that was only made has not attached its ether", home.counts.attached === 0);
  home.portal.expose({ id: "sensor", actions: {} });
  const exposed = home.counts.attached;
  home.portal.expose({ id: "lamp", actions: {} });
  check("the first expose attaches the ether once, and a second expose does not attach it again", exposed === 1 && home.counts.attached === 1);

  const away = counted();
  void away.portal.open("sensor");
  const opened = away.counts.attached;
  void away.portal.open("sensor");
  check("on another portal, the first open attaches the ether once, and a second open does not attach it again", opened === 1 && away.counts.attached === 1);

  const wrong = counted();
  const wrongs = [{ id: "", actions: {} }, { id: "lamp", actions: {}, description: 5 }, { id: "lamp", actions: { hello: "hi" } }];
  check(
    "an expose whose arguments are wrong throws, and attaches nothing",
    wrongs.every((one) => thrownBy(() => wrong.portal.expose(one as never)) === "TypeError") && wrong.counts.attached === 0,
  );

  home.portal.close();
  const detached = home.counts.detached;
  home.portal.expose({ id: "sensor", actions: {} });
  check("close() detaches the ether once, and an expose after it attaches the ether again", detached === 1 && home.counts.detached === 1 && home.counts.attached === 2);
});

for (const ether of ethers) ether.sent.forEach(keep);
finish();
