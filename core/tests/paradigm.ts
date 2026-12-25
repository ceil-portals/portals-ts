// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The core tested against the test cases of the portals paradigm, which every portals library is tested against: each
// valid frame is read from its text, and `cbor` writes it as exactly its bytes and reads them back to it; no invalid
// frame is accepted; `cbor` reads each frame of another version as one, with its two ids; each byte string that is not a
// frame is dropped.
//
// The test cases are the paradigm's `examples.json`, in the folder that `PARADIGM` points to, or else in the paradigm's
// repository next to this one.
//
//   node tests/paradigm.ts
//   PARADIGM=/path/to/portals-paradigm node tests/paradigm.ts
//   FRAMES_OUT=frames.jsonl node tests/paradigm.ts
//
// With FRAMES_OUT, it also appends every frame that a core sent to the file, one per line, as JSON text.

import { cbor, createCore, json, type Core, type Ether, type Frame } from "../src/index.ts";
import { check, finish, group, keep, tick } from "./support/harness.ts";

declare const process: {
  env: { [name: string]: string | undefined };
  getBuiltinModule(name: "node:fs"): { readFileSync(path: string, encoding: "utf8"): string };
};

/** A frame as plain data, read back. */
type Plain = { [key: string]: any };

const paradigm = process.env.PARADIGM ?? decodeURIComponent(new URL("../../../portals-paradigm", import.meta.url).pathname);
const read = (): { frames: unknown } => {
  try {
    return JSON.parse(process.getBuiltinModule("node:fs").readFileSync(`${paradigm}/examples.json`, "utf8"));
  } catch {
    check(`the paradigm's cases are in ${paradigm}: clone portals-paradigm beside this repository, or name its folder with PARADIGM`, false);
    return finish();
  }
};

const { valid, invalid, another, dropped } = read().frames as unknown as {
  valid: { name: string; frame: Frame; bytes: string }[];
  invalid: { name: string; frame: unknown }[];
  another: { name: string; bytes: string }[];
  dropped: { name: string; bytes: string }[];
};

const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);
const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const bytesOf = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));

/** An ether that carries nothing, for a core that only packs and unpacks. */
const idle = <Data>(): Ether<Data> => ({ attach: () => {}, send: () => {} });

/** What a reader reads from a frame: the keys that the rules name, in the order that `cbor` returns them. A key that
 * no rule names is ignored (rule 14), and the bytes have no place for it. */
const named = ({ from, to, sync, queue, error }: Plain): unknown => {
  const failure = (one: Plain | undefined) => one && { code: one.code, message: one.message };
  const entries = queue?.map(({ index, call, reply, payload, error }: Plain) => ({ index, call, reply, payload, error: failure(error) }));
  return JSON.parse(JSON.stringify({ from, to, sync, queue: entries, error: failure(error) }));
};

await group("valid", () => {
  const text = createCore({ ether: idle<string>(), packager: json });
  const binary = createCore({ ether: idle<Uint8Array>(), packager: cbor });
  for (const { name, frame, bytes } of valid) {
    const written = hexOf(binary["packager.pack"](frame) as Uint8Array);
    const read = binary["packager.unpack"](bytesOf(bytes));
    const why = !same(text["packager.unpack"](JSON.stringify(frame)), frame)
      ? "json does not take its text"
      : written !== bytes
        ? `cbor writes ${written}`
        : !same(read, named(frame))
          ? `cbor reads its bytes as ${JSON.stringify(read)}`
          : undefined;
    check(`valid: ${name}${why === undefined ? "" : `: ${why}`}`, why === undefined);
  }
});

// ── invalid frames ──────────────────────────────────────────────────────────────
// An invalid frame is one that no writer writes. When it is not a frame at all, a reader drops it, and nothing comes of
// it (rule 13). When it has the key `v`, it is a frame of another version: the core does not know its connection, and
// responds with the ended frame and failed if it exposes the name that the frame is addressed to (rule 20). Any other
// one is a frame with a part that the reader cannot read, and the rules define what happens: the connection ends with
// failed (rules 10, 14, 15), or with gone when its sync is not the index of an entry of the host (rule 5), or the part
// is not read at all, as with a sync of 0 (rule 5). Nothing of it is accepted: no entry, and no sync.

/** Whether a value is an object whose `from` and `to` are ids: 1 to 36 visible ASCII characters from ! to ~. */
const hasIds = (value: unknown): value is Plain => {
  const id = (one: unknown) => typeof one === "string" && /^[!-~]{1,36}$/.test(one);
  return typeof value === "object" && value !== null && !Array.isArray(value) && id((value as Plain).from) && id((value as Plain).to);
};
/** Rule 13 as the paradigm states it: a frame has two ids, with either `queue` or `error`, but not both, and without
 * `v`. */
const isFrame = (value: unknown): boolean => hasIds(value) && !("v" in value) && ("queue" in value) !== ("error" in value);

/** The names that the invalid frames use. */
const NAMES = ["sensor", "a1"];

/** A core that exposes both names, each entered by the other. Both connections have opened and both sides are quiet.
 * Each counts from 40961, as in the test cases. What the core sends waits in `sent`, and `closed` has the code of each
 * connection that ended. */
const quiet = async () => {
  const sent: Plain[] = [];
  const closed: string[] = [];
  const core = createCore({
    ether: { attach: () => {}, send: ({ data }) => void sent.push(JSON.parse(keep(data))) },
    extend: { random: () => 40960 },
  });
  for (const id of NAMES) core.expose({ id, actions: { read: () => 21 }, onClose: (_caller, error) => void closed.push(error.code), allow: () => true });
  for (const [from, to] of [["a1", "sensor"], ["sensor", "a1"]]) {
    core["local.receive"]({ data: JSON.stringify({ from, to, sync: 0, queue: [{ index: 1, call: "@enter" }] }), link: 1 });
    core["local.receive"]({ data: JSON.stringify({ from, to, sync: 40961, queue: [] }), link: 1 });
  }
  await tick();
  sent.splice(0);
  return { core, sent, closed };
};

await group("invalid", async () => {
  for (const { name, frame } of invalid) {
    const { core, sent, closed } = await quiet();
    const syncs = () => new Map([...core.state().connections.values()].map(({ key, sync }) => [key, sync]));
    const before = syncs();
    core["local.receive"]({ data: JSON.stringify(frame), link: 1 });
    await tick();
    const after = syncs();
    // Accepted means that an entry of it was replied to, or that a sync moved. Each connection that went away ended
    // with failed or gone.
    const taken = sent.some((one) => one.queue?.length > 0) || [...after].some(([key, sync]) => before.get(key) !== sync);
    const endings = after.size + closed.length === before.size && closed.every((code) => code === "failed" || code === "gone");
    const answer = sent.find((one) => one.error !== undefined);
    const what = taken
      ? "something of it is taken"
      : closed.length > 0
        ? `a connection ends with ${closed.join()}`
        : answer !== undefined
          ? `answered with the ended frame ${answer.error.code}`
          : sent.length > 0
            ? "answered with where the host stands"
            : "nothing comes of it";
    // If it is not a frame of version 1, the codes of the ended frames that it must get in return.
    const due = hasIds(frame) && "v" in frame && NAMES.includes(frame.to) ? ["failed"] : [];
    check(`invalid, ${what}: ${name}`, !taken && endings && (isFrame(frame) || (same(sent.map(({ error }) => error?.code), due) && closed.length === 0)));
  }
});

// ── bytes that are not a frame of version 1 ───────────────────────────────────

/** Passes these bytes to a core that exposes "sensor", the name that the test cases use. Returns what `unpack` returns for
 * them, the frames that the core sends in return, and how many connections it has then. The core responds to every frame
 * that is addressed to its name, except the ended frame (rules 3, 11 and 20). */
const received = async (hex: string) => {
  const sent: Plain[] = [];
  const send = ({ data }: { data: Uint8Array }, core: Core): void => void sent.push(JSON.parse(keep(JSON.stringify(core["packager.unpack"](data)))));
  const core = createCore({ ether: { attach: () => {}, send }, packager: cbor });
  core.expose({ id: "sensor", actions: {}, allow: () => true });
  core["local.receive"]({ data: bytesOf(hex), link: 1 });
  await tick();
  return { read: core["packager.unpack"](bytesOf(hex)), sent, held: core.state().connections.size };
};

await group("another", async () => {
  for (const { name, bytes } of another) {
    const { read, sent, held } = await received(bytes);
    // The ids are the same in all of these cases, and the first item is the second byte.
    const reported = same(read, { from: "a1", to: "sensor", v: bytesOf(bytes)[1] });
    const answered = same(sent.map(({ from, to, error }) => [from, to, error?.code]), [["sensor", "a1", "failed"]]);
    check(`another, ${reported ? "read with its two ids" : `read as ${JSON.stringify(read)}`}: ${name}`, reported && answered && held === 0);
  }
});

await group("dropped", async () => {
  for (const { name, bytes } of dropped) {
    const { sent, held } = await received(bytes);
    check(`dropped: ${name}`, sent.length === 0 && held === 0);
  }
});

finish();
