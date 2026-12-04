// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// What the checks of the env share: a table of calls, asked in its order, each line one check of what it came to.

import { PortalError } from "../../../core/src/index.ts";
import { check } from "../../../core/tests/support/harness.ts";

/** What a payload that a function does not take is refused with. */
export const misfit = "failed: the payload is not what it takes";

/** What a call came to, as text: its value as JSON, "nothing", or what it was refused with. A `PortalError` whose
 * message is its code is shown as the code. */
export const came = (work: Promise<unknown>): Promise<string> =>
  work.then(
    (value) => (value === undefined ? "nothing" : JSON.stringify(value)),
    (thrown) =>
      thrown instanceof PortalError
        ? thrown.message === thrown.code ? thrown.code : `${thrown.code}: ${thrown.message}`
        : thrown instanceof Error ? `${thrown.name}: ${thrown.message}` : String(thrown),
  );

/** A payload as JSON, with the numbers that JSON does not hold by their names. */
const shown = (payload: unknown): string =>
  payload === undefined
    ? "(none)"
    : JSON.stringify(payload, (_, value) => (typeof value === "number" && !Number.isFinite(value) ? String(value) : value)).replace(/"(-?Infinity|NaN)"/g, "$1");

/** Asks each line of a table with `call`, in order: an action, its payload, and what it should come to. */
export const ask = async (call: (action: string, payload: unknown) => Promise<unknown>, lines: [action: string, payload: unknown, expected: string][]): Promise<void> => {
  for (const [action, payload, expected] of lines) {
    const answer = await came(call(action, payload));
    check(`${action} ${shown(payload)}  ->  ${expected}${answer === expected ? "" : `, but it came to ${answer}`}`, answer === expected);
  }
};
