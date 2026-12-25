// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// What every test file shares: `check` and `group`, the frames that cores sent, and the summary line.

import { PortalError } from "../../src/index.ts";

declare const process: {
  env: { [name: string]: string | undefined };
  getBuiltinModule(name: "node:fs"): { appendFileSync(path: string, text: string): void };
  exit(code: number): never;
  exitCode?: number;
  on(event: "uncaughtException", listener: (error: unknown) => void): void;
};

const results: [string, boolean][] = [];
const frames: string[] = [];
const decoder = new TextDecoder();

export const check = (name: string, ok: boolean): void => {
  results.push([name, ok]);
  console.log(ok ? "  ok  " : "  FAIL", name);
};

/** Runs a group of tests. A group that throws counts as a failed test, and the other groups still run. */
export const group = async (name: string, run: () => void | Promise<void>): Promise<void> => {
  try {
    await run();
  } catch (error) {
    check(`${name}: ${error instanceof Error ? error.stack : String(error)}`, false);
  }
};

// An uncaught error, thrown outside the code that a group awaits, also counts as a failed test, and the tests continue.
// The exit code is set here too: a file whose top-level code threw never reaches `finish`.
process.on("uncaughtException", (error) => {
  process.exitCode = 1;
  check(`not caught: ${error instanceof Error ? error.stack : String(error)}`, false);
});

/** Records a frame that a core sent, as JSON text, and passes it on. */
export const keep = <Data>(data: Data): Data => {
  frames.push(typeof data === "string" ? data : decoder.decode(data as Uint8Array));
  return data;
};

/** Waits until everything that was due has run, plus `ms` milliseconds. */
export const tick = (ms = 0): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** The name used here for something thrown: the code of a `PortalError`, or the name of any other error. */
const named = (thrown: unknown): string => (thrown instanceof PortalError ? thrown.code : thrown instanceof Error ? thrown.name : String(thrown));

/** What a promise rejects with, or `undefined` if it resolves. */
export const codeOf = (work: Promise<unknown>): Promise<string | undefined> => work.then(() => undefined, named);

/** The outcome of a promise so far: its value, or what it was rejected with. */
export type Seen = { done: boolean; value?: unknown; code?: string };
export const watch = (work: Promise<unknown>): Seen => {
  const seen: Seen = { done: false };
  work.then(
    (value) => Object.assign(seen, { done: true, value }),
    (thrown) => Object.assign(seen, { done: true, code: named(thrown) }),
  );
  return seen;
};

/** A `random` that returns these numbers in turn, over and over. */
export const drawn = (numbers: number[]): (() => number) => {
  let draws = 0;
  return () => numbers[draws++ % numbers.length];
};

/** A `random` that counts up from `from`, so every run draws the same numbers, and no two visitors get the same id. */
export const counting = (from = 0): (() => number) => () => ++from;

/** Prints the summary line and exits with the matching exit code. If FRAMES_OUT is set to a file, the recorded frames
 * are appended to it, one per line. */
export const finish = (): never => {
  const file = process.env.FRAMES_OUT;
  if (file) process.getBuiltinModule("node:fs").appendFileSync(file, frames.map((frame) => `${frame}\n`).join(""));
  const failed = results.filter(([, ok]) => !ok).length;
  console.log("---");
  console.log(failed === 0 ? `PASS, ${results.length} checks` : `FAIL, ${failed} of ${results.length} checks`);
  process.exit(failed === 0 ? 0 : 1);
};
