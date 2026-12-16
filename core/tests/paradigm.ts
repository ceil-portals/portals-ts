// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The core tested against the test cases of the portals paradigm, which every portals library is tested against: each
// valid frame is read from its text, and `cbor` writes it as exactly its bytes and reads them back to it; no invalid
// frame is accepted; each byte string that is not a frame is dropped.
//
// The test cases are the paradigm's `examples.json`, in the folder that `PARADIGM` points to, or else in the paradigm's
// repository next to this one.
//
//   node tests/paradigm.ts
//   PARADIGM=/path/to/portals-paradigm node tests/paradigm.ts
//   FRAMES_OUT=frames.jsonl node tests/paradigm.ts
//
// With FRAMES_OUT, it also appends every frame that a portal sent to the file, one per line, as JSON text.

import { cbor, createPortal, json, type Ether, type Frame } from "../src/index.ts";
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

const { valid, invalid, dropped } = read().frames as unknown as {
  valid: { name: string; frame: Frame; bytes: string }[];
  invalid: { name: string; frame: unknown }[];
  dropped: { name: string; bytes: string }[];
};

const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);
const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const bytesOf = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));

/** An ether that carries nothing, for a portal that only packs and unpacks. */
const idle = <Data>(): Ether<Data> => ({ etherAttach: () => {}, etherSend: () => {} });

/** What a reader reads from a frame: the keys that the rules name, in the order that `cbor` returns them. A key that
 * no rule names is ignored (rule 14), and the bytes have no place for it. */
const named = ({ from, to, sync, queue, error }: Plain): unknown => {
  const failure = (one: Plain | undefined) => one && { code: one.code, message: one.message };
  const entries = queue?.map(({ index, call, reply, payload, error }: Plain) => ({ index, call, reply, payload, error: failure(error) }));
  return JSON.parse(JSON.stringify({ from, to, sync, queue: entries, error: failure(error) }));
};

await group("valid", () => {
  const text = createPortal({ ether: idle<string>(), packager: json });
  const binary = createPortal({ ether: idle<Uint8Array>(), packager: cbor });
  for (const { name, frame, bytes } of valid) {
    const written = hexOf(binary.pack(frame) as Uint8Array);
    const read = binary.unpack(bytesOf(bytes));
    const why = !same(text.unpack(JSON.stringify(frame)), frame)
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
// it (rule 13). Any other one is a frame with a part that the reader cannot read, and the rules define what happens:
// the connection ends with failed (rules 10, 14, 15), or with gone when its sync is not the index of an entry of the
// host (rule 5), or the part is not read at all, as with a sync of 0 (rule 5). Nothing of it is accepted: no entry,
// and no sync.

/** Rule 13 as the paradigm states it: a frame is an object whose `from` and `to` are ids, 1 to 36 visible ASCII
 * characters from ! to ~, with either `queue` or `error`, but not both. */
const isFrame = (value: unknown): boolean => {
  const id = (one: unknown) => typeof one === "string" && /^[!-~]{1,36}$/.test(one);
  return typeof value === "object" && value !== null && !Array.isArray(value) && id((value as Plain).from) && id((value as Plain).to) && ("queue" in value) !== ("error" in value);
};

/** A portal that exposes "sensor" and "a1", the names that the invalid frames use, each entered by the other. Both
 * connections have opened and both sides are quiet. Each counts from 40961, as in the test cases. What the portal sends
 * waits in `sent`, and `closed` has the code of each connection that ended. */
const quiet = async () => {
  const sent: Plain[] = [];
  const closed: string[] = [];
  const portal = createPortal({
    ether: { etherAttach: () => {}, etherSend: ({ data }) => void sent.push(JSON.parse(keep(data))) },
    extend: { random: () => 40960 },
  });
  for (const id of ["sensor", "a1"]) portal.expose({ id, actions: { read: () => 21 }, onClose: (_caller, error) => void closed.push(error.code), allow: () => true });
  for (const [from, to] of [["a1", "sensor"], ["sensor", "a1"]]) {
    portal.receive({ data: JSON.stringify({ from, to, sync: 0, queue: [{ index: 1, call: "@enter" }] }), link: 1 });
    portal.receive({ data: JSON.stringify({ from, to, sync: 40961, queue: [] }), link: 1 });
  }
  await tick();
  sent.splice(0);
  return { portal, sent, closed };
};

await group("invalid", async () => {
  for (const { name, frame } of invalid) {
    const { portal, sent, closed } = await quiet();
    const syncs = () => new Map([...portal.state().connections.values()].map(({ key, sync }) => [key, sync]));
    const before = syncs();
    portal.receive({ data: JSON.stringify(frame), link: 1 });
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
    check(`invalid, ${what}: ${name}`, !taken && endings && (isFrame(frame) || sent.length + closed.length === 0));
  }
});

await group("dropped", async () => {
  for (const { name, bytes } of dropped) {
    const sent: Uint8Array[] = [];
    const portal = createPortal({ ether: { etherAttach: () => {}, etherSend: ({ data }) => void sent.push(data) }, packager: cbor });
    portal.expose({ id: "sensor", actions: {}, allow: () => true });
    // On an unshared link, a portal responds to every frame it does not drop, except the ended frame (rules 3, 11).
    portal.receive({ data: bytesOf(bytes), link: 1 });
    await tick();
    check(`dropped: ${name}`, sent.length === 0 && portal.state().connections.size === 0);
  }
});

finish();
