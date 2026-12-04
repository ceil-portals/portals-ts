// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// What every file of checks shares: `check` and `group`, the frames that portals sent, and the last line.

import { PortalError } from "../../src/index.ts";

declare const process: {
  env: { [name: string]: string | undefined };
  getBuiltinModule(name: "node:fs"): { appendFileSync(path: string, text: string): void };
  exit(code: number): never;
  on(event: "uncaughtException", listener: (error: unknown) => void): void;
};

const results: [string, boolean][] = [];
const frames: string[] = [];
const decoder = new TextDecoder();

export const check = (name: string, ok: boolean): void => {
  results.push([name, ok]);
  console.log(ok ? "  ok  " : "  FAIL", name);
};

/** Runs a group of checks. A group that throws counts as a check that failed, and the others still run. */
export const group = async (name: string, run: () => void | Promise<void>): Promise<void> => {
  try {
    await run();
  } catch (error) {
    check(`${name}: ${error instanceof Error ? error.stack : String(error)}`, false);
  }
};

// An error that nobody caught, in a turn of its own, counts as a check that failed too, and the checks go on.
process.on("uncaughtException", (error) => check(`not caught: ${error instanceof Error ? error.stack : String(error)}`, false));

/** Keeps a frame that a portal sent, as JSON text, and hands it on. */
export const keep = <Data>(data: Data): Data => {
  frames.push(typeof data === "string" ? data : decoder.decode(data as Uint8Array));
  return data;
};

/** Waits until everything that was due has run, and so many milliseconds more. */
export const tick = (ms = 0): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** What something thrown is called here: the code of a `PortalError`, the name of any other error. */
const named = (thrown: unknown): string => (thrown instanceof PortalError ? thrown.code : thrown instanceof Error ? thrown.name : String(thrown));

/** What a promise rejects with, or nothing when it is kept. */
export const codeOf = (work: Promise<unknown>): Promise<string | undefined> => work.then(() => undefined, named);

/** What became of a promise so far: its value, or what it was rejected with. */
export type Seen = { done: boolean; value?: unknown; code?: string };
export const watch = (work: Promise<unknown>): Seen => {
  const seen: Seen = { done: false };
  work.then(
    (value) => Object.assign(seen, { done: true, value }),
    (thrown) => Object.assign(seen, { done: true, code: named(thrown) }),
  );
  return seen;
};

/** A `random` that gives these numbers in turn, over and over. */
export const drawn = (numbers: number[]): (() => number) => {
  let draws = 0;
  return () => numbers[draws++ % numbers.length];
};

/** A `random` that counts up from `from`: every run draws the same numbers, and no two visitors the same id. */
export const counting = (from = 0): (() => number) => () => ++from;

/** The last line and the exit code. With FRAMES_OUT naming a file, the kept frames are appended to it, one per line. */
export const finish = (): never => {
  const file = process.env.FRAMES_OUT;
  if (file) process.getBuiltinModule("node:fs").appendFileSync(file, frames.map((frame) => `${frame}\n`).join(""));
  const failed = results.filter(([, ok]) => !ok).length;
  console.log("---");
  console.log(failed === 0 ? `PASS, ${results.length} checks` : `FAIL, ${failed} of ${results.length} checks`);
  process.exit(failed === 0 ? 0 : 1);
};
