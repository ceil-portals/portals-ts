// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// What the space tests share: a table of calls, run in order, each line one test of the call's result.

import { PortalError } from "../../../core/src/index.ts";
import { check } from "../../../core/tests/support/harness.ts";

/** The error for a payload that a function does not accept. */
export const misfit = "failed: the payload does not match the expected type";

/** The result of a call, as a string: its value as JSON, "nothing", or the error that it was rejected with. A
 * `PortalError` whose message is its code is shown as the code. */
export const came = (work: Promise<unknown>): Promise<string> =>
  work.then(
    (value) => (value === undefined ? "nothing" : JSON.stringify(value)),
    (thrown) =>
      thrown instanceof PortalError
        ? thrown.message === thrown.code ? thrown.code : `${thrown.code}: ${thrown.message}`
        : thrown instanceof Error ? `${thrown.name}: ${thrown.message}` : String(thrown),
  );

/** A payload as JSON, with the numbers that JSON cannot represent shown by their names. */
const shown = (payload: unknown): string =>
  payload === undefined
    ? "(none)"
    : JSON.stringify(payload, (_, value) => (typeof value === "number" && !Number.isFinite(value) ? String(value) : value)).replace(/"(-?Infinity|NaN)"/g, "$1");

/** Runs each line of a table with `call`, in order: an action, its payload, and its expected result. */
export const ask = async (call: (action: string, payload: unknown) => Promise<unknown>, lines: [action: string, payload: unknown, expected: string][]): Promise<void> => {
  for (const [action, payload, expected] of lines) {
    const answer = await came(call(action, payload));
    check(`${action} ${shown(payload)}  ->  ${expected}${answer === expected ? "" : `, but it came to ${answer}`}`, answer === expected);
  }
};
