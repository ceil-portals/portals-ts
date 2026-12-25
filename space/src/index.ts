// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// A space: its properties and their values in one place. A property is a value (a number, a string, a boolean, `any`:
// whatever a payload can carry, as one value, or an array: a list of values of one shape), a function, or an object
// with its own properties. The space stores the value of every value that has no `get`, and handles the type's five
// actions with its properties. A property is reached by its path, the list of names from the space down to it:
// `["limits", "high"]`, and `[]` for the space itself. A path does not go into a value of the type `any`, nor into an
// array. A value may also have a custom type: the schema reports the custom type name, and the space treats the value
// as it treats a value of the type `any`.
//
//   schema                            the space's schema, as one node. Any payload is ignored
//   get     ["limits", "high"]        the value at the path. For an object, a map of its properties' values by name,
//                                     recursively. A function has no value
//   set     [["limits", "high"], 28]  sets one value, and returns nothing
//   call    [["nudge"], 2]            calls a function with a payload, or with none, and returns its result
//   observe [["limits"]]              from then on, calls the caller's `changed` with the path of each change at the
//                                     path, above it or under it, and returns nothing. [["limits"], true] stops it
//
// It implements the type the same way as the space library in C: the same five actions, payloads, schema and codes. It
// also adds what that library lacks: the types `any` and `array`, custom types, and numbers that are not integers or
// do not fit in 32 bits.
// Each action returns a promise. An error from the space itself is a `PortalError`: `unknown` when no property is at
// the path or the payload has the wrong form, `denied` when the action is not possible on the property at the path,
// `failed` when a value or a payload is rejected. An error thrown by the application's `get`, `set` or `call` arrives
// unchanged.
// A function receives its input and then the caller, as the portals core passes it to an action.

import { PortalError, type Caller, type OpenOptions, type Core } from "@ceil-portals/core";

// ───────────────────────────────── types ─────────────────────────────────────

/** The TypeScript type of each type of value. A value of the type `any` has the type that its factory's type parameter
 * declares, and an array is a list of values that match its `of`. */
type Types = { number: number; string: string; boolean: boolean; any: unknown; array: unknown[] };

/** A value property, as its factory returns it. `Stored` is true if the space stores its value, that is, if it has no
 * `get`. `Value` is the TypeScript type of its value. */
export type ValueProperty<Type extends keyof Types = keyof Types, Stored extends boolean = boolean, Value = Types[Type]> = {
  readonly type: Type;
  /** Its initial value. */
  readonly value: Value;
  readonly unit?: string;
  readonly description?: string;
  /** Whether a visitor may set it. */
  readonly writable: boolean;
  /** With `array`: what one element is, one value or values by name. */
  readonly of?: ValueProperty | ObjectProperty<Values>;
  /** With a custom type: its name, which the schema reports as the type. Such a value has the type `any` here, and the
   * space treats it as such. */
  readonly custom?: string;
  /** Returns its value each time it is read. */
  readonly get: Stored extends true ? undefined : () => Value | Promise<Value>;
  /** Receives a value that a visitor sets, before the space stores it. Throwing rejects the value. */
  set?(value: Value): void | Promise<void>;
};

/** An object property: its own properties, by name. */
export type ObjectProperty<Inner extends Properties = Properties> = { readonly type: "object"; readonly description?: string; readonly properties: Inner };

/** Values by name. */
export type Values = { readonly [name: string]: ValueProperty };

/** The input of a function: one value, or several values by name. */
export type Input = ValueProperty | Values;

/** A function property: `call` accepts `Args` and returns `Result`. An input of several values by name is stored as an
 * object property. */
export type FunctionProperty<Args extends unknown[] = [input?: unknown], Result = unknown> = {
  readonly type: "function";
  readonly description?: string;
  readonly input?: ValueProperty | ObjectProperty<Values>;
  readonly output?: ValueProperty;
  /** Runs the function with what the visitor passed. The space calls it with the input, or with `undefined` when there
   * is none, and then with the caller. */
  call(...input: Args): Result;
};

export type Property = ValueProperty | ObjectProperty | FunctionProperty;

/** Properties by name. */
export type Properties = { readonly [name: string]: Property };

/** A node of the schema. */
export type Node = {
  /** Its name among its siblings, in every node of a list of children. */
  key?: string;
  /** One of the space's built-in types, or the name of a custom type. */
  type: keyof Types | "function" | "object" | (string & {});
  /** Any other information about it. Omitted when there is none. */
  meta?: { description?: string; unit?: string; writable?: true; input?: Node; output?: Node };
  /** With `array`: what one element is, as a node. */
  of?: Node;
  /** With `object`: its properties, in order. */
  children?: Node[];
};

/** The names that lead from the space down to a property. `[]` is the space itself. */
export type Path = readonly string[];

/** Who `observe` notifies of a change: the caller that the portals core passes to an action, or anything else with a
 * `connection` and a `call`. An observer is identified by its connection. */
type Observer = { readonly connection: string; call(action: string, payload: unknown): Promise<unknown> };

/** The type's five actions. Each returns a promise. An error from the space itself rejects it with a `PortalError`, and
 * an error thrown by the application's own functions rejects it unchanged. */
export type SpaceActions = {
  /** The space's schema, as one node. */
  schema(): Promise<Node>;
  /** The value at the path. For an object, a map of its properties' values by name, recursively. */
  get(path: Path): Promise<unknown>;
  /** Sets the value at the path. */
  set(payload: readonly [path: Path, value: unknown]): Promise<void>;
  /** Calls the function at the path, with the payload or with none, and returns its result. The function also
   * receives `caller`: the caller that the portals core passes to an action. */
  call(payload: readonly [path: Path, payload?: unknown], caller?: Caller): Promise<unknown>;
  /** From `[path]` on, calls the caller's `changed` with the path of each change at the path, above it or under it.
   * `[path, true]` stops it. */
  observe(payload: readonly [path: Path, stop?: boolean], caller: Observer): Promise<void>;
};

/** What the space stores, as the application reads and assigns it: each value that has no `get`, by name, and each
 * object as a nested store. An object is not assigned as a whole: its values are. */
export type Store<P> = {
  [Name in keyof P as P[Name] extends ValueProperty<keyof Types, true> ? Name : never]: P[Name] extends ValueProperty<keyof Types, true, infer Value> ? Value : never;
} & {
  readonly [Name in keyof P as P[Name] extends ObjectProperty ? Name : never]: P[Name] extends ObjectProperty<infer Inner> ? Store<Inner> : never;
};

/** A space: what `core.expose` accepts, with an `allow` next to it, plus its `store` and `changed`. */
export type Space<P extends Properties = Properties> = {
  readonly id: string;
  readonly description?: string;
  /** The space's type, as `@describe` reports it. */
  readonly type: "space";
  readonly actions: SpaceActions;
  /** What the space stores, for the application's own code. Reading returns the stored value, and assigning sets it,
   * without `set`, and notifies the observers. */
  readonly store: Store<P>;
  /** Notifies the observers that the value at the path changed: a value with a `get`, or a stored array or value of the
   * type `any` that the application changed in place. Throws a `TypeError` when the path leads to no property. */
  changed(path: Path): void;
  /** Removes the observer that has this caller's connection. Passed to `core.expose` with the rest of the space, it is
   * called when a connection ends. An application that provides its own `onClose` must call this one from it. */
  onClose(caller: { readonly connection: string }): void;
};

// ───────────────────────────────── the factories ─────────────────────────────

/** The options that every value accepts. */
type Options<T> = {
  unit?: string;
  description?: string;
  /** Whether a visitor may set it. Default: false. */
  writable?: boolean;
  /** Runs when a visitor sets it, before the space stores the value. Throwing rejects the value. */
  set?: (value: T) => void | Promise<void>;
};

/** The factory for one type of value. With `get`, the value is requested each time it is read, and the space stores
 * none. Without `get`, the space stores it, starting from `value`. */
export type Factory<Type extends keyof Types> = {
  (options: Options<Types[Type]> & { get: () => Types[Type] | Promise<Types[Type]> }): ValueProperty<Type, false>;
  (options?: Options<Types[Type]> & { value?: Types[Type] }): ValueProperty<Type, true>;
};

/** The factory for a type of value whose initial value is `empty` when `value` is omitted. One function creates both
 * forms, and the types of `Factory` declare which form each call returns. */
const factory = <Type extends keyof Types>(type: Type, empty: Types[Type]): Factory<Type> =>
  ((options: Options<Types[Type]> & { value?: Types[Type]; get?: () => Types[Type] | Promise<Types[Type]> } = {}) => ({
    type,
    value: options.value ?? empty,
    unit: options.unit,
    description: options.description,
    writable: options.writable ?? false,
    get: options.get,
    set: options.set,
  })) as Factory<Type>;

/** A number: a finite JavaScript number. Its initial value is 0 when `value` is omitted. */
export const createNumber = factory("number", 0);
/** A string. Its initial value is the empty string when `value` is omitted. */
export const createString = factory("string", "");
/** A boolean. Its initial value is false when `value` is omitted. */
export const createBoolean = factory("boolean", false);
/** A value of the type `any`: whatever a payload can carry, including a record or a list. Nothing checks it. `Value` is
 * the type that the application expects the value to have, and is `unknown` when omitted. Its initial value is null
 * when `value` is omitted. */
export const createAny = factory("any", null) as {
  <Value = unknown>(options: NoInfer<Options<Value> & { get: () => Value | Promise<Value> }>): ValueProperty<"any", false, Value>;
  <Value = unknown>(options?: NoInfer<Options<Value> & { value?: Value }>): ValueProperty<"any", true, Value>;
};

/** An object: its own properties, by name. The description of the object itself goes in the second argument. */
export const createObject = <Inner extends Properties>(properties: Inner, options: { description?: string } = {}): ObjectProperty<Inner> => ({
  type: "object",
  description: options.description,
  properties,
});

/** What `call` receives, and what one element of an array is: a value of the input's type, or an object with a value
 * of each input's type by name. */
type InputValue<In> = In extends ValueProperty<keyof Types, boolean, infer Value> ? Value : { -readonly [Name in keyof In]: In[Name] extends ValueProperty<keyof Types, boolean, infer Value> ? Value : never };

/** What `call` returns: a value of the output's type, or nothing. Either may be wrapped in a promise. */
type OutputValue<Out> = Out extends ValueProperty<keyof Types, boolean, infer Value> ? Value | Promise<Value> : void | Promise<void>;

/** An input as one property: a value factory's result unchanged, or values by name as an object property. A factory's
 * result has its type as a string. Values by name are an object of such results. */
const propertyOf = (input: Input): ValueProperty | ObjectProperty<Values> => (typeof input.type === "string" ? (input as ValueProperty) : createObject(input as Values));

/** A function. `input` declares its input, and `output` its output: if omitted, it has none. `call` receives the input,
 * or `undefined` when the function has none or the call sent no payload, and then the caller, as the portals core
 * passes it to an action. */
export const createFunction = <In extends Input | undefined = undefined, Out extends ValueProperty | undefined = undefined>(options: {
  description?: string;
  input?: In;
  output?: Out;
  call: (input: In extends Input ? InputValue<In> : undefined, caller: Caller) => OutputValue<Out>;
}): FunctionProperty<In extends Input ? [input: InputValue<In>] : [], OutputValue<Out>> => {
  const { description, output } = options;
  const input: Input | undefined = options.input;
  // The property's type shows what the visitor passes. The space also passes the caller.
  const call = options.call as unknown as FunctionProperty<In extends Input ? [input: InputValue<In>] : [], OutputValue<Out>>["call"];
  return { type: "function", description, input: input === undefined ? undefined : propertyOf(input), output, call };
};

/** An array: a list of values of one shape. `of` declares what one element is, in either form of a function's `input`:
 * one value factory, or values by name. Its initial value is its own empty list when `value` is omitted. One function
 * creates both forms, as `factory` does. */
export const createArray = ((options: Options<unknown[]> & { of: Input; value?: unknown[]; get?: () => unknown[] | Promise<unknown[]> }) => ({
  type: "array",
  value: options.value ?? [],
  unit: options.unit,
  description: options.description,
  writable: options.writable ?? false,
  of: propertyOf(options.of),
  get: options.get,
  set: options.set,
})) as {
  <Of extends Input>(options: { of: Of } & NoInfer<Options<InputValue<Of>[]> & { get: () => InputValue<Of>[] | Promise<InputValue<Of>[]> }>): ValueProperty<"array", false, InputValue<Of>[]>;
  <Of extends Input>(options: { of: Of } & NoInfer<Options<InputValue<Of>[]> & { value?: InputValue<Of>[] }>): ValueProperty<"array", true, InputValue<Of>[]>;
};

/** The names of the space's built-in types. A custom type uses none of them. */
const BUILT_IN = ["number", "string", "boolean", "any", "array", "function", "object"];

/** A value of a custom type. `type` is its name: the schema reports it as the type, and its meaning is for the two
 * sides to agree on. The space treats the value as it treats a value of the type `any`: whatever a payload can carry,
 * as one value, and nothing checks it. `Value` is the type that the application expects the value to have, and is
 * `unknown` when omitted. Its initial value is null when `value` is omitted. The name of a built-in type, the empty
 * string, and anything that is not a string are invalid arguments: they throw a `TypeError`. */
export const createCustom = ((options: Options<unknown> & { type: string; value?: unknown; get?: () => unknown }) => {
  if (typeof options?.type !== "string" || options.type === "" || BUILT_IN.includes(options.type))
    throw new TypeError(`${JSON.stringify(options?.type)} is not a valid type name for a custom type: it must be a non-empty string other than a built-in type`);
  return {
    type: "any",
    custom: options.type,
    value: options.value ?? null,
    unit: options.unit,
    description: options.description,
    writable: options.writable ?? false,
    get: options.get,
    set: options.set,
  };
}) as {
  <Value = unknown>(options: NoInfer<{ type: string } & Options<Value> & { get: () => Value | Promise<Value> }>): ValueProperty<"any", false, Value>;
  <Value = unknown>(options: NoInfer<{ type: string } & Options<Value> & { value?: Value }>): ValueProperty<"any", true, Value>;
};

// ───────────────────────────────── the space ─────────────────────────────────

/** A value of the property's type: a finite number, a string, true or false, or a list in which every element matches
 * the array's `of`. Anything is of the type `any`. */
const fits = ({ type, of }: ValueProperty, value: unknown): boolean =>
  type === "any" ||
  (of ? Array.isArray(value) && value.every((element) => accepts(of, element)) : typeof value === type && (typeof value !== "number" || Number.isFinite(value)));

/** One path is the same as the other, above it or under it: the names that both have are equal. */
const overlaps = (one: Path, other: Path): boolean => one.every((name, at) => at >= other.length || name === other[at]);

/** A visitor may set a property that has `writable` when the value has a destination: its `set`, or what the space
 * stores for a value that has no `get`. */
const settable = (property: Property): property is ValueProperty =>
  property.type !== "object" && property.type !== "function" && property.writable && (property.set !== undefined || property.get === undefined);

/** A payload matches a function's input: one value of the input's type, or an object with each of the input's names
 * exactly once and nothing else, each with a value of its type. */
const accepts = (input: ValueProperty | ObjectProperty<Values>, payload: unknown): boolean => {
  if (input.type !== "object") return fits(input, payload);
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return false;
  const names = Object.keys(input.properties);
  return (
    Object.keys(payload).length === names.length &&
    names.every((name) => Object.hasOwn(payload, name) && fits(input.properties[name], (payload as { [name: string]: unknown })[name]))
  );
};

/** What the space stores for these properties, as the application reads and assigns it: each value that has no `get`,
 * starting from its initial value, by name, and each object as a nested store. Assigning stores the value, and calls
 * `onChange` with its path. `at` is the path of these properties. */
const storeOf = (properties: Properties, onChange: (path: Path) => void, at: Path = []): { [name: string]: unknown } => {
  const store: { [name: string]: unknown } = {};
  for (const [name, property] of Object.entries(properties)) {
    if (property.type === "object") Object.defineProperty(store, name, { enumerable: true, value: storeOf(property.properties, onChange, [...at, name]) });
    else if (property.type !== "function" && property.get === undefined) {
      let stored = property.value;
      Object.defineProperty(store, name, {
        enumerable: true,
        get: () => stored,
        set: (value: unknown) => {
          stored = value;
          onChange([...at, name]);
        },
      });
    }
  }
  return store;
};

/** What `get` returns for a property: what its `get` returns, otherwise what the space stores for it, `stored`. For an
 * object, a map of its properties' values by name, recursively. A function has no value, so it is omitted. */
const valueOf = async (property: ValueProperty | ObjectProperty, stored: unknown): Promise<unknown> => {
  if (property.type !== "object") return property.get ? property.get() : stored;
  const values: [string, unknown][] = [];
  for (const [name, child] of Object.entries(property.properties))
    if (child.type !== "function") values.push([name, await valueOf(child, (stored as { [name: string]: unknown })[name])]);
  return Object.fromEntries(values);
};

/** A node of the schema: `key` in a list of children, `type`, `meta` when there is information about it, `of` with an
 * array, and `children` with an object. A node under `input`, `output` or `of` describes a value that is passed, not a
 * property: `passed` is then true, and the node never has `writable`. */
const node = (property: Property, key: string | undefined, passed: boolean): Node => {
  const meta: NonNullable<Node["meta"]> = {};
  if (property.description !== undefined) meta.description = property.description;
  if (property.type !== "object" && property.type !== "function") {
    if (property.unit !== undefined) meta.unit = property.unit;
    if (!passed && settable(property)) meta.writable = true;
  }
  if (property.type === "function" && property.input) meta.input = node(property.input, undefined, true);
  if (property.type === "function" && property.output) meta.output = node(property.output, undefined, true);
  // A value of a custom type reports the custom type name.
  const type = property.type !== "object" && property.type !== "function" && property.custom !== undefined ? property.custom : property.type;
  const result: Node = key === undefined ? { type } : { key, type };
  if (Object.keys(meta).length > 0) result.meta = meta;
  if (property.type === "array" && property.of) result.of = node(property.of, undefined, true);
  if (property.type === "object") result.children = Object.entries(property.properties).map(([name, child]) => node(child, name, passed));
  return result;
};

/** Whether a call was rejected because the portals core could not queue it: too many calls or replies of the connection
 * were waiting. Nothing was sent, so the call can be made again. */
const isFull = (thrown: unknown): boolean => thrown instanceof PortalError && thrown.code === "failed" && thrown.message === "too many waiting calls or replies";

/** How many milliseconds pass before the first retry of a call that could not be queued. */
const RETRY_DELAY = 100;

/** The state of one observer: its caller, the paths that it observes, each keyed by its JSON, and `late`, the changes
 * that the caller has not been notified of yet, because the core could not queue the call: how many there are at each
 * path, keyed by its JSON. However many changes are late, `late` has at most one key for each property of the space. */
type ObserverState = { caller: Observer; paths: Map<string, Path>; late: Map<string, number> };

/** A space with these properties. */
export const createSpace = <P extends Properties>(options: { id: string; description?: string; properties: P }): Space<P> => {
  const { id, description, properties } = options;
  const root = createObject(properties);
  // Who is notified of a change: each observer by its connection.
  const observers = new Map<string, ObserverState>();
  let timer: ReturnType<typeof setTimeout> | undefined; // runs while a change is late

  // Notifies one observer of a change at the path, if it observes the path, a path above it or one under it: calls its
  // `changed` once, with the path, and nothing waits for the call. An observer that is gone, or that has no `changed`,
  // is removed. When the core cannot queue the call, the change is late. Any other response is ignored.
  const notify = (observer: ObserverState, path: Path): void => {
    const { caller, paths, late } = observer;
    if (![...paths.values()].some((observed) => overlaps(observed, path))) return;
    caller.call("changed", path).then(
      () => retry(observer),
      (thrown: unknown) => {
        if (thrown instanceof PortalError && (thrown.code === "gone" || thrown.code === "unknown")) return void observers.delete(caller.connection);
        if (!isFull(thrown)) return retry(observer);
        const key = JSON.stringify(path);
        late.set(key, (late.get(key) ?? 0) + 1);
        timer ??= setTimeout(retryAll, RETRY_DELAY, RETRY_DELAY);
      },
    );
  };

  // Notifies an observer of one late change, if it has one. This runs when a call of its `changed` has ended, because
  // the core then has room for another call.
  const retry = (observer: ObserverState): void => {
    const [first] = observer.late;
    if (!first) return;
    const [key, times] = first;
    if (times > 1) observer.late.set(key, times - 1);
    else observer.late.delete(key);
    notify(observer, JSON.parse(key));
  };

  // The core can also have room again when a call or a reply that is not the space's is acknowledged, and nothing
  // notifies the space of that. So one late change of each observer is retried on a timer too, until none is late. The
  // time between two retries doubles, up to a second, because an observer can be silent for as long as its connection
  // lasts.
  const retryAll = (waited: number): void => {
    const behind = [...observers.values()].filter(({ late }) => late.size > 0);
    const wait = Math.min(2 * waited, 1000);
    timer = behind.length > 0 ? setTimeout(retryAll, wait, wait) : undefined;
    behind.forEach(retry);
  };

  // Notifies the observers of a change at the path.
  const notifyAll = (path: Path): void => {
    for (const observer of observers.values()) notify(observer, path);
  };
  const store = storeOf(properties, notifyAll);

  // The property that a path leads to, and where the space stores it: `holder[name]`. The space itself is stored under
  // the name "" of its own holder. Undefined when the path is not a list of strings, or leads to no property: a name is
  // looked up only among the properties of the object before it.
  const find = (path: unknown) => {
    if (!Array.isArray(path)) return undefined;
    let property: Property = root;
    let holder: { [name: string]: unknown } = { "": store };
    let name = "";
    for (const step of path) {
      if (typeof step !== "string" || property.type !== "object" || !Object.hasOwn(property.properties, step)) return undefined;
      holder = holder[name] as { [name: string]: unknown };
      property = property.properties[step];
      name = step;
    }
    return { property, holder, name };
  };

  const actions: SpaceActions = {
    schema: async () => node(root, undefined, false),

    get: async (path: unknown) => {
      const found = find(path);
      if (!found) throw new PortalError("unknown");
      if (found.property.type === "function") throw new PortalError("denied"); // a function has no value
      return valueOf(found.property, found.holder[found.name]);
    },

    // A value that is set goes to `set` first, which may reject it, then into what the space stores for a value that
    // has no `get`. A stored value is assigned through `store`, which notifies the observers, and for a value with a
    // `get` the observers are notified here.
    set: async (payload: unknown) => {
      const [path, value] = Array.isArray(payload) && payload.length === 2 ? payload : [];
      const found = find(path);
      if (!found) throw new PortalError("unknown");
      const { property, holder, name } = found;
      if (!settable(property)) throw new PortalError("denied");
      if (!fits(property, value)) throw new PortalError("failed");
      await property.set?.(value);
      if (property.get === undefined) holder[name] = value;
      else notifyAll(path);
    },

    // A function with an input is run only with a payload that matches it. One whose input is `any` alone also accepts
    // no payload, and is then run with no argument. One with no input is run with no argument, and any payload that
    // was sent is ignored. With no output, its return value is ignored too.
    call: async (payload: unknown, caller?: Caller) => {
      const found = Array.isArray(payload) && (payload.length === 1 || payload.length === 2) ? find(payload[0]) : undefined;
      if (!found) throw new PortalError("unknown");
      const { property } = found;
      if (property.type !== "function") throw new PortalError("denied"); // only a function can be called
      const parts: unknown[] = payload as unknown[];
      if (property.input && !accepts(property.input, parts[1])) throw new PortalError("failed", "the payload does not match the expected type");
      // The function receives its input, or `undefined` when it has none or none was sent, and then the caller.
      const run = property.call as (input: unknown, caller?: Caller) => unknown;
      const result = await run(property.input && parts.length === 2 ? parts[1] : undefined, caller);
      return property.output ? result : undefined;
    },

    // The caller's connection observes the path from `[path]` on, once however often it starts, until `[path, true]`.
    // Stopping what is not observed does nothing.
    observe: async (payload: unknown, caller: Observer) => {
      const [path, stop] = Array.isArray(payload) ? payload : [];
      const found = Array.isArray(payload) && (payload.length === 1 || (payload.length === 2 && typeof stop === "boolean")) ? find(path) : undefined;
      if (!found) throw new PortalError("unknown");
      if (found.property.type === "function") throw new PortalError("denied"); // a function has no value
      const observer: ObserverState = observers.get(caller.connection) ?? { caller, paths: new Map(), late: new Map() };
      if (stop) observer.paths.delete(JSON.stringify(path));
      else observer.paths.set(JSON.stringify(path), path);
      if (observer.paths.size > 0) observers.set(caller.connection, observer);
      else observers.delete(caller.connection);
    },
  };

  return {
    id,
    description,
    type: "space",
    actions,
    store: store as Store<P>,
    changed: (path) => {
      if (!find(path)) throw new TypeError(`${JSON.stringify(path)} does not lead to a property`);
      notifyAll(path);
    },
    onClose: ({ connection }) => void observers.delete(connection),
  };
};

// ───────────────────────────────── the visitor's side ────────────────────────

/** What the space contains, as a shape that could be written by hand: a property as its factory returns it becomes a
 * value of its type, an object with the shapes of its properties, or its function. A value of the type `any` stays as
 * its factory returns it, since it may be an object or a list: it is still one value. An array becomes its list, which
 * `RemoteProperty` treats as one value. A shape written by hand is already in this form. */
type Shape<X> = X extends ValueProperty<"any"> ? X
  : X extends ValueProperty<keyof Types, boolean, infer Value> ? Value
  : X extends ObjectProperty<infer Inner> ? Shape<Inner>
  : X extends FunctionProperty ? X["call"]
  : X extends (...input: never[]) => unknown ? X
  : X extends Properties ? { [Name in keyof X]: Shape<X[Name]> }
  : X;

/** What `get` returns for an object: a map of its properties' values by name, recursively, with a value of the type
 * `any` and a list unchanged. A function has no value. */
type ObjectValue<S> = {
  [Name in keyof S as S[Name] extends (...input: never[]) => unknown ? never : Name]: S[Name] extends ValueProperty<"any", boolean, infer Value>
    ? Value
    : S[Name] extends readonly unknown[] ? S[Name] : S[Name] extends object ? ObjectValue<S[Name]> : S[Name];
};

/** What a value and an object have under `proxy`: `get`, and `observe`, which calls `fn` with what `get` returns after
 * each change of the property, and returns the function that stops it. */
type Readable<Value> = { get(): Promise<Value>; observe(fn: (value: Value) => void): Promise<() => Promise<void>> };

/** What a value has under `proxy`: `get`, `observe`, and `set`. */
type RemoteValue<Value> = Readable<Value> & { set(value: Value): Promise<void> };

/** A property under `proxy` of a space whose contents are not declared: every name is a property, and everything is
 * `unknown`. */
type UntypedProperty = RemoteValue<unknown> & { schema(): Promise<Node>; call(payload?: unknown): Promise<unknown> } & { readonly [name: string]: UntypedProperty };

/** A property under `proxy`: a value has `get`, `set` and `observe`, an object `get`, `observe` and its properties, a
 * function `call`, and each has `schema`. A value of the type `any` is a value, whatever it contains, and so is a list.
 * A name that is also one of these is both. `then` is never the name of a property here. */
export type RemoteProperty<S> = unknown extends S ? UntypedProperty : { schema(): Promise<Node> } & ([S] extends [(...input: infer In) => infer Out]
  ? { call(...input: In): Promise<Awaited<Out>> }
  : [S] extends [ValueProperty<"any", boolean, infer Value>]
    ? RemoteValue<Value>
    : [S] extends [readonly unknown[]]
      ? RemoteValue<S>
      : [S] extends [object]
        ? Readable<ObjectValue<S>> & { readonly [Name in Exclude<keyof S, "then">]: RemoteProperty<S[Name]> }
        : RemoteValue<S>);

/** The visitor's side of a space: the type's actions at a path, and `proxy`. `P` declares what the space contains: the
 * object of its properties, or a shape written by hand. If omitted, any name is accepted and everything is
 * `unknown`. */
export type Remote<P = unknown> = {
  /** The node at the path, found by `key`: the whole node when the path is omitted. */
  schema(path?: Path): Promise<Node>;
  /** The value at the path: everything when the path is omitted. */
  get(path?: Path): Promise<unknown>;
  /** Sets the value at the path. */
  set(path: Path, value: unknown): Promise<void>;
  /** Calls the function at the path, with the payload or with none. */
  call(path: Path, payload?: unknown): Promise<unknown>;
  /** Calls `fn` with what `get` returns at the path after each change there, above it or under it, and returns the
   * function that stops it. On a remote that receives no notifications, one that `spaceFromActions` created directly,
   * it rejects with `unknown`. */
  observe(path: Path, fn: (value: unknown) => void): Promise<() => Promise<void>>;
  /** The space's properties, one step per name. The last name is the action, performed on the property before it. */
  readonly proxy: RemoteProperty<Shape<P>>;
};

/** The visitor's side of a space, from what `open` resolves to, or anything else with `call`. Errors from the space
 * arrive unchanged. `subscribe` is called with the handler for the notifications from the space, which receives the
 * path that changed. `openSpace` provides `subscribe`. Without it no notification arrives, and `observe` rejects. */
export const spaceFromActions = <P = unknown>(
  space: { call(action: string, payload?: unknown): Promise<unknown> },
  subscribe?: (handler: (path: Path) => void) => void,
): Remote<P> => {
  // The observations, each keyed by the JSON of its path: the functions that are notified, the space's reply to
  // `observe` that they wait for, whether a read is pending, and whether one is running.
  type Observation = { path: Path; listeners: Set<(value: unknown) => void>; started: Promise<unknown>; pending: boolean; reading: boolean };
  const observations = new Map<string, Observation>();

  // A notification makes one read pending for each observation that it concerns. A path is read once at a time, and the
  // notifications that arrive while it is read, or together in the same tick, make one more read pending after it.
  // What a read returns is passed to the functions that were observing the path when the read began and have not
  // stopped since. A read that the core cannot queue stays pending. Any other read that fails passes nothing.
  subscribe?.((changed) => {
    for (const observation of observations.values()) {
      if (!overlaps(observation.path, changed)) continue;
      observation.pending = true;
      if (observation.reading) continue;
      observation.reading = true;
      queueMicrotask(async () => {
        while (observation.pending && observation.listeners.size > 0) {
          observation.pending = false;
          const listeners = [...observation.listeners];
          let value: unknown;
          try {
            value = await space.call("get", observation.path);
          } catch (thrown) {
            if (isFull(thrown)) {
              observation.pending = true;
              await new Promise((done) => setTimeout(done, RETRY_DELAY));
            }
            continue;
          }
          for (const listener of listeners) if (observation.listeners.has(listener)) listener(value);
        }
        observation.reading = false;
      });
    }
  });

  const actions: { [name: string]: (path: Path, ...args: unknown[]) => Promise<unknown> } = {
    schema: async (path = []) => {
      let node = (await space.call("schema")) as Node | undefined;
      for (const name of path) node = node?.children?.find((child) => child.key === name);
      if (!node) throw new PortalError("unknown");
      return node;
    },
    get: (path = []) => space.call("get", path),
    set: (path, value) => space.call("set", [path, value]),
    call: (path, payload) => space.call("call", payload === undefined ? [path] : [path, payload]),

    // Each `observe` is separate, even with a `fn` that already observes the path. The first for a path starts the
    // observation, and the last one to stop ends it. An error thrown by `fn` belongs to the application: it is rethrown
    // separately, and the read continues with the next function.
    observe: async (path, fn) => {
      if (!subscribe) throw new PortalError("unknown", "this remote is not notified of changes: enter the space with openSpace");
      const key = JSON.stringify(path);
      const observation: Observation = observations.get(key) ?? { path, listeners: new Set(), started: space.call("observe", [path]), pending: false, reading: false };
      observations.set(key, observation);
      const listener = (value: unknown): void => {
        try {
          (fn as (value: unknown) => void)(value);
        } catch (thrown) {
          queueMicrotask(() => {
            throw thrown;
          });
        }
      };
      observation.listeners.add(listener);
      try {
        await observation.started;
      } catch (thrown) {
        if (observations.get(key) === observation) observations.delete(key);
        throw thrown;
      }
      // Ends this `observe`: from this call on, its function receives nothing more. The promise settles once the space
      // has replied to the stop, when one is sent, and it never rejects.
      return async () => {
        if (!observation.listeners.delete(listener) || observation.listeners.size > 0 || observations.get(key) !== observation) return;
        observations.delete(key);
        await space.call("observe", [path, true]).catch(() => {});
      };
    },
  };

  // A property under `proxy` is a path. Reading a name returns the property one step down, which is cached. A call
  // performs the action with the last name on the property before it. Any other call throws immediately, so converting
  // a property to a string or to JSON fails there and leaves no promise behind. `then` and symbols return `undefined`,
  // so a property is not a thenable.
  const propertyAt = (path: Path): unknown => {
    const children: { [name: string]: unknown } = Object.create(null);
    return new Proxy(() => {}, {
      get: (_, name) => (typeof name === "string" && name !== "then" ? (children[name] ??= propertyAt([...path, name])) : undefined),
      apply: (_, __, args: unknown[]) => {
        const last = path.at(-1);
        if (last !== undefined && Object.hasOwn(actions, last)) return actions[last](path.slice(0, -1), ...args);
        throw new PortalError("unknown", `${JSON.stringify(path)} must end with one of ${Object.keys(actions).join(", ")}`);
      },
    });
  };

  return { ...actions, proxy: propertyAt([]) } as Remote<P>;
};

/** Enters a space with `core.open`, and provides the action `changed` along with the application's own actions, for the
 * space to call with each notification. `target` is the same as for `open`: an id, or its options. Returns the
 * visitor's side, as `spaceFromActions` returns it, plus `close`, which closes the connection. Options whose actions
 * include `changed` are an invalid argument: it rejects with a `TypeError`. */
export const openSpace = async <P = unknown>(core: Pick<Core, "open">, target: string | OpenOptions): Promise<Remote<P> & { close(): void }> => {
  const options: OpenOptions = typeof target === "string" ? { id: target } : target;
  if (options.actions !== undefined && Object.hasOwn(options.actions, "changed")) throw new TypeError('actions must not include "changed": openSpace provides it');
  let handler: ((path: Path) => void) | undefined;
  const side = await core.open({ ...options, actions: { ...options.actions, changed: (path: Path) => handler?.(path) } });
  return { ...spaceFromActions<P>(side, (fn) => void (handler = fn)), close: side.close };
};
