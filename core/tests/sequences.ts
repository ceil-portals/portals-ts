// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// Sequences of 2 to 8 frames into one core, with `expose`, `unexpose`, `open`, `close` and calls between them. The test
// is the other side of every connection. Most of its frames are ones that the other side could send in the core's
// present state. The rest are such frames mutated, and frames that have arrived before. Several of the actions change
// the core while a frame is processed: they close the connection, unexpose a name, enter one, or close the core.
// Everything is drawn from a seed, so every run is the same.
//
// CHECKS lists what must hold in every sequence. A check that fails prints the first sequence in which it does not
// hold.
//
//   node tests/sequences.ts
//   FUZZ_TIMES=100 node tests/sequences.ts
//   FRAMES_OUT=frames.jsonl node tests/sequences.ts
//
// FUZZ_TIMES multiplies the number of sequences. With FRAMES_OUT, every frame that a core sent is appended to the file,
// one per line, as JSON text.

import { createCore, type Actions, type Caller, type Connection, type Core, type Entry, type Frame, type Side } from "../src/index.ts";
import { finish, group } from "./support/harness.ts";
import { bytesIn, checkReached, checkTally, fail, formats, keepFrame, kinds, mutate, same, seeded, shown, tallyOf, times, turn, type Draw, type Format } from "./support/mutate.ts";

declare const process: { on(event: "uncaughtException", listener: () => void): void };

const SEQUENCES = 3000 * times;

const CHECKS = {
  throws: tallyOf(`${SEQUENCES} sequences: nothing is thrown out of the core`),
  callbacks: tallyOf(`${SEQUENCES} sequences: onOpen is called once for a connection, and onClose once for one that opened, and never for another`),
  entries: tallyOf(`${SEQUENCES} sequences: each entry of the other side is accepted once, in order, and only while the connection is open`),
  frames: tallyOf(`${SEQUENCES} sequences: a frame is sent only for a connection that the core has, or in response to a frame`),
  visitor: tallyOf(`${SEQUENCES} sequences: at the end, a new visitor can enter and gets the reply to a call`),
  close: tallyOf(`${SEQUENCES} sequences: after close, the core has no name and no connection left, and every call and every open has settled`),
};

/** How often the sequences reached each outcome that they must reach. */
const reached: { [outcome: string]: number } = {
  "a visitor's connection opens": 0, "a visit opens": 0, "a call is accepted": 0, "a reply is accepted": 0, "a connection closes with gone": 0, "a connection closes with failed": 0,
};

/** The steps of the present sequence. An uncaught error is counted by the harness, and this adds where it came from. */
let steps: string[] = [];
process.on("uncaughtException", () => console.log(`        in the sequence: ${steps.join("; ")}`));

const NAMES = ["sensor", "shop"];
const VISITORS = ["alice", "bob", "carol"]; // "carol" is denied

const play = async (format: Format, draw: Draw): Promise<void> => {
  steps = [format.name];
  const fault = (name: keyof typeof CHECKS, what: string): void => fail(CHECKS[name], `${what}, in the sequence: ${steps.join("; ")}`);

  // ── the core ──
  let arrive: Core["local.receive"] | undefined; // set while the ether is attached
  let receiving = false;
  const sent: { [key: string]: unknown }[] = [];
  const accepted = new WeakMap<Connection, number>(); // the index of the last entry that each connection accepted
  const core: Core = createCore({
    ether: {
      attach: (_, core) => void (arrive = core["local.receive"]),
      send: ({ data }) => {
        const frame = core["packager.unpack"](data) as (typeof sent)[number];
        sent.push(frame);
        if (!receiving && !core.state().connections.has(JSON.stringify([frame.from, frame.to]))) fault("frames", `${shown(data)} was sent`);
      },
      detach: () => void (arrive = undefined),
    },
    packager: format.packager,
    extend: (base) => ({
      random: () => draw(2 ** 32),
      "local.dispatch": (taken, core) => {
        const { connection, entry } = taken;
        const due = (accepted.get(connection) ?? (connection.host ? 1 : entry.index - 1)) + 1; // the entry 1 of a visitor is `@enter`
        if (entry.index !== due) fault("entries", `the entry ${entry.index} was accepted in place of ${due}`);
        if (!connection.opened || core.state().connections.get(connection.key) !== connection) fault("entries", `the entry ${entry.index} was accepted in a connection that is not open`);
        accepted.set(connection, entry.index);
        reached["call" in entry ? "a call is accepted" : "a reply is accepted"]++;
        base["local.dispatch"](taken, core);
      },
    }),
  });

  // ── what the application has of it ──
  const isOpen = new Map<Caller, boolean>(); // the visitors whose connections opened
  const visits: { opened: boolean; closed: number }[] = [];
  const sides: Pick<Side, "call" | "close">[] = []; // every other side, also after its connection ended
  let unsettled = 0; // calls and opens that have not settled
  const call = async (side: (typeof sides)[number]): Promise<void> => {
    unsettled++;
    await side.call("echo", "hello").catch(() => {});
    unsettled--;
  };
  const enter = async (id: string): Promise<void> => {
    const visit = { opened: false, closed: 0 };
    visits.push(visit);
    unsettled++;
    const side = await core.open({ id, actions, onClose: () => void visit.closed++ }).catch(() => undefined);
    unsettled--;
    if (!side) return;
    visit.opened = true;
    sides.push(side);
    reached["a visit opens"]++;
  };
  const actions: Actions = {
    read: () => 21,
    echo: (payload) => payload,
    later: async (payload) => payload,
    back: (payload, caller) => caller.call("echo", payload),
    leave: (_payload, caller) => caller.close(),
    hide: () => core.unexpose("sensor"),
    visit: () => void enter("shop"),
    stop: () => core.close(),
  };
  const expose = (id: string): void =>
    core.expose({
      id,
      actions,
      allow: (caller, action) => caller.connection !== "carol" && action !== "secret",
      onOpen: (caller) => {
        if (isOpen.has(caller)) fault("callbacks", "onOpen was called twice for one connection");
        isOpen.set(caller, true);
        sides.push(caller);
        reached["a visitor's connection opens"]++;
      },
      onClose: (caller, { code }) => {
        if (!isOpen.get(caller)) fault("callbacks", "onClose was called for a connection that was not open");
        isOpen.set(caller, false);
        if (code === "gone" || code === "failed") reached[`a connection closes with ${code}`]++;
      },
    });

  // ── the steps ──
  /** The next frame of the other side of one connection, or the first frame of a visitor. */
  const nextFrame = (): Frame => {
    const { connections } = core.state();
    const connection = [...connections.values()][draw(connections.size + 1)];
    if (!connection) return { from: VISITORS[draw(3)], to: NAMES[draw(2)], sync: 0, queue: [{ index: 1, call: "@enter" }] };
    const { ownId, otherId, host, opened, first, next, sync, pendingCalls } = connection;
    const ids = { from: otherId, to: ownId };
    if (draw(12) === 0) return { ...ids, error: { code: "gone", message: "left" } };
    if (!host && !opened) return { ...ids, sync: 1, queue: [{ index: 1 + draw(65536), reply: 1, ...(draw(8) === 0 && { error: { code: "denied" } }) }] };
    const calls = [...Object.keys(actions), "@describe", "@enter", "@other", "secret", "nothing"];
    const from = Math.max(1, sync + 1 - draw(2)); // in half of the frames, the last accepted entry is there again
    const queue = Array.from({ length: draw(4) }, (_, place): Entry => {
      if (pendingCalls.size > 0 && draw(2) === 0) return { index: from + place, reply: [...pendingCalls.keys()][draw(pendingCalls.size)], payload: place };
      return { index: from + place, call: calls[draw(calls.length)], payload: place };
    });
    return { ...ids, sync: host && draw(3) === 0 ? first + draw(next - first) : next - 1, queue };
  };
  const arrived: unknown[] = [];
  const receive = (): void => {
    let data = arrived.length > 0 && draw(6) === 0 ? arrived[draw(arrived.length)] : core["packager.pack"](nextFrame());
    if (draw(3) === 0) data = format.dataOf(mutate(bytesIn(data), kinds[draw(kinds.length)], format, draw));
    arrived.push(data);
    const who = draw(10) === 0 ? "eve" : undefined; // the ether identifies nobody, except at times another sender (rule 19)
    steps.push(`${shown(data)}${who ? ` from ${who}` : ""}`);
    const shared = draw(2) === 0;
    receiving = true;
    arrive?.({ data, link: 1, who, shared });
  };
  const operations: { [name: string]: () => void } = {
    expose: () => NAMES.filter((id) => !core.state().exposed.has(id)).forEach(expose),
    unexpose: () => core.unexpose(NAMES[draw(2)]),
    open: () => void enter(NAMES[draw(2)]),
    call: () => void (sides.length > 0 && call(sides[draw(sides.length)])),
    leave: () => sides[draw(sides.length || 1)]?.close(),
    resend: () => core["remote.send"](),
    close: () => core.close(),
  };
  const step = (run: () => void): void => {
    try {
      run();
    } catch (thrown) {
      fault("throws", thrown instanceof Error ? String(thrown.stack) : String(thrown));
    }
    receiving = false;
  };

  step(operations.expose);
  for (let frames = 2 + draw(7); frames > 0; frames--) {
    step(receive);
    if (draw(3) > 0) await turn(); // at times the next step comes before the core has sent its frame
    for (let count = draw(3); count > 0; count--) {
      const name = Object.keys(operations)[draw(draw(4) === 0 ? 7 : 6)]; // `close`, the last one, less often than the others
      steps.push(name);
      step(operations[name]);
      if (draw(3) > 0) await turn();
    }
  }
  await turn();

  // ── the end ──
  steps.push("the new visitor");
  step(operations.expose);
  /** Passes one entry of a new visitor to the core, and returns the frames that the core sends to it. */
  const pass = async (sync: number, entry: Entry): Promise<unknown[]> => {
    const from = sent.length;
    step(() => arrive?.({ data: core["packager.pack"]({ from: "dave", to: "sensor", sync, queue: [entry] }), link: 2 }));
    await turn();
    return sent.slice(from).filter(({ to }) => to === "dave");
  };
  const first = await pass(0, { index: 1, call: "@enter" });
  const [index] = [...core.state().connections.values()].filter(({ otherId }) => otherId === "dave").map((connection) => connection.first);
  const second = await pass(index, { index: 2, call: "echo", payload: "hello" });
  const ids = { from: "sensor", to: "dave" };
  if (!same(first, [{ ...ids, sync: 1, queue: [{ index, reply: 1 }] }]) || !same(second, [{ ...ids, sync: 2, queue: [{ index: index + 1, reply: 2, payload: "hello" }] }]))
    fault("visitor", `the core sent ${JSON.stringify([...first, ...second])}`);

  step(operations.close);
  await turn();
  const { exposed, connections } = core.state();
  if (exposed.size + connections.size + unsettled > 0) fault("close", `${exposed.size} names, ${connections.size} connections, and ${unsettled} calls and opens that have not settled`);
  if ([...isOpen.values()].includes(true)) fault("callbacks", "onClose was not called for a visitor's connection that had opened");
  if (visits.some(({ opened, closed }) => closed !== (opened ? 1 : 0))) fault("callbacks", "onClose of a visit was not called once if it opened, or was called if it did not open");
  sent.forEach(keepFrame);
};

await group("sequences", async () => {
  const draw = seeded(1);
  for (let sequence = 0; sequence < SEQUENCES; sequence++) await play(formats[sequence % formats.length], draw);
  Object.values(CHECKS).forEach(checkTally);
  checkReached(`${SEQUENCES} sequences: they reach every outcome that they must reach`, reached);
});

finish();
