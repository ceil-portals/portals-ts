// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// Pure functions that only compute a result from their arguments. None of them receives the core.

import type { Actions, EntryContent, ErrorCode, Failure, Limits } from "./types.ts";

/** The largest number in a frame (rule 12). */
export const TOP = 4294967295;

/** How many arrays and maps a payload can hold inside each other, as in the portals libraries in C, Rust and Swift. An
 * entry is packed again each time it is resent, and the stack that one level uses varies at run time, so the limit is
 * far below what the stack holds. */
export const LEVELS = 64;

/** The default limits. */
export const LIMITS: Limits = { connections: 64, entries: 256, frame: 1048576, quiet: 60000 };

/** The five error codes, in the order of their numbers in bytes: `denied` is 1, `timeout` is 5. */
export const CODES: readonly unknown[] = ["denied", "unknown", "failed", "gone", "timeout"];

/** How a call ended without a value, or why a connection ended. */
export class PortalError extends Error {
  code: ErrorCode;
  constructor(code: ErrorCode, message: string = code) {
    super(message);
    this.name = "PortalError";
    this.code = code;
  }
}

/** An object with its own keys: not an array, and not null. */
export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** An integer from `low` to `TOP` (rule 12): a sync, an index, a reply, or a count of entries. */
export const isNumber = (value: unknown, low: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= low && value <= TOP;

/** Rule 13: an id is 1 to 36 visible ASCII characters, each from ! (0x21) to ~ (0x7E). */
export const isId = (value: unknown): value is string => typeof value === "string" && /^[!-~]{1,36}$/.test(value);

/** A timeout that a timer accepts: milliseconds from 0 to 2147483647. A timer fires a longer one immediately. */
export const isTimeout = (value: unknown): value is number => typeof value === "number" && value >= 0 && value <= 2147483647;

/** The length of a frame's data: a string in characters, a `Uint8Array` in bytes. Other data is not measured: it is 0. */
export const lengthOf = (data: unknown): number => (typeof data === "string" || data instanceof Uint8Array ? data.length : 0);

/** The key under which a queued entry has its length. It is a symbol, so that no packager writes it. */
export const LENGTH = Symbol("length");

/** What a packager returns as the payload of an entry if it cannot read that payload: the core accepts the entry, and
 * only its call fails. It is a symbol, so no payload that a frame carries is equal to it. */
export const UNREADABLE = Symbol("unreadable");

/** The key of a connection: this side's id in it, then the other side's. */
export const keyOf = (ownId: string, otherId: string): string => JSON.stringify([ownId, otherId]);

/** An error as a reader reads it. A code that is not one of the five is `failed` (rule 14), an error that is not an
 * object is `failed`, and a message that is not a string is omitted. */
export const errorOf = (value: unknown): Failure => {
  if (!isObject(value)) return { code: "failed" };
  const { code, message } = value;
  const known = CODES.includes(code) ? (code as ErrorCode) : "failed";
  return typeof message === "string" ? { code: known, message } : { code: known };
};

/** The reply for an action that threw: a `PortalError` replies with its own code, and anything else with `failed`. A
 * `PortalError` whose message is its code adds nothing to it, and replies with the code alone. So does anything that
 * has no text, such as an object that cannot be converted to a string. */
export const errorFrom = (thrown: unknown): Failure => {
  try {
    if (thrown instanceof PortalError) return errorOf({ code: thrown.code, message: thrown.message === thrown.code ? undefined : thrown.message });
    return errorOf({ code: "failed", message: thrown instanceof Error ? thrown.message : String(thrown) });
  } catch {
    return { code: "failed" };
  }
};

/** The content of an entry, read in full, or `undefined` if it cannot be read. Rule 9: an entry calls or replies, never
 * both, a call carries no error, and a reply carries a value, an error or neither. Rule 15: a name is a non-empty
 * string, a reply is an integer from 1 up, an error is an object, and a message is a string. */
export const entryContentOf = ({ call, reply, payload, error }: Record<string, unknown>): EntryContent | undefined => {
  if (call !== undefined) return typeof call === "string" && call !== "" && reply === undefined && error === undefined ? { call, payload } : undefined;
  if (!isNumber(reply, 1)) return undefined;
  if (error === undefined) return { reply, payload };
  if (payload !== undefined || !isObject(error)) return undefined;
  if (error.message !== undefined && typeof error.message !== "string") return undefined;
  return { reply, error: errorOf(error) };
};

/** The actions that are exposed, or that a visitor provides, copied into an object that inherits nothing, so a name
 * from a frame finds an action there or nothing. Throws if they are not an object of functions, or if a name is
 * empty or starts with `@`. */
export const actionsOf = (given: unknown): Actions => {
  if (!isObject(given)) throw new TypeError("actions must be an object of functions");
  const actions: { [name: string]: Actions[string] } = Object.create(null);
  for (const name of Object.keys(given)) {
    const action = given[name];
    if (name === "") throw new TypeError("an action name must be a non-empty string");
    if (name.startsWith("@")) throw new TypeError(`"${name}": names that start with @ are reserved`);
    if (typeof action !== "function") throw new TypeError(`the action "${name}" is not a function`);
    actions[name] = action as Actions[string];
  }
  return actions;
};
