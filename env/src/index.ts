// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// An env: its properties and their values in one place. A property is a value (a number, a string, a boolean, `any`:
// whatever a payload can carry, as one value, or an array: a list of values of one shape), a function, or an object
// with its own properties. The env stores the value of every value that has no `get`, and handles the type's five
// actions with its properties. A property is reached by its path, the list of names from the env down to it:
// `["limits", "high"]`, and `[]` for the env itself. A path does not go into a value of the type `any`, nor into an
// array. A value may also have a custom type: the schema reports the custom type name, and the env treats the value
// as it treats a value of the type `any`.
//
//   schema                            what the env holds, as one node. Any payload is ignored
//   get     ["limits", "high"]        the value there. For an object, a map of its properties' values by name,
//                                     recursively. A function has no value
//   set     [["limits", "high"], 28]  sets one value, and returns nothing
//   call    [["nudge"], 2]            calls a function with a payload, or with none, and returns its result
//   observe [["limits"]]              from then on, calls the caller's `changed` with the path of each change there,
//                                     above it or under it, and returns nothing. [["limits"], true] stops it
//
// It implements the type the same way as the C env library: the same payloads, schema and codes. It also adds what
// the C env library lacks: `observe`, the types `any` and `array`, custom types, and numbers that are not integers or
// do not fit in 32 bits.
// Each action returns a promise. An error from the env itself is a `PortalError`: `unknown` when nothing is at the
// path or the payload has the wrong form, `denied` when the action is not possible on what is there, `failed` when a
// value or a payload is rejected. An error thrown by the application's `get`, `set` or `call` arrives unchanged.
// A function receives its input and then the caller, as the portals core passes it to an action.

import { PortalError, type Caller, type OpenOptions, type Portal } from "@ceil-portals/core";

// ───────────────────────────────── types ─────────────────────────────────────

/** The TypeScript type of each type of value. A value of the type `any` has the type that its factory is given, and an
 * array is a list of what its `of` accepts. */
type Types = { number: number; string: string; boolean: boolean; any: unknown; array: unknown[] };

/** A value property, as its factory returns it. `Kept` is true if the env stores its value, that is, if it has no
 * `get`. `Value` is the TypeScript type of its value. */
export type ValueProperty<Type extends keyof Types = keyof Types, Kept extends boolean = boolean, Value = Types[Type]> = {
  readonly type: Type;
  /** Its initial value. */
  readonly value: Value;
  readonly unit?: string;
  readonly description?: string;
  /** The other side may set it. */
  readonly writable: boolean;
  /** With `array`: what one element is, one value or values by name. */
  readonly of?: ValueProperty | ObjectProperty<Values>;
  /** With a custom type: its name, which the schema reports as the type. Such a value has the type `any` here, and the
   * env treats it as such. */
  readonly custom?: string;
  /** Returns its value each time it is read. */
  readonly get: Kept extends true ? undefined : () => Value | Promise<Value>;
  /** Receives a value that the other side sets, before the env stores it. Throwing rejects the value. */
  set?(value: Value): void | Promise<void>;
};

/** An object property: its own properties, by name. */
export type ObjectProperty<Inner extends Properties = Properties> = { readonly type: "object"; readonly description?: string; readonly properties: Inner };

/** Values by name. */
export type Values = { readonly [name: string]: ValueProperty };

/** What a function takes: one value, or several values by name. */
export type Input = ValueProperty | Values;

/** A function property: `call` takes `Taken` and returns `Given`. The values that it takes by name are kept as an
 * object property. */
export type FunctionProperty<Taken extends unknown[] = [input?: unknown], Given = unknown> = {
  readonly type: "function";
  readonly description?: string;
  readonly input?: ValueProperty | ObjectProperty<Values>;
  readonly output?: ValueProperty;
  /** Runs the function with what the other side passed. The env calls it with the input, or with `undefined` when
   * there is none, and then with the caller. */
  call(...input: Taken): Given;
};

export type Property = ValueProperty | ObjectProperty | FunctionProperty;

/** Properties by name. */
export type Properties = { readonly [name: string]: Property };

/** A node of the schema. */
export type Node = {
  /** Its name among its siblings, in every node of a list of children. */
  key?: string;
  /** One of the env's built-in types, or the name of a custom type. */
  type: keyof Types | "function" | "object" | (string & {});
  /** Any other information about it. Omitted when there is none. */
  meta?: { description?: string; unit?: string; writable?: true; input?: Node; output?: Node };
  /** With `array`: what one element is, as a node. */
  of?: Node;
  /** With `object`: its properties, in order. */
  children?: Node[];
};

/** The names that lead from the env down to a property. `[]` is the env itself. */
export type Path = readonly string[];

/** Who `observe` notifies of a change: the caller that the portals core passes to an action, or anything else with a
 * `connection` and a `call`. An observer is identified by its connection. */
type Observer = { readonly connection: string; call(action: string, payload: unknown): Promise<unknown> };

/** The type's five actions. Each returns a promise. An error from the env itself rejects it with a `PortalError`, and
 * an error thrown by the application's own functions rejects it unchanged. */
export type EnvActions = {
  /** What the env holds, as one node. */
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

/** What the env stores, as the application reads and assigns it: each value that has no `get`, by name, and each object
 * as a nested store. An object is not assigned as a whole: its values are. */
export type Store<P> = {
  [Name in keyof P as P[Name] extends ValueProperty<keyof Types, true> ? Name : never]: P[Name] extends ValueProperty<keyof Types, true, infer Value> ? Value : never;
} & {
  readonly [Name in keyof P as P[Name] extends ObjectProperty ? Name : never]: P[Name] extends ObjectProperty<infer Inner> ? Store<Inner> : never;
};

/** An env: what `portal.expose` takes, with an `allow` next to it, plus its `store` and `changed`. */
export type Env<P extends Properties = Properties> = {
  readonly id: string;
  readonly description?: string;
  /** The env's type, as `@describe` reports it. */
  readonly type: "env";
  readonly actions: EnvActions;
  /** What the env stores, for the application's own code. Reading returns the stored value, and assigning sets it,
   * without `set`, and notifies the observers. */
  readonly store: Store<P>;
  /** Notifies the observers that the value at the path changed: a value with a `get`, or a stored array or value of the
   * type `any` that the application changed in place. Throws a `TypeError` when the path leads to no property. */
  changed(path: Path): void;
};

// ───────────────────────────────── the factories ─────────────────────────────

/** The options that every value accepts. */
type Options<T> = {
  unit?: string;
  description?: string;
  /** The other side may set it. If omitted, it may not. */
  writable?: boolean;
  /** Runs when the other side sets it, before the env stores the value. Throwing rejects the value. */
  set?: (value: T) => void | Promise<void>;
};

/** The factory for one type of value. With `get`, the value is requested each time it is read, and the env stores none.
 * Without `get`, the env stores it, starting from `value`. */
export type Maker<Type extends keyof Types> = {
  (options: Options<Types[Type]> & { get: () => Types[Type] | Promise<Types[Type]> }): ValueProperty<Type, false>;
  (options?: Options<Types[Type]> & { value?: Types[Type] }): ValueProperty<Type, true>;
};

/** The factory for a type of value whose initial value is `empty` when `value` is omitted. One function creates both
 * forms, and the types of `Maker` declare which form each call returns. */
const maker = <Type extends keyof Types>(type: Type, empty: Types[Type]): Maker<Type> =>
  ((options: Options<Types[Type]> & { value?: Types[Type]; get?: () => Types[Type] | Promise<Types[Type]> } = {}) => ({
    type,
    value: options.value ?? empty,
    unit: options.unit,
    description: options.description,
    writable: options.writable ?? false,
    get: options.get,
    set: options.set,
  })) as Maker<Type>;

/** A number: a finite JavaScript number. Its initial value is 0 when `value` is omitted. */
export const createNumber = maker("number", 0);
/** A string. Its initial value is the empty string when `value` is omitted. */
export const createString = maker("string", "");
/** A boolean. Its initial value is false when `value` is omitted. */
export const createBoolean = maker("boolean", false);
/** A value of the type `any`: whatever a payload can carry, including a record or a list. Nothing checks it. `Value` is
 * the type that the application expects the value to have, and is `unknown` when omitted. Its initial value is null
 * when `value` is omitted. */
export const createAny = maker("any", null) as {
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
type Takes<In> = In extends ValueProperty<keyof Types, boolean, infer Value> ? Value : { -readonly [Name in keyof In]: In[Name] extends ValueProperty<keyof Types, boolean, infer Value> ? Value : never };

/** What `call` returns: a value of the output's type, or nothing. Either may be wrapped in a promise. */
type Gives<Out> = Out extends ValueProperty<keyof Types, boolean, infer Value> ? Value | Promise<Value> : void | Promise<void>;

/** One value, from what the application declared: a value factory's result unchanged, or values by name as an object
 * property. A factory's result has its type as a string. Values by name are an object of such results. */
const taken = (given: Input): ValueProperty | ObjectProperty<Values> => (typeof given.type === "string" ? (given as ValueProperty) : createObject(given as Values));

/** A function. `input` declares what it takes, and `output` what it returns: if omitted, it takes or returns
 * nothing. `call` receives the input, or `undefined` when the function takes none or the call sent no payload, and
 * then the caller, as the portals core passes it to an action. */
export const createFunction = <In extends Input | undefined = undefined, Out extends ValueProperty | undefined = undefined>(options: {
  description?: string;
  input?: In;
  output?: Out;
  call: (input: In extends Input ? Takes<In> : undefined, caller: Caller) => Gives<Out>;
}): FunctionProperty<In extends Input ? [input: Takes<In>] : [], Gives<Out>> => {
  const { description, output } = options;
  const given: Input | undefined = options.input;
  // The property's type shows what the other side passes. The env also passes the caller.
  const call = options.call as unknown as FunctionProperty<In extends Input ? [input: Takes<In>] : [], Gives<Out>>["call"];
  return { type: "function", description, input: given === undefined ? undefined : taken(given), output, call };
};

/** An array: a list of values of one shape. `of` declares what one element is, in either form of a function's `input`:
 * one value factory, or values by name. Its initial value is its own empty list when `value` is omitted. One function
 * creates both forms, as `maker` does. */
export const createArray = ((options: Options<unknown[]> & { of: Input; value?: unknown[]; get?: () => unknown[] | Promise<unknown[]> }) => ({
  type: "array",
  value: options.value ?? [],
  unit: options.unit,
  description: options.description,
  writable: options.writable ?? false,
  of: taken(options.of),
  get: options.get,
  set: options.set,
})) as {
  <Of extends Input>(options: { of: Of } & NoInfer<Options<Takes<Of>[]> & { get: () => Takes<Of>[] | Promise<Takes<Of>[]> }>): ValueProperty<"array", false, Takes<Of>[]>;
  <Of extends Input>(options: { of: Of } & NoInfer<Options<Takes<Of>[]> & { value?: Takes<Of>[] }>): ValueProperty<"array", true, Takes<Of>[]>;
};

/** The names of the env's built-in types. A custom type uses none of them. */
const OWN = ["number", "string", "boolean", "any", "array", "function", "object"];

/** A value of a custom type. `type` is its name: the schema reports it as the type, and its meaning is for the two
 * sides to agree on. The env treats the value as it treats a value of the type `any`: whatever a payload can carry, as
 * one value, and nothing checks it. `Value` is the type that the application expects the value to have, and is
 * `unknown` when omitted. Its initial value is null when `value` is omitted. The name of a built-in type, the empty
 * string, and anything that is not a string are invalid arguments: they throw a `TypeError`. */
export const createCustom = ((options: Options<unknown> & { type: string; value?: unknown; get?: () => unknown }) => {
  if (typeof options?.type !== "string" || options.type === "" || OWN.includes(options.type))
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

// ───────────────────────────────── the env ───────────────────────────────────

/** A value of the property's type: a finite number, a string, true or false, or a list in which every element matches
 * the array's `of`. Anything is of the type `any`. */
const fits = ({ type, of }: ValueProperty, value: unknown): boolean =>
  type === "any" ||
  (of ? Array.isArray(value) && value.every((element) => takes(of, element)) : typeof value === type && (typeof value !== "number" || Number.isFinite(value)));

/** One path is the same as the other, above it or under it: the names that both have are equal. */
const along = (one: Path, other: Path): boolean => one.every((name, at) => at >= other.length || name === other[at]);

/** The other side may set a property when it has `writable`, and there is somewhere to put the value: its `set`, or
 * what the env stores for a value that has no `get`. */
const settable = (property: Property): property is ValueProperty =>
  property.type !== "object" && property.type !== "function" && property.writable && (property.set !== undefined || property.get === undefined);

/** A payload matches what a function takes: one value of its input's type, or an object with each of the input's names
 * exactly once and nothing else, each with a value of its type. */
const takes = (input: ValueProperty | ObjectProperty<Values>, payload: unknown): boolean => {
  if (input.type !== "object") return fits(input, payload);
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return false;
  const names = Object.keys(input.properties);
  return (
    Object.keys(payload).length === names.length &&
    names.every((name) => Object.hasOwn(payload, name) && fits(input.properties[name], (payload as { [name: string]: unknown })[name]))
  );
};

/** What the env stores for these properties, as the application reads and assigns it: each value that has no `get`,
 * starting from its initial value, by name, and each object as a nested store. Assigning stores the value, and passes
 * its path to `tell`. `at` is the path of these properties. */
const storeOf = (properties: Properties, tell: (path: Path) => void, at: Path = []): { [name: string]: unknown } => {
  const store: { [name: string]: unknown } = {};
  for (const [name, property] of Object.entries(properties)) {
    if (property.type === "object") Object.defineProperty(store, name, { enumerable: true, value: storeOf(property.properties, tell, [...at, name]) });
    else if (property.type !== "function" && property.get === undefined) {
      let kept = property.value;
      Object.defineProperty(store, name, {
        enumerable: true,
        get: () => kept,
        set: (value: unknown) => {
          kept = value;
          tell([...at, name]);
        },
      });
    }
  }
  return store;
};

/** What `get` returns for a property: what its `get` returns, otherwise what the env stores for it, `kept`. For an
 * object, a map of its properties' values by name, recursively. A function has no value, so it is omitted. */
const valueOf = async (property: ValueProperty | ObjectProperty, kept: unknown): Promise<unknown> => {
  if (property.type !== "object") return property.get ? property.get() : kept;
  const values: [string, unknown][] = [];
  for (const [name, child] of Object.entries(property.properties))
    if (child.type !== "function") values.push([name, await valueOf(child, (kept as { [name: string]: unknown })[name])]);
  return Object.fromEntries(values);
};

/** A node of the schema: `key` in a list of children, `type`, `meta` when there is information about it, `of` with an
 * array, and `children` with an object. A node under `input`, `output` or `of` describes a value that is sent, and
 * never has `writable`. */
const node = (property: Property, key: string | undefined, travels: boolean): Node => {
  const meta: NonNullable<Node["meta"]> = {};
  if (property.description !== undefined) meta.description = property.description;
  if (property.type !== "object" && property.type !== "function") {
    if (property.unit !== undefined) meta.unit = property.unit;
    if (!travels && settable(property)) meta.writable = true;
  }
  if (property.type === "function" && property.input) meta.input = node(property.input, undefined, true);
  if (property.type === "function" && property.output) meta.output = node(property.output, undefined, true);
  // A value of a custom type reports the custom type name.
  const type = property.type !== "object" && property.type !== "function" && property.custom !== undefined ? property.custom : property.type;
  const said: Node = key === undefined ? { type } : { key, type };
  if (Object.keys(meta).length > 0) said.meta = meta;
  if (property.type === "array" && property.of) said.of = node(property.of, undefined, true);
  if (property.type === "object") said.children = Object.entries(property.properties).map(([name, child]) => node(child, name, travels));
  return said;
};

/** An env with these properties. */
export const createEnv = <P extends Properties>(options: { id: string; description?: string; properties: P }): Env<P> => {
  const { id, description, properties } = options;
  const root = createObject(properties);
  // Who is notified of a change: each observer by its connection, with its caller and the paths that it observes, each
  // keyed by its JSON.
  const observers = new Map<string, { caller: Observer; paths: Map<string, Path> }>();

  // A change at the path: each observer of the path, of a path above it or of one under it is called once, with
  // `changed` and the path, and nothing waits for it. An observer that is gone, or that has no `changed`, is
  // removed. Any other response is ignored.
  const tell = (path: Path): void => {
    for (const [connection, { caller, paths }] of observers)
      if ([...paths.values()].some((observed) => along(observed, path)))
        caller.call("changed", path).catch((thrown: unknown) => {
          if (thrown instanceof PortalError && (thrown.code === "gone" || thrown.code === "unknown")) observers.delete(connection);
        });
  };
  const store = storeOf(properties, tell);

  // The property that a path leads to, and where the env stores it: `holder[name]`. The env itself is stored under the
  // name "" of its own holder. Undefined when the path is not a list of strings, or leads nowhere: a name is looked up
  // only among the properties of the object before it.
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

  const actions: EnvActions = {
    schema: async () => node(root, undefined, false),

    get: async (path: unknown) => {
      const found = find(path);
      if (!found) throw new PortalError("unknown");
      if (found.property.type === "function") throw new PortalError("denied"); // a function has no value
      return valueOf(found.property, found.holder[found.name]);
    },

    // A value that is set goes to `set` first, which may reject it, then into what the env stores for a value that has
    // no `get`. A stored value is assigned through `store`, which notifies the observers, and for a value with a `get`
    // the observers are notified here.
    set: async (payload: unknown) => {
      const [path, value] = Array.isArray(payload) && payload.length === 2 ? payload : [];
      const found = find(path);
      if (!found) throw new PortalError("unknown");
      const { property, holder, name } = found;
      if (!settable(property)) throw new PortalError("denied");
      if (!fits(property, value)) throw new PortalError("failed");
      await property.set?.(value);
      if (property.get === undefined) holder[name] = value;
      else tell(path);
    },

    // A function with an input is run only with a payload that matches it. One whose input is `any` alone also accepts
    // no payload, and is then run with no argument. One with no input is run with no argument, and any payload that
    // was sent is ignored. With no output, its return value is ignored too.
    call: async (payload: unknown, caller?: Caller) => {
      const found = Array.isArray(payload) && (payload.length === 1 || payload.length === 2) ? find(payload[0]) : undefined;
      if (!found) throw new PortalError("unknown");
      const { property } = found;
      if (property.type !== "function") throw new PortalError("denied"); // only a function can be called
      const given: unknown[] = payload as unknown[];
      if (property.input && !takes(property.input, given[1])) throw new PortalError("failed", "the payload does not match the expected type");
      // The function receives its input, or `undefined` when it takes none or none was sent, and then the caller.
      const run = property.call as (input: unknown, caller?: Caller) => unknown;
      const gives = await run(property.input && given.length === 2 ? given[1] : undefined, caller);
      return property.output ? gives : undefined;
    },

    // The caller's connection observes the path from `[path]` on, once however often it starts, until `[path, true]`.
    // Stopping what is not observed does nothing.
    observe: async (payload: unknown, caller: Observer) => {
      const [path, stop] = Array.isArray(payload) ? payload : [];
      const found = Array.isArray(payload) && (payload.length === 1 || (payload.length === 2 && typeof stop === "boolean")) ? find(path) : undefined;
      if (!found) throw new PortalError("unknown");
      if (found.property.type === "function") throw new PortalError("denied"); // a function has no value
      const observer = observers.get(caller.connection) ?? { caller, paths: new Map<string, Path>() };
      if (stop) observer.paths.delete(JSON.stringify(path));
      else observer.paths.set(JSON.stringify(path), path);
      if (observer.paths.size > 0) observers.set(caller.connection, observer);
      else observers.delete(caller.connection);
    },
  };

  return {
    id,
    description,
    type: "env",
    actions,
    store: store as Store<P>,
    changed: (path) => {
      if (!find(path)) throw new TypeError(`${JSON.stringify(path)} does not lead to a property`);
      tell(path);
    },
  };
};

// ───────────────────────────────── the other side ────────────────────────────

/** What the env holds, as a shape that could be written by hand: a property as its factory returns it becomes a value
 * of its type, an object of what its properties hold, or its function. A value of the type `any` stays as its factory
 * returns it, since what it holds may be an object or a list: it is still one value. An array becomes its list, which
 * a place treats as one value. A shape written by hand is already in this form. */
type Held<X> = X extends ValueProperty<"any"> ? X
  : X extends ValueProperty<keyof Types, boolean, infer Value> ? Value
  : X extends ObjectProperty<infer Inner> ? Held<Inner>
  : X extends FunctionProperty ? X["call"]
  : X extends (...input: never[]) => unknown ? X
  : X extends Properties ? { [Name in keyof X]: Held<X[Name]> }
  : X;

/** What `get` returns for an object: a map of its properties' values by name, recursively, with a value of the type
 * `any` and a list unchanged. A function has no value. */
type Got<S> = {
  [Name in keyof S as S[Name] extends (...input: never[]) => unknown ? never : Name]: S[Name] extends ValueProperty<"any", boolean, infer Value>
    ? Value
    : S[Name] extends readonly unknown[] ? S[Name] : S[Name] extends object ? Got<S[Name]> : S[Name];
};

/** What a place that holds a value or an object has: `get`, and `observe`, which calls `fn` with what `get` returns
 * after each change there, and returns the function that stops it. */
type Watched<Value> = { get(): Promise<Value>; observe(fn: (value: Value) => void): Promise<() => Promise<void>> };

/** What a place that holds one value has: `get`, `observe`, and `set`. */
type Valued<Value> = Watched<Value> & { set(value: Value): Promise<void> };

/** A place of an env whose contents are not declared: every name is a place, and everything is `unknown`. */
type Open = Valued<unknown> & { schema(): Promise<Node>; call(payload?: unknown): Promise<unknown> } & { readonly [name: string]: Open };

/** A place under `proxy`, for what the env holds there: a value has `get`, `set` and `observe`, an object `get`,
 * `observe` and its names, a function `call`, and each has `schema`. A value of the type `any` is a value, whatever it
 * holds, and so is a list. A name that is also one of these is both. `then` is never the name of a place. */
export type Place<S> = unknown extends S ? Open : { schema(): Promise<Node> } & ([S] extends [(...input: infer In) => infer Out]
  ? { call(...input: In): Promise<Awaited<Out>> }
  : [S] extends [ValueProperty<"any", boolean, infer Value>]
    ? Valued<Value>
    : [S] extends [readonly unknown[]]
      ? Valued<S>
      : [S] extends [object]
        ? Watched<Got<S>> & { readonly [Name in Exclude<keyof S, "then">]: Place<S[Name]> }
        : Valued<S>);

/** The other side of an env of this type: the type's actions at a path, and `proxy`. `P` declares what the env holds:
 * the object of its properties, or a shape written by hand. If omitted, any name is accepted and everything is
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
   * function that stops it. On a remote that receives no notifications, one that `envFromActions` created directly, it
   * rejects with `unknown`. */
  observe(path: Path, fn: (value: unknown) => void): Promise<() => Promise<void>>;
  /** The env's names, one step per name. The last name is the action, performed at the place before it. */
  readonly proxy: Place<Held<P>>;
};

/** The other side of an env of this type, from what `open` resolves to, or anything else with `call`. Errors from the
 * env arrive unchanged. `hear`, when given, is called with the function that receives each notification from the env,
 * the path that changed: `openEnv` provides it. Without it no notification arrives, and `observe` rejects. */
export const envFromActions = <P = unknown>(
  env: { call(action: string, payload?: unknown): Promise<unknown> },
  hear?: (notice: (path: Path) => void) => void,
): Remote<P> => {
  // What is observed, by place, keyed by the JSON of its path: the functions that are notified there, the env's reply
  // to `observe` that they wait for, whether a read is pending, and whether one is running.
  type Watch = { path: Path; told: Set<(value: unknown) => void>; started: Promise<unknown>; owed: boolean; reading: boolean };
  const watches = new Map<string, Watch>();

  // A notification makes one read pending at each place that it touches. A place is read once at a time, and the
  // notifications that arrive while it is read, or together in the same tick, make one more read pending after it.
  // What a read returns is passed to the functions that were observing the place when the read began and have not
  // stopped since. A read that fails passes nothing.
  hear?.((changed) => {
    for (const watch of watches.values()) {
      if (!along(watch.path, changed)) continue;
      watch.owed = true;
      if (watch.reading) continue;
      watch.reading = true;
      queueMicrotask(async () => {
        while (watch.owed && watch.told.size > 0) {
          watch.owed = false;
          const told = [...watch.told];
          let value: unknown;
          try {
            value = await env.call("get", watch.path);
          } catch {
            continue;
          }
          for (const fn of told) if (watch.told.has(fn)) fn(value);
        }
        watch.reading = false;
      });
    }
  });

  const first: { [name: string]: (path: Path, ...given: unknown[]) => Promise<unknown> } = {
    schema: async (path = []) => {
      let node = (await env.call("schema")) as Node | undefined;
      for (const name of path) node = node?.children?.find((child) => child.key === name);
      if (!node) throw new PortalError("unknown");
      return node;
    },
    get: (path = []) => env.call("get", path),
    set: (path, value) => env.call("set", [path, value]),
    call: (path, payload) => env.call("call", payload === undefined ? [path] : [path, payload]),

    // Each `observe` is separate, even with a `fn` that already observes the place. The first at a place starts the
    // observation, and the last one to stop ends it. An error thrown by `fn` belongs to the application: it is rethrown
    // separately, and the read continues with the next function.
    observe: async (path, fn) => {
      if (!hear) throw new PortalError("unknown", "this remote is not notified of changes: enter the env with openEnv");
      const key = JSON.stringify(path);
      const watch: Watch = watches.get(key) ?? { path, told: new Set(), started: env.call("observe", [path]), owed: false, reading: false };
      watches.set(key, watch);
      const told = (value: unknown): void => {
        try {
          (fn as (value: unknown) => void)(value);
        } catch (thrown) {
          queueMicrotask(() => {
            throw thrown;
          });
        }
      };
      watch.told.add(told);
      try {
        await watch.started;
      } catch (thrown) {
        if (watches.get(key) === watch) watches.delete(key);
        throw thrown;
      }
      // Ends this `observe`: from this call on, its function receives nothing more. The promise settles once the env
      // has replied to the stop, when one is sent, and it never rejects.
      return async () => {
        if (!watch.told.delete(told) || watch.told.size > 0 || watches.get(key) !== watch) return;
        watches.delete(key);
        await env.call("observe", [path, true]).catch(() => {});
      };
    },
  };

  // A place is a path. Each name read is the place one step down, cached on the place, and a call runs the function of
  // `first` named by the last name, at the place before it. Any other call throws immediately, so converting a place to
  // a string or to JSON fails there and leaves no promise behind. `then` and symbols return `undefined`, so a place is
  // not a thenable.
  const place = (path: Path): unknown => {
    const children: { [name: string]: unknown } = Object.create(null);
    return new Proxy(() => {}, {
      get: (_, name) => (typeof name === "string" && name !== "then" ? (children[name] ??= place([...path, name])) : undefined),
      apply: (_, __, given: unknown[]) => {
        const last = path.at(-1);
        if (last !== undefined && Object.hasOwn(first, last)) return first[last](path.slice(0, -1), ...given);
        throw new PortalError("unknown", `${JSON.stringify(path)} must end with one of ${Object.keys(first).join(", ")}`);
      },
    });
  };

  return { ...first, proxy: place([]) } as Remote<P>;
};

/** Enters an env with `portal.open`, and brings `changed` along with the application's own actions, for the env to call
 * with each notification. `entering` is what `open` takes: an id, or its options. Returns the other side, as
 * `envFromActions` returns it, plus `close`, which leaves. Options whose actions include `changed` are an invalid
 * argument: it rejects with a `TypeError`. */
export const openEnv = async <P = unknown>(portal: Pick<Portal, "open">, entering: string | OpenOptions): Promise<Remote<P> & { close(): void }> => {
  const options: OpenOptions = typeof entering === "string" ? { id: entering } : entering;
  if (options.actions !== undefined && Object.hasOwn(options.actions, "changed")) throw new TypeError('actions must not include "changed": openEnv provides it');
  let notice: ((path: Path) => void) | undefined;
  const side = await portal.open({ ...options, actions: { ...options.actions, changed: (path: Path) => notice?.(path) } });
  return { ...envFromActions<P>(side, (heard) => void (notice = heard)), close: side.close };
};
