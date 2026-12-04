// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// Plain functions that only work something out from their arguments. None of them is handed the portal.

import type { Actions, ErrorCode, Failure, Said } from "./types.ts";

/** The largest number in a frame (rule 12). */
export const TOP = 4294967295;

/** The five codes of an error, in the order of their numbers as bytes: `denied` is 1, `timeout` is 5. */
export const CODES: readonly unknown[] = ["denied", "unknown", "failed", "gone", "timeout"];

/** How a call ended without a value, or why a connection is over. */
export class PortalError extends Error {
  code: ErrorCode;
  constructor(code: ErrorCode, message: string = code) {
    super(message);
    this.name = "PortalError";
    this.code = code;
  }
}

/** An object with keys of its own: not a list, and not null. */
export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A whole number from `low` to the top (rule 12): a sync, an index, a reply, a count of entries. */
export const isNumber = (value: unknown, low: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= low && value <= TOP;

/** Rule 13: an id is 1 to 36 visible ASCII characters, each from ! (0x21) to ~ (0x7E). */
export const isId = (value: unknown): value is string => typeof value === "string" && /^[!-~]{1,36}$/.test(value);

/** A timeout as a timer takes it: milliseconds, from 0 to 2147483647. A timer fires a longer one at once. */
export const isTimeout = (value: unknown): value is number => typeof value === "number" && value >= 0 && value <= 2147483647;

/** The key of a connection: my id in it, then theirs. */
export const keyOf = (mine: string, theirs: string): string => JSON.stringify([mine, theirs]);

/** An error as a reader takes it. A code that is not one of the five is `failed` (rule 14), an error that is not an
 * object is `failed`, and a message that is not text is left out. */
export const errorOf = (value: unknown): Failure => {
  if (!isObject(value)) return { code: "failed" };
  const { code, message } = value;
  const known = CODES.includes(code) ? (code as ErrorCode) : "failed";
  return typeof message === "string" ? { code: known, message } : { code: known };
};

/** What an action that threw replies with: a `PortalError` with its own code, anything else with `failed`. A
 * `PortalError` whose message is its code says nothing more, and replies with the code alone. */
export const errorFrom = (thrown: unknown): Failure =>
  thrown instanceof PortalError
    ? errorOf({ code: thrown.code, message: thrown.message === thrown.code ? undefined : thrown.message })
    : { code: "failed", message: thrown instanceof Error ? thrown.message : String(thrown) };

/** What an entry says, read in full, or `undefined` when it cannot be read. Rule 9: it calls or replies, never both, a
 * call carries no error, and a reply a value, an error or neither. Rule 15: a name is text and not empty, a reply is a
 * whole number from 1 up, an error is an object, a message is text. */
export const saidOf = ({ call, reply, payload, error }: Record<string, unknown>): Said | undefined => {
  if (call !== undefined) return typeof call === "string" && call !== "" && reply === undefined && error === undefined ? { call, payload } : undefined;
  if (!isNumber(reply, 1)) return undefined;
  if (error === undefined) return { reply, payload };
  if (payload !== undefined || !isObject(error)) return undefined;
  if (error.message !== undefined && typeof error.message !== "string") return undefined;
  return { reply, error: errorOf(error) };
};

/** The actions that are exposed, or that a visitor brings, copied into an object that inherits nothing: a name from a
 * frame finds an action there or finds nothing. Throws when they are not functions by name, or a name starts with `@`. */
export const actionsOf = (given: unknown): Actions => {
  if (!isObject(given)) throw new TypeError("actions are an object of functions");
  const actions: { [name: string]: Actions[string] } = Object.create(null);
  for (const name of Object.keys(given)) {
    const action = given[name];
    if (name.startsWith("@")) throw new TypeError(`"${name}": names that start with @ are reserved`);
    if (typeof action !== "function") throw new TypeError(`the action "${name}" is not a function`);
    actions[name] = action as Actions[string];
  }
  return actions;
};
